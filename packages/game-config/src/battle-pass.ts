import { cosmeticsById, type Rarity } from './progression.js'
import type { SeasonDefinition } from './seasons.js'

export type PassTrack = 'free' | 'premium'
export type PassReward =
  | { kind: 'coins'; amount: number }
  | { kind: 'crystals'; amount: number }
  | { kind: 'cosmetic'; item: string }
/** `xp` is the cumulative seasonal Battle Pass XP that unlocks the tier. */
export interface PassTier {
  tier: number
  xp: number
  free: PassReward
  premium: PassReward
}
/**
 * A cosmetic the account already owns is not granted twice.
 * `coins` credits the listed amount by rarity instead, and `none` records the claim without a substitute.
 */
/** Mythic designs are never on a reward track, so a season may omit their duplicate amount. */
export type DuplicatePolicy =
  | { mode: 'coins'; coins: Record<Exclude<Rarity, 'Mythic'>, number> & { Mythic?: number } }
  | { mode: 'none' }
export interface BattlePassRules {
  trackXp: boolean
  first: number
  increment: number
  tiers: number
  percent: number
  /** Absent only on season definitions scheduled before Stage 10.3. They use the generated Genesis track. */
  track?: PassTier[]
  duplicate?: DuplicatePolicy
}

export const battlePassDefaults = {
  tiers: 50,
  /** Entitlement product for one season. A premium grant never carries to another season. */
  productPrefix: 'battle-pass.',
  duplicate: {
    mode: 'coins',
    coins: { Common: 10, Rare: 25, Epic: 50, Legendary: 100 },
  } as DuplicatePolicy,
  maximumCurrencyReward: 100_000,
  /**
   * New premium checkouts close this long before the season ends, and a premium Checkout page
   * expires no later than the season's end, so a pending order can never be paid into the next
   * season. Stripe requires a Checkout page to stay open at least 30 minutes.
   */
  purchaseCutoffMinutes: 30,
} as const

export const premiumPassProduct = (season: string) => battlePassDefaults.productPrefix + season

/** Cumulative XP for each tier on a curve where each tier costs first + increment × earlier tiers. */
export function curveTierXp(tier: number, curve: { first: number; increment: number }) {
  return tier * curve.first + (curve.increment * tier * (tier - 1)) / 2
}

const freeItems: Record<number, string> = {
  1: 'genesis-spark',
  5: 'field-wave',
  10: 'basin-banner',
  20: 'drift-pollen',
  30: 'culture-burst',
  50: 'genesis-vanguard',
}
const premiumItems: Record<number, string> = {
  1: 'pioneer-sigil',
  4: 'orbit-salute',
  8: 'ember-pulse',
  12: 'aurora-cilia',
  16: 'helix-wake',
  20: 'genesis-standard',
  25: 'nebula-veil',
  30: 'prism-shatter',
  35: 'first-light',
  40: 'genesis-laurel',
  45: 'tidal-crown',
  50: 'solar-genome',
}
const premiumCrystals = new Set([10, 22, 33, 44])

/** Genesis rewards. Free tiers without a design pay coins. Premium tiers add designs, coins or crystals. */
export function genesisPassTrack(curve: {
  first: number
  increment: number
  tiers?: number
}): PassTier[] {
  return Array.from({ length: curve.tiers ?? battlePassDefaults.tiers }, (_, i) => {
    const tier = i + 1
    const free: PassReward = freeItems[tier]
      ? { kind: 'cosmetic', item: freeItems[tier] }
      : { kind: 'coins', amount: 15 + 5 * Math.floor(tier / 10) }
    const premium: PassReward = premiumItems[tier]
      ? { kind: 'cosmetic', item: premiumItems[tier] }
      : premiumCrystals.has(tier)
        ? { kind: 'crystals', amount: 10 }
        : { kind: 'coins', amount: 25 + 5 * Math.floor(tier / 10) }
    return { tier, xp: curveTierXp(tier, curve), free, premium }
  })
}
export function passTrack(s: SeasonDefinition): PassTier[] {
  return s.rules.battlePass.track ?? genesisPassTrack(s.rules.battlePass)
}
export function passDuplicatePolicy(s: SeasonDefinition): DuplicatePolicy {
  return s.rules.battlePass.duplicate ?? battlePassDefaults.duplicate
}
/** Number of tiers reached. Zero until the first tier's XP. */
export function passTierAt(track: readonly PassTier[], xp: number) {
  let reached = 0
  for (const t of track) if (xp >= t.xp) reached = t.tier
  return reached
}

function validReward(r: unknown): r is PassReward {
  if (!r || typeof r !== 'object') return false
  const reward = r as Record<string, unknown>
  if (reward.kind === 'cosmetic')
    return Object.keys(reward).length === 2 && cosmeticsById.has(reward.item as string)
  return (
    (reward.kind === 'coins' || reward.kind === 'crystals') &&
    Object.keys(reward).length === 2 &&
    Number.isSafeInteger(reward.amount) &&
    (reward.amount as number) >= 1 &&
    (reward.amount as number) <= battlePassDefaults.maximumCurrencyReward
  )
}
/** A track lists every tier once, in order, with increasing XP and each design at most once. */
export function validPassRules(pass: BattlePassRules) {
  const track = pass.track
  if (track !== undefined) {
    if (!Array.isArray(track) || track.length !== pass.tiers) return false
    const items: string[] = []
    for (const [i, t] of track.entries()) {
      if (
        !t ||
        t.tier !== i + 1 ||
        !Number.isSafeInteger(t.xp) ||
        t.xp < 1 ||
        (i > 0 && t.xp <= track[i - 1]!.xp) ||
        !validReward(t.free) ||
        !validReward(t.premium)
      )
        return false
      for (const r of [t.free, t.premium]) if (r.kind === 'cosmetic') items.push(r.item)
    }
    if (new Set(items).size !== items.length) return false
  }
  const d = pass.duplicate
  if (d === undefined || d.mode === 'none') return d === undefined || Object.keys(d).length === 1
  return (
    d.mode === 'coins' &&
    (['Common', 'Rare', 'Epic', 'Legendary'] as const).every(
      (r) =>
        Number.isSafeInteger(d.coins?.[r]) &&
        d.coins[r] >= 0 &&
        d.coins[r] <= battlePassDefaults.maximumCurrencyReward,
    )
  )
}
