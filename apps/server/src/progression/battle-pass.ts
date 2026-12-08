import {
  battlePassDefaults,
  cosmeticCatalog,
  cosmeticsById,
  passDuplicatePolicy,
  passTierAt,
  passTrack,
  premiumPassProduct,
  type PassTier,
  type PassTrack,
  type SeasonDefinition,
} from '@mutant-io/game-config'
import type {
  BattlePassView,
  PassClaimSummary,
  PassRewardState,
  PassRewardView,
} from '@mutant-io/shared'
import type { TransactionSql } from 'postgres'
import { AccountError } from './contracts.js'
import { changeBalance } from './ledger.js'
import { seasonAt, seasonById, summary, type SeasonDb } from './season-calendar.js'

/** Version 13. Claims and revocations are append only. Premium claims name the grant that authorized them. */
export const battlePassSchema = `
alter table cosmetic_catalog drop constraint cosmetic_catalog_currency_check;
alter table cosmetic_catalog add constraint cosmetic_catalog_currency_check check (currency in ('coins','pass'));
create table entitlement_revocations (
 source uuid primary key references entitlement_grants, revoked_at timestamptz not null,
 reason text not null check(length(reason) between 1 and 100)
);
create trigger immutable_entitlement_revocations before update or delete or truncate on entitlement_revocations
for each statement execute function reject_ledger_change();
create table pass_claims (
 account uuid not null references profiles, season text not null references seasons,
 tier smallint not null check(tier>=1), track text not null check(track in ('free','premium')),
 reward jsonb not null, outcome text not null check(outcome in ('granted','converted','recorded')),
 item text references cosmetic_catalog, coins integer not null default 0 check(coins>=0),
 crystals integer not null default 0 check(crystals>=0), entitlement uuid references entitlement_grants,
 claimed_at timestamptz not null, primary key(account,season,tier,track),
 check((track='premium')=(entitlement is not null))
);
create trigger immutable_pass_claims before update or delete or truncate on pass_claims
for each statement execute function reject_ledger_change();
`
export async function seedPassCatalog(tx: TransactionSql) {
  for (const item of cosmeticCatalog.filter((i) => i.source === 'battle-pass'))
    await tx`insert into cosmetic_catalog(id,slot,rarity,price,currency) values
      (${item.id},${item.slot},${item.rarity},0,'pass') on conflict do nothing`
}

/** The grant that authorizes premium claims at `at`, or null. A revoked grant stops future claims only. */
export async function premiumEntitlement(
  db: SeasonDb,
  account: string,
  season: string,
  at: Date,
): Promise<string | null> {
  const [grant] = await db`select g.source from entitlement_grants g
    where g.account=${account} and g.product=${premiumPassProduct(season)} and g.starts_at<=${at}
    and (g.ends_at is null or g.ends_at>${at})
    and not exists(select 1 from entitlement_revocations r where r.source=g.source and r.revoked_at<=${at})
    order by g.starts_at,g.source limit 1`
  return grant ? String(grant.source) : null
}
/** Premium may be fulfilled from the season's announcement until its end. Claims continue through the grace period. */
/**
 * A paid premium pass can be granted from the announcement until the season ends, so a checkout
 * opened before the cutoff and paid in its last minutes is still delivered.
 */
export const premiumGrantable = (s: SeasonDefinition, at: Date) =>
  at.getTime() >= Date.parse(s.upcomingAt) && at.getTime() < Date.parse(s.endsAt)
/** Premium is sold from the announcement until the purchase cutoff before the season ends. */
export const premiumOffered = (s: SeasonDefinition, at: Date) =>
  at.getTime() >= Date.parse(s.upcomingAt) &&
  at.getTime() < Date.parse(s.endsAt) - battlePassDefaults.purchaseCutoffMinutes * 60_000
const claimOpen = (s: SeasonDefinition, at: Date) =>
  at.getTime() >= Date.parse(s.startsAt) && at.getTime() < Date.parse(s.claimUntil)

