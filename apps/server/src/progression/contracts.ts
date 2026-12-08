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
  startedAtMs?: number
  activeSeconds?: number
  objectives?: number
  opponents?: string[]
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
  /** Rival abilities this life disrupted with counter-tools. */
  counters?: number
  /** Kind of each world event this life was credited for. */
  eventKinds?: import('@mutant-io/game-config').WorldEventKind[]
  /** Seasonal objective counters: event particles collected, world-boss hits, black-hole seconds. */
  gold?: number
  bossHits?: number
  voidSeconds?: number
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
  playedTicks?: number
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
  /** Account level and spending priority, for the Endless growth boost. */
  growth?: { level: number; priority: number }
  /** Crystals and free pack credits for crystal arenas. */
  packs?: import('@mutant-io/shared').PackWallet
  /** An active scout pass: the owner sees other players' mass and cell mass limit. */
  scout?: boolean
  /** The account's clan mark, shown above its cells. */
  clan?: import('@mutant-io/shared').ClanMark
}
export interface ProgressRepository {
  clock?: () => Date
  session(secret?: string): Promise<string>
  authenticate(secret: string | undefined): Promise<string>
  logout(secret: string): Promise<string | undefined>
  ticket(account: string, secret: string): Promise<string>
  admit(ticket: string): Promise<Admission>
  /** Spends one use of each armed life boost for an Endless life that is about to begin. */
  useLifeBoosts?(
    account: string,
  ): Promise<{ used: string[]; uses: string[]; startMass?: number; foodGrowth?: number }>
  /** Gives back life boost uses for a life that could not begin. */
  restoreLifeBoosts?(account: string, uses: readonly string[]): Promise<void>
  /** Pays for one arena pack, a free credit first. Returns the purchase and the new wallet. */
  buyArenaPack?(
    account: string,
    pack: unknown,
  ): Promise<{
    id: string
    paidWith: 'credit' | 'crystals'
    wallet: import('@mutant-io/shared').PackWallet
  }>
  /** Returns a paid pack the arena could not grant as a free credit. */
  returnArenaPack?(account: string, purchase: string): Promise<void>
  /** Arms an owned life boost in its slot, or disarms the slot with null. */
  armLifeBoost?(
    account: string,
    slot: unknown,
    product: unknown,
  ): Promise<import('@mutant-io/shared').LifeBoostView>
  profile(account: string): Promise<GuestProfile>
  buy(account: string, item: string, expected?: { price: number; currency: string }): Promise<void>
  shop(
    account: string,
    developmentPurchases?: boolean,
  ): Promise<import('@mutant-io/shared').ShopView>
  /** Development fixture only. The service refuses to expose it in production. */
  simulatePurchase(account: string, product: string): Promise<void>
  equip(account: string, item: string, clear: boolean): Promise<Appearance>
  /** Pre-10.4 route: claims today's assigned daily mission with this template ID. */
  claim(account: string, day: string, mission: string): Promise<void>
  missions(account: string): Promise<import('@mutant-io/shared').MissionBoard>
  /** `key` null claims every completed mission in its claim period. Returns the number paid. */
  claimMission(account: string, key: string | null): Promise<number>
  claimLogin(account: string): Promise<import('@mutant-io/shared').LoginRewardView>
  seasonalEvents(account: string): Promise<import('@mutant-io/shared').SeasonalEventBoard>
  /** `reward` null claims every complete reward of the event. Returns the number paid. */
  claimSeasonalEvent(account: string, event: string, reward: string | null): Promise<number>
  seasonalEventSummaries?(): Promise<import('@mutant-io/shared').SeasonalEventSummary[]>
  /** Read by public Endless rooms. Absent adapters keep the standard rotation. */
  activeArenaEvent?(): Promise<{
    id: string
    name: string
    theme: import('@mutant-io/game-config').SeasonalTheme
    announcement: string
    arena: import('@mutant-io/game-config').SeasonalArenaRules
  } | null>
  settleRankedSeasons?(): Promise<number>
  /** Product analytics. Rooms and queues record server events through it. */
  analytics?: import('../analytics/collector.js').AnalyticsCollector
  /** Read only. Lets a room announce completions during a life. */
  missionBaseline?(account: string): Promise<import('./missions.js').MissionBaseline[]>
  seasonHistory(
    account: string,
    before: string | null,
  ): Promise<import('@mutant-io/shared').SeasonArchive>
  claimSeason(account: string, season: string, reward: string): Promise<void>
  battlePass(
    account: string,
    season: string | null,
  ): Promise<import('@mutant-io/shared').BattlePassView>
  /** `tier` null claims every eligible reward of the season. */
  claimPass(
    account: string,
    season: string,
    tier: number | null,
    track: import('@mutant-io/game-config').PassTrack | null,
  ): Promise<import('@mutant-io/shared').PassClaimSummary>
  /** Development fixture only. The service refuses to expose it in production. */
  grantDevelopmentPass(account: string, season: string): Promise<void>
  record(life: LifeReceipt): Promise<void>
  recordDuel(duel: CompetitiveReceipt): Promise<void>
}
