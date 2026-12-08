import {
  membershipBenefits,
  membershipDesigns,
  membershipExclusives,
  membershipRewards,
  membershipRules,
  vipOffer,
  type Cosmetic,
} from '@mutant-io/game-config'
import type { Sql, TransactionSql } from 'postgres'
import { changeBalance } from '../progression/ledger.js'

type Db = Sql | TransactionSql

/**
 * Schema version 23: one row per paid billing period of a subscription. It records the invoice,
 * the payment intent that paid it (so a refund of that period can be matched), the entitlement the
 * period granted and the monthly reward, which is therefore granted exactly once per invoice.
 * Rows are append-only.
 */
export const membershipSchema = `
create table subscription_periods (
 provider text not null, mode text not null check(mode in ('sandbox','live')), invoice text not null,
 order_id uuid not null references payment_orders, account uuid not null references profiles,
 subscription text not null, payment_intent text, amount_minor integer not null, currency text not null,
 period_end timestamptz not null, entitlement uuid not null references entitlement_grants,
 reward text references cosmetic_catalog, reward_crystals integer not null default 0 check(reward_crystals>=0),
 created_at timestamptz not null,
 primary key(provider,mode,invoice), check((reward is null)<>(reward_crystals=0))
);
create unique index period_payment_intent on subscription_periods(provider,mode,payment_intent) where payment_intent is not null;
create index period_account on subscription_periods(account,created_at desc);
create trigger immutable_subscription_periods before update or delete or truncate on subscription_periods
 for each statement execute function reject_ledger_change();
`

/** Membership designs are never sold. Like Battle Pass designs, they appear once owned. */
export async function seedMembershipCatalog(tx: TransactionSql) {
  for (const item of membershipDesigns)
    await tx`insert into cosmetic_catalog(id,slot,rarity,price,currency) values
      (${item.id},${item.slot},${item.rarity},0,'pass') on conflict do nothing`
}

const exclusiveIds = new Set(membershipExclusives.map((d) => d.id))
/** Designs that work only while the membership is active. */
export const requiresMembership = (item: string) => exclusiveIds.has(item)

/** True while a paid, unrevoked membership period covers `at`. */
export async function membershipActive(db: Db, account: string, at: Date) {
  const [row] = await db`select 1 from entitlement_grants g
    where g.account=${account} and g.product=${vipOffer} and g.starts_at<=${at} and g.ends_at>${at}
    and not exists(select 1 from entitlement_revocations r where r.source=g.source and r.revoked_at<=${at})
    limit 1`
  return !!row
}
/** The end of the latest paid, unrevoked period, or null. */
export async function membershipUntil(db: Db, account: string, at: Date) {
  const [row] = await db`select max(g.ends_at) as until from entitlement_grants g
    where g.account=${account} and g.product=${vipOffer} and g.starts_at<=${at}
    and not exists(select 1 from entitlement_revocations r where r.source=g.source and r.revoked_at<=${at})`
  return row?.until ? new Date(row.until as Date) : null
}

/**
 * Records one paid period and grants its rewards, inside the fulfillment transaction. The first
 * paid period adds the member-only designs to the inventory. Every period adds the next monthly
 * design the account does not own, or crystals once all are owned. The invoice is the key: a
 * redelivered invoice finds its row and grants nothing.
 */
