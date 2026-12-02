import type { Appearance, Cosmetic, MissionId } from '@mutant-io/game-config'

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
  missions: { id: MissionId; progress: number; claimed: boolean }[]
  developmentGrants: boolean
}
export type SaveStatus = 'unavailable' | 'practice' | 'tracking' | 'pending' | 'saved'
