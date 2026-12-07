import type { SeasonStatus, WorldEventKind } from '@mutant-io/game-config'
export interface SeasonSummary {
  id: string
  name: string
  description: string
  theme: string
  startsAt: string
  endsAt: string
  claimUntil: string
  status: SeasonStatus
  featuredEvents: WorldEventKind[]
}
export interface SeasonRewardView {
  key: string
  name: string
  kind: 'weekly' | 'daily' | 'milestone' | 'ranked'
  progress: number
  target: number
  xp: number
  coins: number
  claimed: boolean
  eligible: boolean
}
export interface PlayerSeasonView {
  season: SeasonSummary
  xp: number
  passXp: number
  passTier: number
  nextMilestone: { name: string; xp: number } | null
  rewards: SeasonRewardView[]
}
export interface SeasonOverview {
  serverTime: string
  refreshAt: string
  active: SeasonSummary | null
  upcoming: SeasonSummary | null
  previous: SeasonSummary | null
  accountLevel: { level: number; floor: number; next: number } | null
  current: PlayerSeasonView | null
  claimableSeasons: PlayerSeasonView[]
}

export interface SeasonArchive {
  rows: {
    season: SeasonSummary
    xp: number
    passXp: number
    /** Battle Pass tiers reached, rewards claimed and whether premium was held for that season. */
    passTier: number
    passClaims: number
    premium: boolean
    rankings: {
      mode: string
      rating: number
      wins: number
      losses: number
      draws: number
      /** Settled end-of-season reward, once the season's ratings are final. */
      reward?: Pick<
        import('./seasonal-events.js').RankedSeasonReward,
        'tier' | 'coins' | 'item' | 'matches' | 'opponents'
      >
    }[]
  }[]
  next: string | null
}
