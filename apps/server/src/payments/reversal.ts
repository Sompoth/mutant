import { randomUUID } from 'node:crypto'
import { productsById, premiumPassProduct } from '@mutant-io/game-config'
import type { Sql, TransactionSql } from 'postgres'
import { changeBalance } from '../progression/ledger.js'

type Db = Sql | TransactionSql

/**
 * Schema version 24: Stage 11.6 payment operations.
 *
 * - `economy_reversals`: one append-only row per reversed grant. It records what the grant gave,
 *   what was taken back through compensating ledger entries and what could not be, because it was
 *   already spent. Nothing historical is deleted.
 * - `payment_support_cases`: the review queue for spent purchased crystals, disputes and failed
 *   fulfillment. Cases are resolved by an owner with a recorded resolution.
 * - `purchase_restrictions`: temporary blocks on new purchases only. Play is never affected.
 * - `refund_requests`: refunds issued from the admin portal, from preview to the provider's result.
 * - `payment_fees`: processing fees read from the provider's balance transactions.
 */
export const operationsSchema = `
create table economy_reversals (
 source uuid primary key references entitlement_grants, order_id uuid references payment_orders,
 account uuid not null references profiles, cause text not null check(cause in ('refund','chargeback')),
 crystals_owed integer not null check(crystals_owed>=0), crystals_reversed integer not null check(crystals_reversed>=0),
 coins_owed integer not null check(coins_owed>=0), coins_reversed integer not null check(coins_reversed>=0),
 items text[] not null, at timestamptz not null,
 check(crystals_reversed<=crystals_owed and coins_reversed<=coins_owed)
);
create index reversal_order on economy_reversals(order_id);
create trigger immutable_economy_reversals before update or delete or truncate on economy_reversals
 for each statement execute function reject_ledger_change();
create table payment_support_cases (
 id uuid primary key, kind text not null check(kind in ('spent-crystals','dispute','fulfillment')),
 account uuid not null references profiles, order_id uuid references payment_orders, reference text,
 amount integer not null default 0 check(amount>=0), status text not null check(status in ('open','resolved')),
 opened_at timestamptz not null, resolved_at timestamptz, resolved_by uuid references profiles,
 resolution text check(resolution in ('recovered','accepted-loss','restricted','no-action')), note text,
 unique(kind,reference)
);
create index support_open on payment_support_cases(status,opened_at);
create table purchase_restrictions (
 id uuid primary key, account uuid not null references profiles, reason text not null check(length(reason) between 1 and 100),
 starts_at timestamptz not null, ends_at timestamptz not null, created_by uuid not null references profiles,
 case_id uuid references payment_support_cases, lifted_at timestamptz, lifted_by uuid references profiles,
 check(ends_at>starts_at and ends_at<=starts_at+interval '90 days')
);
create index restriction_account on purchase_restrictions(account,ends_at);
create table refund_requests (
 id uuid primary key, order_id uuid not null references payment_orders, account uuid not null references profiles,
 payment_intent text not null, invoice text, amount_minor integer not null check(amount_minor>0), currency text not null,
 full_refund boolean not null, policy text not null, reason text not null check(length(reason) between 1 and 200),
 requested_by uuid not null references profiles, requested_at timestamptz not null, expires_at timestamptz not null,
 confirmed_at timestamptz,
 status text not null check(status in ('previewed','submitted','pending','succeeded','failed','canceled','expired')),
 provider_refund text unique, error text, updated_at timestamptz not null
);
create index refund_request_order on refund_requests(order_id,requested_at);
create table payment_fees (
 provider text not null, mode text not null, payment_intent text not null,
 fee_minor integer not null check(fee_minor>=0), net_minor integer not null, currency text not null,
 verified_at timestamptz not null, primary key(provider,mode,payment_intent)
);
`

export interface GrantContents {
  /** Purchased crystals and coins this grant credited, including duplicate compensation. */
  crystals: number
  coins: number
  /** Designs this grant added to the inventory (not ones the account already owned). */
  items: string[]
}

/**
 * What one paid grant gave the account. Provenance comes from records written when it was granted:
 * the ledger entries keyed by the grant, the premium claims of a refunded Battle Pass season and
 * the reward of a refunded membership period. Free-track and other earned rewards are never part
 * of it.
 */
export async function grantContents(db: Db, source: string): Promise<GrantContents | null> {
  const [grant] = await db`select account,product from entitlement_grants where source=${source}`
  if (!grant) return null
  const account = String(grant.account),
    product = String(grant.product)
  const out: GrantContents = { crystals: 0, coins: 0, items: [] }
  const bundle = productsById.get(product)
  if (bundle) {
    const key = product + '/' + source
    const ledger = await db`select currency,amount,source_event from currency_ledger
      where account=${account} and reason in ('product-fulfillment','product-duplicate')
      and (source_event=${key} or source_event like ${key + '/%'})`
    for (const l of ledger) {
      if (l.currency === 'crystals') out.crystals += Number(l.amount)
      else out.coins += Number(l.amount)
    }
    const duplicates = new Set(ledger.map((l) => String(l.source_event)))
    out.items = (bundle.grant.items ?? []).filter((id) => !duplicates.has(key + '/' + id))
  }
  if (product.startsWith('battle-pass.')) {
    // Premium-track rewards exist only because premium was bought.
    const season = product.slice('battle-pass.'.length)
    if (premiumPassProduct(season) === product) {
      const claims = await db`select item,coins,crystals,outcome from pass_claims
        where account=${account} and season=${season} and track='premium'`
      for (const c of claims) {
        out.crystals += Number(c.crystals)
        out.coins += Number(c.coins)
        if (c.outcome === 'granted' && c.item) out.items.push(String(c.item))
      }
    }
  }
  const [period] =
    await db`select reward,reward_crystals from subscription_periods where entitlement=${source}`
  if (period) {
    out.crystals += Number(period.reward_crystals)
    if (period.reward) out.items.push(String(period.reward))
  }
  return out
}

