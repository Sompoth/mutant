import type {
  GameMode,
  SeasonalMetric,
  SeasonalTheme,
  WorldEventKind,
} from '@mutant-io/game-config'

/** Sent by a public Endless room while a scheduled event changes its arena. Null when it ends. */
export interface SeasonEventNotice {
  id: string
  name: string
  theme: SeasonalTheme
  announcement: string
}

/** Lobby summary. Public: it carries the schedule and never an account's progress. */
export interface SeasonalEventSummary {
  id: string
  name: string
  theme: SeasonalTheme
  description: string
  announcement: string
  startsAt: string
  endsAt: string
  claimUntil: string
  status: 'upcoming' | 'active' | 'ended'
  /** Each mode with whether this server can currently start it. */
  modes: { mode: GameMode; playable: boolean }[]
  featured: WorldEventKind[]
}
export interface SeasonalObjectiveView {
  id: string
  name: string
  metric: SeasonalMetric
  progress: number
  target: number
  xp: number
  coins: number
  state: 'active' | 'complete' | 'claimed'
}
export interface SeasonalEventView extends SeasonalEventSummary {
  rules: string[]
  cosmetics: string[]
  eligibility: { minimumLevel: number; verifiedAccount: boolean }
  /** Null when eligible. Otherwise the reason, in a sentence. */
  ineligible: string | null
  objectives: SeasonalObjectiveView[]
  completion: {
    required: number
    done: number
    xp: number
    coins: number
    items: string[]
    state: 'active' | 'complete' | 'claimed'
  }
}
export interface SeasonalEventBoard {
  serverTime: string
  events: SeasonalEventView[]
}
export interface RankedSeasonReward {
  season: string
  mode: string
  tier: string
  rating: number
  matches: number
  opponents: number
  coins: number
  item: string | null
  settledAt: string
}
