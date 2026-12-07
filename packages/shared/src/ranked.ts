export const RANKED_DUEL_ROOM = 'rated_duel'
export const RANKED_DUO_ROOM = 'rated_duo'
export const RANKED_SURVIVAL_ROOM = 'rated_survival'
export type QueueMode = 'ranked-duel' | 'duo-battle' | 'ranked-survival'
export type RankedMode = QueueMode
export interface RankedEntry {
  kind: 'competitive'
  mode: QueueMode
  id: string
  grant: string
}
export type QueuePhase = 'idle' | 'waiting' | 'ready' | 'creating' | 'reserved' | 'playing'
export interface QueueView {
  phase: QueuePhase
  mode?: QueueMode
  serverTime: number
  region: string
  joinedAt?: number
  deadline?: number
  accepted?: boolean
  matchId?: string
  latencyMs?: number
  entry?: RankedEntry
}
export interface RatingChange {
  id: string
  reason: 'win' | 'loss' | 'draw' | 'reversal'
  before: number
  after: number
  at: string
  placement?: { place: number; field: number; xp: number }
  fromTier: string
  toTier: string
}
export interface RankedProfile {
  mode: RankedMode
  season: string
  rating: number
  rank: string
  wins: number
  losses: number
  draws: number
  placements: number
  placementTarget: number
  nextRank: string | null
  nextRating: number | null
  floor: number
  history: RatingChange[]
  eligible: boolean
  eligibility: string | null
  region: string
}
export interface RankedBoard {
  rows: {
    place: number
    name: string
    username: string | null
    rating: number
    rank: string
    wins: number
  }[]
  page: number
  hasMore: boolean
  season: string
}

/** Casual standings: seasonal XP this season, or the biggest organism grown today (UTC). */
export type StandingsKind = 'season' | 'today'
export interface StandingsBoard {
  board: StandingsKind
  /** The season's display name for `season`, the UTC date for `today`. Null between seasons. */
  period: string | null
  /** Every open account is placed. Only public profiles are named; others read 'Private player'. */
  rows: { place: number; name: string; username: string | null; value: number; you: boolean }[]
  /** The viewer's own place, when they have a score. */
  you: { place: number; value: number } | null
}