interface PassState {
  season: SeasonDefinition
  track: PassTier[]
  xp: number
  tier: number
  entitlement: string | null
  claims: Map<string, string>
  owned: Set<string>
}
async function passState(
  db: SeasonDb,
  account: string,
  s: SeasonDefinition,
  at: Date,
): Promise<PassState> {
  const [totals, claims, inventory, entitlement] = await Promise.all([
    db`select pass_xp from player_seasons where account=${account} and season=${s.id}`,
    db`select tier,track,outcome from pass_claims where account=${account} and season=${s.id}`,
    db`select item from inventory where account=${account}`,
    premiumEntitlement(db, account, s.id, at),
  ])
  const track = passTrack(s),
    xp = Number(totals[0]?.pass_xp ?? 0)
  return {
    season: s,
    track,
    xp,
    tier: passTierAt(track, xp),
    entitlement,
    claims: new Map(claims.map((c) => [c.tier + '/' + c.track, String(c.outcome)])),
    owned: new Set(inventory.map((i) => String(i.item))),
  }
}
function rewardState(p: PassState, t: PassTier, track: PassTrack, at: Date): PassRewardState {
  if (p.claims.has(t.tier + '/' + track)) return 'claimed'
  if (at.getTime() >= Date.parse(p.season.claimUntil)) return 'expired'
  if (t.tier > p.tier || at.getTime() < Date.parse(p.season.startsAt)) return 'locked'
  return track === 'premium' && !p.entitlement ? 'premium-required' : 'eligible'
}
function duplicateCoins(p: PassState, item: string) {
  const policy = passDuplicatePolicy(p.season),
    design = cosmeticsById.get(item)!
  return policy.mode === 'coins' ? (policy.coins[design.rarity] ?? policy.coins.Legendary) : 0
}
function rewardView(p: PassState, t: PassTier, track: PassTrack, at: Date): PassRewardView {
  const reward = t[track],
    state = rewardState(p, t, track, at)
  const outcome = p.claims.get(t.tier + '/' + track) as PassRewardView['outcome']
  return {
    tier: t.tier,
    track,
    reward,
    state,
    ...(outcome ? { outcome } : {}),
    ...(state !== 'claimed' && reward.kind === 'cosmetic' && p.owned.has(reward.item)
      ? { duplicate: { coins: duplicateCoins(p, reward.item) } }
      : {}),
  }
}
async function selectSeason(db: SeasonDb, id: string | null, at: Date) {
  if (id !== null) {
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(id)) throw new AccountError(400, 'Unknown season.')
    const s = await seasonById(db, id)
    if (!s || at.getTime() < Date.parse(s.upcomingAt))
      throw new AccountError(404, 'Unknown season.')
    return s
  }
  const active = await seasonAt(db, at)
  if (active) return active
  const [grace] =
    await db`select definition from seasons where ends_at<=${at} and claim_until>${at} order by ends_at desc limit 1`
  if (grace) return grace.definition as SeasonDefinition
  const [next] =
    await db`select definition from seasons where starts_at>${at} order by starts_at limit 1`
  const upcoming = next?.definition as SeasonDefinition | undefined
  if (upcoming && at.getTime() >= Date.parse(upcoming.upcomingAt)) return upcoming
  throw new AccountError(404, 'No Battle Pass season is available.')
}
export async function battlePassView(
  db: SeasonDb,
  account: string,
  seasonId: string | null,
  at: Date,
): Promise<BattlePassView> {
  const s = await selectSeason(db, seasonId, at)
  const [p, listed] = await Promise.all([
    passState(db, account, s, at),
    // The active season, seasons in their claim period and up to three archived passes the account played.
    db`select definition from seasons s where s.starts_at<=${at} and (s.claim_until>${at} or s.id in
      (select season from player_seasons where account=${account} and season in
        (select id from seasons where claim_until<=${at} order by claim_until desc limit 3)))
      order by s.starts_at desc`,
  ])
  const seasons = listed.map((r) => r.definition as SeasonDefinition)
  if (!seasons.some((x) => x.id === s.id)) seasons.unshift(s)
  const tiers = p.track.map((t) => ({
    tier: t.tier,
    xp: t.xp,
    free: rewardView(p, t, 'free', at),
    premium: rewardView(p, t, 'premium', at),
  }))
  const floor = p.tier ? p.track[p.tier - 1]!.xp : 0
  return {
    serverTime: at.toISOString(),
    season: summary(s, at),
    seasons: seasons.map((x) => ({ id: x.id, name: x.name, status: summary(x, at).status })),
    xp: p.xp,
    tier: p.tier,
    maxTier: p.track.length,
    floor,
    next: p.track[p.tier]?.xp ?? floor,
    premium: !!p.entitlement,
    premiumOffered: premiumOffered(s, at),
    claimable: tiers.reduce(
      (n, t) => n + Number(t.free.state === 'eligible') + Number(t.premium.state === 'eligible'),
      0,
    ),
    claimOpen: claimOpen(s, at),
    developmentGrants: false,
    tiers,
  }
}

