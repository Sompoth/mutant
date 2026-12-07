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
}
export type SaveStatus = 'unavailable' | 'practice' | 'tracking' | 'pending' | 'saved'
