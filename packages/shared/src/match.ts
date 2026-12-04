import type { CompetitiveMode } from '@mutant-io/game-config'

/** Additive, low-frequency protocol used only by finite rooms. */
export const tacticalMessages = [
  'Attack',
  'Retreat',
  'Follow me',
  'Need help',
  'Defend',
  'Enemy nearby',
] as const
export type TacticalMessage = (typeof tacticalMessages)[number]
export const isTacticalMessage = (value: unknown): value is TacticalMessage =>
  tacticalMessages.some((message) => message === value)
export interface TeamView {
  matchId: string
  side: number
  tick: number
  allies: { owner: number; x: number; y: number }[]
  respawnTick: number | null
  nextCallTick: number
  zones: readonly import('@mutant-io/simulation').TerritoryZone[]
  scores: readonly { side: number; points: number }[]
  muted: number[]
}
/** Ordered WebSocket updates omit the public territory rows until they change. */
export type TeamUpdate = Omit<TeamView, 'zones' | 'scores'> &
  Partial<Pick<TeamView, 'zones' | 'scores'>>
export function mergeTeamView(previous: TeamView | undefined, update: TeamUpdate): TeamView {
  const last =
    previous?.matchId === update.matchId && previous.side === update.side ? previous : undefined
  return {
    ...update,
    zones: update.zones ?? last?.zones ?? [],
    scores: update.scores ?? last?.scores ?? [],
  }
}
export interface TeamCall {
  matchId: string
  owner: number
  side: number
  message: TacticalMessage
  until: number
}
export const MATCH_PROTOCOL = 3
export const matchRoomName = (mode: CompetitiveMode) => 'match_' + mode.replaceAll('-', '_')
export type MatchPhase =
  | 'waiting'
  | 'ready'
  | 'countdown'
  | 'active'
  | 'round-complete'
  | 'match-complete'
  | 'results'
  | 'cleanup'
export interface MatchSeat {
  owner: number
  name: string
  side: number
  ready: boolean
  connected: boolean
  tier?: string
  rating: number | null
  bot: boolean
  wins: number
}
export interface RoundResult {
  round: number
  playedTicks: number
  reason: 'elimination' | 'time-limit'
  winner: number | null
  /** Sorted by side. Mass is the host total at the final tick. */
  scores: readonly Readonly<{ side: number; mass: number }>[]
}
export interface MatchResult {
  matchId: string
  mode: CompetitiveMode
  reason: 'elimination' | 'time-limit' | 'forfeit' | 'abandoned' | 'server-failure' | 'score-limit'
  winner: number | null
  playedTicks: number
  rounds: readonly RoundResult[]
  departure?: 'left' | 'grace-expired'
  teamScores?: readonly { side: number; points: number }[]
  ratingEligible: boolean
  standings: readonly Readonly<{
    owner: number
    name: string
    side: number
    mass: number
    defeated: number
    place?: number
    eliminatedTick?: number
    exit?: 'absorbed' | 'zone' | 'left' | 'grace-expired'
    forfeited: boolean
    wins: number
  }>[]
}
export interface MatchState {
  v: typeof MATCH_PROTOCOL
  matchId: string
  mode: CompetitiveMode
  phase: MatchPhase
  revision: number
  /** Relative to delivery. Only the server advances phases. */
  remainingTicks: number
  round: number
  maxRounds: number
  requiredPlayers?: number
  territoryTarget?: number
  survival?: { schedule: import('@mutant-io/game-config').SurvivalSchedule; remaining: number }
  spectatorRecap?: readonly { name: string; tick: number; place: number }[]
  queueConfirmed?: true
  rated: boolean
  rounds: readonly RoundResult[]
  seats: MatchSeat[]
  result?: MatchResult
}
export function isMatchReady(
  value: unknown,
  matchId: string,
): value is { v: number; matchId: string; ready: boolean } {
  if (!value || typeof value !== 'object') return false
  const data = value as Record<string, unknown>
  return (
    Object.keys(data).length === 3 &&
    data.v === MATCH_PROTOCOL &&
    data.matchId === matchId &&
    typeof data.ready === 'boolean'
  )
}