const unavailable: Record<Exclude<PassRewardState, 'eligible' | 'claimed'>, string> = {
  locked: 'Reach this tier to claim its reward.',
  'premium-required': 'This reward requires the premium Battle Pass for this season.',
  expired: 'The claim period for this season has ended.',
}
async function apply(
  tx: TransactionSql,
  account: string,
  p: PassState,
  t: PassTier,
  track: PassTrack,
  at: Date,
  result: PassClaimSummary,
) {
  const reward = t[track],
    source = p.season.id + '/' + t.tier + '/' + track
  let coins = reward.kind === 'coins' ? reward.amount : 0
  const crystals = reward.kind === 'crystals' ? reward.amount : 0
  let outcome: 'granted' | 'converted' | 'recorded' = 'granted'
  const item = reward.kind === 'cosmetic' ? reward.item : null
  if (item && p.owned.has(item)) {
    coins = duplicateCoins(p, item)
    outcome = coins ? 'converted' : 'recorded'
  }
  const saved =
    await tx`insert into pass_claims(account,season,tier,track,reward,outcome,item,coins,crystals,entitlement,claimed_at)
    values(${account},${p.season.id},${t.tier},${track},${tx.json(reward)},${outcome},${item},${coins},${crystals},
    ${track === 'premium' ? p.entitlement : null},${at}) on conflict do nothing returning tier`
  if (!saved.length) return
  p.claims.set(t.tier + '/' + track, outcome)
  if (item && outcome === 'granted') {
    await tx`insert into inventory(account,item) values(${account},${item}) on conflict do nothing`
    p.owned.add(item)
    result.items.push(item)
  } else if (item) result.converted.push(item)
  await changeBalance(tx, account, 'coins', coins, 'battle-pass', source)
  await changeBalance(tx, account, 'crystals', crystals, 'battle-pass', source)
  result.claimed++
  result.coins += coins
  result.crystals += crystals
}
const emptySummary = (): PassClaimSummary => ({
  claimed: 0,
  coins: 0,
  crystals: 0,
  items: [],
  converted: [],
})
/**
 * The caller holds the account's profile lock, which serializes concurrent claims.
 * The claim's primary key keeps each reward exactly once even without it.
 * `tier` null claims every eligible reward in tier order.
 */
export async function claimPass(
  tx: TransactionSql,
  account: string,
  seasonId: string,
  tier: number | null,
  track: PassTrack | null,
  at: Date,
): Promise<PassClaimSummary> {
  const s = await seasonById(tx, seasonId)
  if (!s || at.getTime() < Date.parse(s.upcomingAt)) throw new AccountError(404, 'Unknown season.')
  const p = await passState(tx, account, s, at),
    result = emptySummary()
  if (tier === null) {
    for (const t of p.track)
      for (const side of ['free', 'premium'] as const)
        if (rewardState(p, t, side, at) === 'eligible')
          await apply(tx, account, p, t, side, at, result)
    return result
  }
  const t = p.track[tier - 1]
  if (!t || !track) throw new AccountError(400, 'Unknown Battle Pass reward.')
  const state = rewardState(p, t, track, at)
  if (state === 'claimed') return result
  if (state !== 'eligible') throw new AccountError(409, unavailable[state])
  await apply(tx, account, p, t, track, at, result)
  return result
}
/** Completed seasons in the archive keep their pass record. */
export async function archivedPasses(db: SeasonDb, account: string, seasons: string[]) {
  if (!seasons.length) return new Map<string, { claims: number; premium: boolean }>()
  const [claims, grants] = await Promise.all([
    db`select season,count(*)::int n from pass_claims where account=${account} and season in ${db(seasons)} group by season`,
    db`select product from entitlement_grants where account=${account} and product in ${db(seasons.map(premiumPassProduct))}`,
  ])
  return new Map(
    seasons.map((id) => [
      id,
      {
        claims: Number(claims.find((c) => c.season === id)?.n ?? 0),
        premium: grants.some((g) => g.product === premiumPassProduct(id)),
      },
    ]),
  )
}
