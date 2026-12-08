import type { Appearance, Cosmetic } from '@mutant-io/game-config'

export interface LifeStats {
  lives: number
  seconds: number
  food: number
  humans: number
  bots: number
  events: number
  peak: number
  bestStreak?: number
  bestMulti?: number
  escapes?: number
  bestSeconds: number
  bestRank: number | null
}
export interface GuestProfile {
  seasons?: import('./seasons.js').SeasonOverview
  pendingLives?: number
  day: string
  xp: number
  level: number
  coins: number
  crystals: number
  catalog: Cosmetic[]
  stats: LifeStats
  owned: string[]
  equipped: Appearance
  achievements: string[]
  achievementHistory?: { id: string; at: string }[]
  /** Today's assigned daily missions. */
  missions: import('./missions.js').MissionView[]
  /** Login reward state for the server's UTC day. */
  login?: import('./missions.js').LoginRewardView
  developmentGrants: boolean
  /**
   * The Endless growth boost from account level and spending priority. `spentMinor` is net US cents
   * of completed purchases in this server's payment mode; `nextPriorityMinor` the next threshold.
   */
  growth?: import('@mutant-io/game-config').GrowthBoost & {
    spentMinor: number
    nextPriorityMinor: number | null
  }
  /** Paid Endless advantages. */
  premium?: {
    /** When the scout pass ends, or null without one. Scouts see others' mass and cell limit. */
    scoutUntil: string | null
    boosts: LifeBoostView
  }
  /** Free arena pack credits, by pack. */
  packCredits?: PackWallet['credits']
}
/** Crystals and free arena pack credits, by pack. Crystal arenas spend a credit first. */
export interface PackWallet {
  crystals: number
  credits: Partial<Record<import('@mutant-io/game-config').ArenaPack, number>>
}
/** Remaining uses of each life boost product and the boost armed in each slot. */
export interface LifeBoostView {
  uses: Record<string, number>
  armed: { start: string | null; growth: string | null }
}
export type SaveStatus = 'unavailable' | 'practice' | 'tracking' | 'pending' | 'saved'