export async function recordPaidPeriod(
  tx: TransactionSql,
  p: {
    provider: string
    mode: string
    invoice: string
    order: string
    account: string
    subscription: string
    paymentIntent: string | null
    amountMinor: number
    currency: string
    periodEnd: Date
    entitlement: string
    at: Date
  },
): Promise<{ reward: string | null; crystals: number } | null> {
  const [seen] =
    await tx`select 1 from subscription_periods where provider=${p.provider} and mode=${p.mode} and invoice=${p.invoice}`
  if (seen) return null
  for (const item of membershipExclusives)
    await tx`insert into inventory(account,item) values(${p.account},${item.id}) on conflict do nothing`
  const owned = new Set(
    (await tx`select item from inventory where account=${p.account}`).map((r) => String(r.item)),
  )
  const next = membershipRewards.find((d) => !owned.has(d.id))
  const crystals = next ? 0 : membershipRules.completeCrystals
  if (next)
    await tx`insert into inventory(account,item) values(${p.account},${next.id}) on conflict do nothing`
  else
    await changeBalance(
      tx,
      p.account,
      'crystals',
      crystals,
      'membership-reward',
      'membership/' + p.invoice,
    )
  await tx`insert into subscription_periods(provider,mode,invoice,order_id,account,subscription,payment_intent,
      amount_minor,currency,period_end,entitlement,reward,reward_crystals,created_at)
    values(${p.provider},${p.mode},${p.invoice},${p.order},${p.account},${p.subscription},${p.paymentIntent},
      ${p.amountMinor},${p.currency},${p.periodEnd},${p.entitlement},${next?.id ?? null},${crystals},${p.at})`
  return { reward: next?.id ?? null, crystals }
}

export interface MembershipPeriodView {
  paidAt: string
  periodEnd: string
  amountMinor: number
  currency: string
  reward: string | null
  rewardCrystals: number
  refunded: boolean
}
export async function paidPeriods(db: Db, account: string, mode: string) {
  const rows =
    await db`select p.*,exists(select 1 from entitlement_revocations r where r.source=p.entitlement) revoked
    from subscription_periods p where p.account=${account} and p.mode=${mode} order by p.created_at desc limit 24`
  return rows.map(
    (r): MembershipPeriodView => ({
      paidAt: (r.created_at as Date).toISOString(),
      periodEnd: (r.period_end as Date).toISOString(),
      amountMinor: Number(r.amount_minor),
      currency: String(r.currency),
      reward: r.reward ? String(r.reward) : null,
      rewardCrystals: Number(r.reward_crystals),
      refunded: !!r.revoked,
    }),
  )
}

/**
 * Expanded personal analytics for members: the account's own public lives over the last
 * `insightDays` days. Nothing here compares players or reveals anyone else's data.
 */
export async function personalInsights(db: Db, account: string, at: Date) {
  const since = new Date(at.getTime() - membershipRules.insightDays * 86_400_000)
  const days = await db`select day, count(*)::int lives, max(peak)::int peak,
      coalesce(sum(seconds),0)::int seconds, min(rank)::int best_rank
    from life_receipts where account=${account} and ended_at>=${since} group by day order by day`
  const [totals] = await db`select count(*)::int lives, coalesce(avg(seconds),0)::float avg_seconds,
      coalesce(max(seconds),0)::int longest, coalesce(avg(peak),0)::float avg_peak,
      coalesce(sum(food),0)::int food, coalesce(sum(humans),0)::int humans, coalesce(sum(bots),0)::int bots,
      count(*) filter (where rank=1)::int wins
    from life_receipts where account=${account} and ended_at>=${since}`
  const species = await db`select s, count(*)::int lives from life_receipts, unnest(species) s
    where account=${account} and ended_at>=${since} group by s order by lives desc, s limit 6`
  return {
    days: membershipRules.insightDays,
    totals: {
      lives: Number(totals?.lives ?? 0),
      averageSeconds: Math.round(Number(totals?.avg_seconds ?? 0)),
      longestSeconds: Number(totals?.longest ?? 0),
      averagePeak: Math.round(Number(totals?.avg_peak ?? 0)),
      food: Number(totals?.food ?? 0),
      humans: Number(totals?.humans ?? 0),
      bots: Number(totals?.bots ?? 0),
      firstPlaces: Number(totals?.wins ?? 0),
    },
    daily: days.map((d) => ({
      day: String(d.day),
      lives: Number(d.lives),
      peak: Number(d.peak),
      seconds: Number(d.seconds),
      bestRank: d.best_rank === null ? null : Number(d.best_rank),
    })),
    species: species.map((s) => ({ species: String(s.s), lives: Number(s.lives) })),
  }
}

export const benefitList = membershipBenefits
export type { Cosmetic }
