import type { Appearance, Species, FieldReward } from '@mutant-io/game-config'
import type { GuestProfile, MatchResult } from '@mutant-io/shared'

export class AccountError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}
export interface FieldGrant {
  source: string
  role: FieldReward
  opponent?: string
}
export interface LifeReceipt {
  id: string
  account: string
  endedAt: Date
  mode?: 'public' | 'private'
  cause?: 'absorbed' | 'departure'
  abilities?: Record<string, number>
  mutations?: Species[]
  grants?: FieldGrant[]
  bestStreak?: number
  bestMulti?: number
  escapes?: number
  abilityCasts?: number
  firstEvolutionSeconds?: number | null
  seconds: number
  food: number
  humans: number
  bots: number
  peak: number
  rank: number | null
  events: number
  species: Species[]
}
export interface DuelReceipt {
  kind: 'duel' | 'duo'
  teams?: readonly [readonly [string, string], readonly [string, string]]
  id: string
  accounts: readonly [string, string]
  firstScore: 0 | 0.5 | 1
  /** Absent only on receipts written by the pre-season host. */
  season?: string
  endedAtMs?: number
  resultReason?: MatchResult['reason']
  departure?: NonNullable<MatchResult['departure']>
}
export interface SurvivalReceipt {
  kind: 'survival'
  id: string
  season: string
  endedAtMs: number
  resultReason: MatchResult['reason']
  playedTicks: number
  placements: readonly { account: string; place: number; forfeited: boolean }[]
}
export type CompetitiveReceipt = DuelReceipt | SurvivalReceipt
export interface Admission {
  duelRating?: number
  /** Server-only binding used to revoke one browser session while other devices keep playing. */
  expiresAt?: number
  sessionDigest?: string
  account: string
  appearance: Appearance
}
export interface ProgressRepository {
  session(secret?: string): Promise<string>
  authenticate(secret: string | undefined): Promise<string>
  logout(secret: string): Promise<string | undefined>
  ticket(account: string, secret: string): Promise<string>
  admit(ticket: string): Promise<Admission>
  profile(account: string): Promise<GuestProfile>
  buy(account: string, item: string): Promise<void>
  equip(account: string, item: string, clear: boolean): Promise<Appearance>
  claim(account: string, day: string, mission: string): Promise<void>
  grantCrystals(account: string): Promise<void>
  record(life: LifeReceipt): Promise<void>
  recordDuel(duel: CompetitiveReceipt): Promise<void>
}
