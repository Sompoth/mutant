import type { PassReward, PassTrack } from '@mutant-io/game-config'
import type { SeasonSummary } from './seasons.js'

/**
 * `premium-required`: the tier is reached but the account holds no premium entitlement for this season.
 * `expired`: the season's claim window closed before the reward was claimed.
 */
export type PassRewardState = 'locked' | 'eligible' | 'claimed' | 'premium-required' | 'expired'
export interface PassRewardView {
  tier: number
  track: PassTrack
  reward: PassReward
  state: PassRewardState
  /** For claimed rewards. `converted` replaced an already-owned design under the duplicate policy. */
  outcome?: 'granted' | 'converted' | 'recorded'
  /** An unclaimed design the account already owns. Claiming applies the duplicate policy. */
  duplicate?: { coins: number }
}
export interface PassTierView {
  tier: number
  xp: number
  free: PassRewardView
  premium: PassRewardView
}
export interface BattlePassView {
  serverTime: string
  season: SeasonSummary
  /** Seasons whose pass the account can open: the active season and any still within the claim window. */
  seasons: { id: string; name: string; status: SeasonSummary['status'] }[]
  xp: number
  tier: number
  maxTier: number
  /** XP at the start and end of the tier in progress. Equal when the track is complete. */
  floor: number
  next: number
  premium: boolean
  /** Premium can be fulfilled for this season. Stage 10.3 has no checkout. */
  premiumOffered: boolean
  claimable: number
  claimOpen: boolean
  developmentGrants: boolean
  tiers: PassTierView[]
}
export interface PassClaimSummary {
  claimed: number
  coins: number
  crystals: number
  items: string[]
  converted: string[]
}
export interface PassClaimResult {
  pass: BattlePassView
  summary: PassClaimSummary
}