/**
 * Cosmetic spending since a grant, still in effect (not refunded). The policy attributes it to the
 * purchased currency first, so what a reversal takes back is only what remains of the purchase:
 * the balance less everything earned before or after it is never touched.
 */
export async function spentSince(db: Db, account: string, since: Date) {
  const rows =
    await db`select p.currency,coalesce(sum(p.price),0)::int spent from cosmetic_purchases p
    where p.account=${account} and p.purchased_at>=${since}
    and not exists(select 1 from purchase_refunds r where r.purchase=p.id) group by p.currency`
  const by = (c: string) => Number(rows.find((r) => r.currency === c)?.spent ?? 0)
  return { crystals: by('crystals'), coins: by('coins') }
}
/** The purchased amount still unspent: never more than the balance, never negative. */
export const unspentPurchased = (owed: number, spent: number, balance: number) =>
  Math.max(0, Math.min(balance, owed - spent))

export interface ReversalResult {
  crystalsOwed: number
  crystalsReversed: number
  coinsOwed: number
  coinsReversed: number
  items: string[]
  /** Open support case for crystals that were already spent, if any. */
  caseId: string | null
}

/**
 * Reverses one refunded or charged-back grant inside the caller's transaction, once. Currency is
 * taken back with compensating ledger entries, never below zero; what was already spent opens a
 * `spent-crystals` support case. Designs the grant added are unequipped and removed from the
 * inventory, and listed in the reversal record. The profile row must not be locked by a caller
 * that expects a different lock order.
 */
export async function reverseGrant(
  tx: TransactionSql,
  r: { source: string; order: string | null; cause: 'refund' | 'chargeback'; at: Date },
): Promise<ReversalResult | null> {
  const [done] = await tx`select 1 from economy_reversals where source=${r.source}`
  if (done) return null
  const contents = await grantContents(tx, r.source)
  if (!contents) return null
  const [grant] =
    await tx`select account,starts_at from entitlement_grants where source=${r.source}`
  const account = String(grant!.account)
  const [wallet] = await tx`select coins,crystals from profiles where id=${account} for update`
  const spent = await spentSince(tx, account, grant!.starts_at as Date)
  const crystalsReversed = unspentPurchased(
    contents.crystals,
    spent.crystals,
    Number(wallet!.crystals),
  )
  const coinsReversed = unspentPurchased(contents.coins, spent.coins, Number(wallet!.coins))
  // One ledger entry per currency, keyed by the grant, so a retry can never debit twice.
  const s = r.source
  await changeBalance(
    tx,
    account,
    'crystals',
    -crystalsReversed,
    'refund-reversal',
    s + '/crystals',
  )
  await changeBalance(tx, account, 'coins', -coinsReversed, 'refund-reversal', s + '/coins')
  const removed: string[] = []
  for (const item of new Set(contents.items)) {
    await tx`delete from equipment where account=${account} and item=${item}`
    const gone =
      await tx`delete from inventory where account=${account} and item=${item} returning item`
    if (gone.length) removed.push(item)
  }
  await tx`insert into economy_reversals(source,order_id,account,cause,crystals_owed,crystals_reversed,coins_owed,coins_reversed,items,at)
    values(${r.source},${r.order},${account},${r.cause},${contents.crystals},${crystalsReversed},
      ${contents.coins},${coinsReversed},${removed},${r.at})`
  let caseId: string | null = null
  const shortfall = contents.crystals - crystalsReversed
  if (shortfall > 0) {
    caseId = randomUUID()
    await tx`insert into payment_support_cases(id,kind,account,order_id,reference,amount,status,opened_at)
      values(${caseId},'spent-crystals',${account},${r.order},${r.source},${shortfall},'open',${r.at})
      on conflict(kind,reference) do nothing`
  }
  return {
    crystalsOwed: contents.crystals,
    crystalsReversed,
    coinsOwed: contents.coins,
    coinsReversed,
    items: removed,
    caseId,
  }
}

/** Every reversal balances: what was taken back was debited from the ledger exactly once. */
export async function reconcileReversals(sql: Sql) {
  return sql`select r.source,r.crystals_reversed,r.coins_reversed,
      coalesce((select -sum(amount) from currency_ledger l where l.account=r.account and l.reason='refund-reversal'
        and l.source_event=r.source::text||'/crystals'),0)::int crystals_debited,
      coalesce((select -sum(amount) from currency_ledger l where l.account=r.account and l.reason='refund-reversal'
        and l.source_event=r.source::text||'/coins'),0)::int coins_debited
    from economy_reversals r`.then((rows) =>
    rows.filter(
      (r) =>
        Number(r.crystals_debited) !== Number(r.crystals_reversed) ||
        Number(r.coins_debited) !== Number(r.coins_reversed),
    ),
  )
}
