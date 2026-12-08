import { randomInt, randomUUID } from 'node:crypto'
import type { Sql, TransactionSql } from 'postgres'
import {
  isArenaPack,
  loginWheel,
  maxPackCredits,
  packCrystalPrices,
  wheelSegment,
  type ArenaPack,
} from '@mutant-io/game-config'
import type { PackWallet } from '@mutant-io/shared'
import { AccountError } from './contracts.js'
import { changeBalance } from './ledger.js'

/**
 * Schema version 29. Arena packs paid with crystals, free pack credits and the daily login wheel.
 *
 * In crystal arenas the room asks this module to pay for a pack before granting it. A free credit
 * is spent first, else the pack's crystal price is debited through the ledger with the purchase ID
 * as its source. Every purchase is recorded, so the ledger reconciles against `arena_pack_purchases`.
 * A pack the room could not grant after payment becomes a free credit.
 *
 * The login wheel replaces the seven-day coin cycle: one spin per server UTC day, its segment drawn
 * by the server. The spin keeps writing `login_claims` (the `prize` column records the segment).
 */
export const arenaPackSchema = `
create table arena_pack_credits (
 account uuid not null references profiles, pack text not null,
 credits integer not null check(credits between 0 and ${maxPackCredits}), primary key(account, pack)
);
create table arena_pack_purchases (
 id uuid primary key, account uuid not null references profiles, pack text not null,
 paid_with text not null check(paid_with in ('crystals','credit','returned')),
 price integer not null check(price>=0), purchased_at timestamptz not null
);
create index arena_pack_purchase_account on arena_pack_purchases(account, purchased_at desc);
alter table login_claims add column prize text;
`
type Db = Sql | TransactionSql

export async function packWallet(db: Db, account: string): Promise<PackWallet> {
  const [owner] = await db`select crystals from profiles where id=${account}`
  const rows =
    await db`select pack,credits from arena_pack_credits where account=${account} and credits>0`
  return {
    crystals: Number(owner?.crystals ?? 0),
    credits: Object.fromEntries(rows.map((r) => [String(r.pack), Number(r.credits)])),
  }
}
async function addCredit(tx: TransactionSql, account: string, pack: ArenaPack) {
  await tx`insert into arena_pack_credits(account,pack,credits) values(${account},${pack},1)
    on conflict(account,pack) do update set credits=least(${maxPackCredits}, arena_pack_credits.credits+1)`
}

/** Pays for one pack: a free credit first, else crystals. Locks the profile. */
export async function buyArenaPack(sql: Sql, account: string, pack: unknown, at: Date) {
  if (!isArenaPack(pack)) throw new AccountError(400, 'Unknown pack.')
  return sql.begin(async (tx) => {
    const [owner] =
      await tx`select crystals from profiles where id=${account} and closed_at is null for update`
    if (!owner) throw new AccountError(404, 'Account unavailable.')
    const id = randomUUID()
    const [credit] = await tx`update arena_pack_credits set credits=credits-1
      where account=${account} and pack=${pack} and credits>0 returning credits`
    if (credit) {
      await tx`insert into arena_pack_purchases(id,account,pack,paid_with,price,purchased_at)
        values(${id},${account},${pack},'credit',0,${at})`
    } else {
      const price = packCrystalPrices[pack]
      if (Number(owner.crystals) < price) throw new AccountError(409, 'Insufficient crystals.')
      await tx`insert into arena_pack_purchases(id,account,pack,paid_with,price,purchased_at)
        values(${id},${account},${pack},'crystals',${price},${at})`
      await changeBalance(tx, account, 'crystals', -price, 'arena-pack', id)
    }
    return {
      id,
      paidWith: credit ? ('credit' as const) : ('crystals' as const),
      wallet: await packWallet(tx, account),
    }
  })
}
/** A paid pack the arena could not grant (the owner died meanwhile) returns as a free credit. */
export async function returnArenaPack(sql: Sql, account: string, purchase: string, at: Date) {
  return sql.begin(async (tx) => {
    const [row] =
      await tx`select pack from arena_pack_purchases where id=${purchase} and account=${account}`
    if (!row) return
    const returned =
      await tx`insert into arena_pack_purchases(id,account,pack,paid_with,price,purchased_at)
      values(${randomUUID()},${account},${row.pack},'returned',0,${at}) returning id`
    if (returned.length) await addCredit(tx, account, row.pack as ArenaPack)
  })
}

/** Today's spin, or null when the account has not spun today. */
export async function wheelView(db: Db, account: string, day: string) {
  const [today] =
    await db`select prize from login_claims where account=${account} and day>=${day} order by day desc limit 1`
  return {
    segments: loginWheel.map((s) => ({ id: s.id, prize: s.prize })),
    spunToday: !!today,
    prize: today?.prize ? String(today.prize) : null,
  }
}
/**
 * One spin per server UTC day. The request carries no date or outcome: the server draws the
 * segment and pays it in the claim's transaction. Caller holds the profile lock.
 */
export async function spinWheel(tx: TransactionSql, account: string, day: string, at: Date) {
  const [existing] = await tx`select 1 from login_claims where account=${account} and day>=${day}`
  if (existing) return null
  const [last] =
    await tx`select cycle_day from login_claims where account=${account} order by day desc limit 1`
  const cycle = last ? (Number(last.cycle_day) % 7) + 1 : 1
  const segment = wheelSegment(randomInt(0, 1_000_000) / 1_000_000)
  const coins = segment.prize.kind === 'coins' ? segment.prize.coins : 0
  await tx`insert into login_claims(account,day,cycle_day,coins,claimed_at,prize)
    values(${account},${day},${cycle},${coins},${at},${segment.id})`
  if (segment.prize.kind === 'coins')
    await changeBalance(tx, account, 'coins', coins, 'login-reward', day)
  else await addCredit(tx, account, segment.prize.pack)
  return segment.id
}
