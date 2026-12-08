import { randomUUID } from 'node:crypto'
import type { Sql, TransactionSql } from 'postgres'
import { lateOffers, lifeBoostProducts, lifeBoostSlot, productsById } from '@mutant-io/game-config'
import type { LifeBoostView } from '@mutant-io/shared'
import { AccountError } from './contracts.js'

/**
 * Schema version 28. Paid Endless advantages.
 *
 * A scout pass is an ordinary time-bound grant (`scout.<n>d`). Passes stack, so the account sees
 * other players' mass and cell mass limit until the latest unrevoked pass ends.
 *
 * A life boost grant (`boost.*`) is one use. The owner arms at most one boost per slot (`start`,
 * `growth`). When an Endless life begins, the room charges each armed slot with a use row in the
 * same transaction that checks the remaining uses, then starts the life with the boost. A slot
 * disarms itself when its last use is spent. A revoked grant no longer counts as a use.
 */
export const premiumPlaySchema = `
create table life_boost_uses (
 id uuid primary key, account uuid not null references profiles, product text not null,
 used_at timestamptz not null
);
create index life_boost_use_account on life_boost_uses(account, product);
create table armed_life_boosts (
 account uuid not null references profiles, slot text not null check(slot in ('start','growth')),
 product text not null, armed_at timestamptz not null, primary key(account, slot)
);
`
/** Adds the scout and life boost offers to a catalog seeded before they existed. */
export async function seedPremiumPlayOffers(tx: TransactionSql, at: Date) {
  for (const o of lateOffers) {
    const added =
      await tx`insert into commercial_products(id,name,billing,purchase_limit,amount_minor,currency,enabled,updated_at)
      values(${o.id},${o.name},${o.billing},${o.limit},${o.amountMinor},${o.currency},${o.enabledByDefault},${at})
      on conflict(id) do nothing returning id`
    if (added.length)
      await tx`insert into commercial_product_changes(product,amount_minor,currency,enabled,reason,changed_at)
        values(${o.id},${o.amountMinor},${o.currency},${o.enabledByDefault},'premium play',${at})`
  }
}

type Db = Sql | TransactionSql
/** When the account's scout access ends, or null without an active pass. */
export async function scoutUntil(db: Db, account: string, at: Date) {
  const [row] = await db`select max(g.ends_at) as until from entitlement_grants g
    where g.account=${account} and g.product like 'scout.%' and g.starts_at<=${at} and g.ends_at>${at}
      and not exists(select 1 from entitlement_revocations r where r.source=g.source)`
  // A stacked pass starts when the previous one ends, so the chain's end is the latest end.
  if (!row?.until) return null
  const [chain] = await db`select max(g.ends_at) as until from entitlement_grants g
    where g.account=${account} and g.product like 'scout.%' and g.ends_at>${at}
      and not exists(select 1 from entitlement_revocations r where r.source=g.source)`
  return new Date((chain?.until ?? row.until) as Date)
}
/** Remaining uses of every life boost and the armed product in each slot. */
export async function lifeBoosts(db: Db, account: string): Promise<LifeBoostView> {
  const rows = await db`select p.product,
    (select count(*) from entitlement_grants g where g.account=${account} and g.product=p.product
      and not exists(select 1 from entitlement_revocations r where r.source=g.source))::int as granted,
    (select count(*) from life_boost_uses u where u.account=${account} and u.product=p.product)::int as used
    from unnest(${lifeBoostProducts.map((p) => p.id)}::text[]) as p(product)`
  const armed = await db`select slot,product from armed_life_boosts where account=${account}`
  return {
    uses: Object.fromEntries(
      rows.map((r) => [String(r.product), Math.max(0, Number(r.granted) - Number(r.used))]),
    ),
    armed: {
      start: (armed.find((a) => a.slot === 'start')?.product as string | undefined) ?? null,
      growth: (armed.find((a) => a.slot === 'growth')?.product as string | undefined) ?? null,
    },
  }
}
async function usesLeft(tx: TransactionSql, account: string, product: string) {
  const [row] = await tx`select greatest(0,
    (select count(*) from entitlement_grants g where g.account=${account} and g.product=${product}
      and not exists(select 1 from entitlement_revocations r where r.source=g.source))
    - (select count(*) from life_boost_uses where account=${account} and product=${product}))::int as left`
  return Number(row?.left ?? 0)
}
/** Arms a boost the account owns for its next Endless lives, or disarms a slot with null. */
export async function armLifeBoost(
  tx: TransactionSql,
  account: string,
  slot: unknown,
  id: unknown,
) {
  if (slot !== 'start' && slot !== 'growth') throw new AccountError(400, 'Unknown boost slot.')
  const [owner] =
    await tx`select 1 from profiles where id=${account} and closed_at is null for update`
  if (!owner) throw new AccountError(404, 'Account unavailable.')
  if (id === null) {
    await tx`delete from armed_life_boosts where account=${account} and slot=${slot}`
    return
  }
  const product = typeof id === 'string' ? productsById.get(id) : undefined
  if (!product || product.type !== 'life-boost' || lifeBoostSlot(product.id) !== slot)
    throw new AccountError(400, 'Unknown boost.')
  if ((await usesLeft(tx, account, product.id)) < 1)
    throw new AccountError(409, 'Buy this boost first.')
  await tx`insert into armed_life_boosts(account,slot,product,armed_at) values(${account},${slot},${product.id},now())
    on conflict(account,slot) do update set product=excluded.product, armed_at=excluded.armed_at`
}
/**
 * Spends one use of each armed boost for a life that is about to begin and returns its effect.
 * Under the profile lock, so two rooms cannot spend the same use.
 */
export async function useLifeBoosts(sql: Sql, account: string, at: Date) {
  return sql.begin(async (tx) => {
    const [owner] =
      await tx`select 1 from profiles where id=${account} and closed_at is null for update`
    if (!owner) return { used: [] as string[], uses: [] as string[] }
    const armed = await tx`select slot,product from armed_life_boosts where account=${account}`
    const used: string[] = [],
      uses: string[] = []
    let startMass: number | undefined, foodGrowth: number | undefined
    for (const a of armed) {
      const product = productsById.get(String(a.product))
      const left = product ? await usesLeft(tx, account, product.id) : 0
      if (!product?.grant.life || left < 1) {
        await tx`delete from armed_life_boosts where account=${account} and slot=${a.slot}`
        continue
      }
      const use = randomUUID()
      await tx`insert into life_boost_uses(id,account,product,used_at) values(${use},${account},${product.id},${at})`
      used.push(product.id)
      uses.push(use)
      startMass = product.grant.life.startMass ?? startMass
      foodGrowth = product.grant.life.foodGrowth ?? foodGrowth
      if (left === 1)
        await tx`delete from armed_life_boosts where account=${account} and slot=${a.slot}`
    }
    return {
      used,
      uses,
      ...(startMass ? { startMass } : {}),
      ...(foodGrowth ? { foodGrowth } : {}),
    }
  })
}
/** Gives back uses spent for a life that could not begin, such as when no spawn point was clear. */
export async function restoreLifeBoosts(db: Db, account: string, uses: readonly string[]) {
  if (uses.length)
    await db`delete from life_boost_uses where account=${account} and id in ${db(uses as string[])}`
}
