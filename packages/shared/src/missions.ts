import type {
  AchievementDefinition,
  GameMode,
  MissionDifficulty,
  MissionKind,
  MissionObjective,
} from '@mutant-io/game-config'

export type MissionState = 'active' | 'complete' | 'claimed' | 'expired'
export interface MissionView {
  /** Stable claim key: `kind/period/mission`. */
  key: string
  kind: MissionKind
  period: string
  mission: string
  name: string
  objective: MissionObjective
  difficulty: MissionDifficulty
  progress: number
  target: number
  xp: number
  coins: number
  modes: GameMode[]
  startsAt: string
  endsAt: string
  claimUntil: string
  state: MissionState
}
export interface LoginRewardView {
  day: string
  /** Position the next claim takes in the seven-day cycle, from 1. */
  cycleDay: number
  claimedToday: boolean
  rewards: { day: number; coins: number; claimed: boolean }[]
  resetsAt: string
  /** The daily wheel: its segments in order, and today's landed segment once spun. */
  wheel: {
    segments: { id: string; prize: import('@mutant-io/game-config').WheelPrize }[]
    spunToday: boolean
    prize: string | null
  }
}
export interface AchievementView extends Pick<AchievementDefinition, 'id' | 'category'> {
  name: string
  description: string
  hidden: boolean
  progress: number
  target: number
  earnedAt: string | null
}
export interface MissionBoard {
  serverTime: string
  dailyResetsAt: string
  weeklyResetsAt: string
  daily: MissionView[]
  weekly: MissionView[]
  seasonal: MissionView[]
  event: MissionView[]
  /** Completed missions from earlier windows that can still be claimed. */
  unclaimed: MissionView[]
  login: LoginRewardView
  achievements: AchievementView[]
}
