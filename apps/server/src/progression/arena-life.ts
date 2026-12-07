import { randomUUID } from 'node:crypto'
import {
  fieldLimits,
  speciesRules,
  combatRules,
  progressionRules,
  simulationConfig,
  seasonDefaults,
  type Species,
  type WorldEventKind,
} from '@mutant-io/game-config'
import { eventRunning, type Arena, type Player } from '@mutant-io/simulation'
import type { FieldGrant, LifeReceipt } from './contracts.js'

/** Each room event can credit an account once, including across respawns and simultaneous seats. */
export class EventCredits {
  private eventId = -1
  private accounts = new Set<string>()
  credit(arena: Arena, player: Player, account: string) {
    const state = arena.worldEvents.state
    if (this.eventId !== state.id) {
      this.eventId = state.id
      this.accounts.clear()
    }
    if (
      (!eventRunning(state) && (state.phase !== 'completed' || state.cancelled)) ||
      this.accounts.has(account)
    )
      return false
    const participation = arena.worldEvents.report(player.id)
    if (
      !participation ||
      (state.kind === 'golden-rain'
        ? participation.goldCollected === 0
        : state.kind === 'black-hole'
          ? participation.exposureTicks <
            simulationConfig.ticksPerSecond * progressionRules.eventExposureSeconds
          : !participation.qualified)
    )
      return false
    this.accounts.add(account)
    return true
  }
}

/** All counters originate from the host. Reconnection keeps this object until final departure. */
export class ArenaLife {
  private readonly id = randomUUID()
  private ticks = 0
  private engagedTicks = 0
  private lastActivity = -Infinity
  private lastFood = 0
  private objectives = 0
  private readonly startedAtMs: number
  private opponents = new Set<string>()
  private casts = 0
  private firstEvolution: number | null = null
  private species = new Set<Species>()
  private abilities: Record<string, number> = {}
  private mutations: Species[] = []
  private events = 0
  private eventKinds: WorldEventKind[] = []
  private counters = 0
  private humans = 0
  private bots = 0
  private lastQualifyingKill = -Infinity
  private multi = 0
  private bestMulti = 0
  private grants: FieldGrant[] = []
  /** Seasonal objective counters, taken from the host's participation report as deltas. */
  private gold = 0
  private bossHits = 0
  private voidTicks = 0
  private seen: { event: number; gold: number; hits: number; exposure: number } | null = null
  award(grant: FieldGrant) {
    if (
      this.mode === 'public' &&
      !this.finished &&
      this.grants.length < fieldLimits.maxLifeGrants &&
      !this.grants.some((g) => g.source === grant.source)
    ) {
      this.grants.push(grant)
      this.onFieldGrant?.(grant.role)
    }
  }
  finished = false
  constructor(
    private account: string,
    private credited: EventCredits,
    private onFieldGrant?: (role: FieldGrant['role']) => void,
    private mode: 'public' | 'private' = 'public',
    private now = () => new Date(),
  ) {
    this.startedAtMs = this.now().getTime()
  }
  observe(arena: Arena, player: Player, victimKind: (id: number) => string) {
    if (this.finished) return
    this.ticks++
    if (player.species) this.species.add(player.species)
    if (player.foodEaten > this.lastFood) this.lastActivity = this.ticks
    this.lastFood = player.foodEaten
    if (this.credited.credit(arena, player, this.account)) {
      this.events++
      if (arena.worldEvents.state.kind) this.eventKinds.push(arena.worldEvents.state.kind)
      this.lastActivity = this.ticks
      if (
        arena.worldEvents.report(player.id)?.qualified &&
        !['golden-rain', 'black-hole'].includes(arena.worldEvents.state.kind ?? '')
      )
        this.objectives++
    }
    this.seasonal(arena, player)
    for (let i = 0; i < arena.events.length; i++) {
      const hit = arena.events[i]!,
        death = arena.events[i + 1]
      if (hit.owner === player.id) {
        if (hit.kind === 'ability-start') this.casts++
        if (hit.kind === 'tool' && hit.disrupted) this.counters++
        const ability =
          hit.kind === 'ability-start' && hit.species
            ? speciesRules[hit.species].ability.name
            : hit.kind === 'tool'
              ? hit.tool
              : undefined
        if (ability) this.abilities[ability] = (this.abilities[ability] ?? 0) + 1
        if (hit.kind === 'evolve' && hit.species && !this.mutations.includes(hit.species))
          this.mutations.push(hit.species)
        if (hit.kind === 'evolve') this.lastActivity = this.ticks
        if (hit.kind === 'evolve' && this.firstEvolution === null)
          this.firstEvolution = Math.floor(
            (arena.tick - player.bornAt) / simulationConfig.ticksPerSecond,
          )
      }
      if (
        hit.kind === 'consume' &&
        hit.owner === player.id &&
        hit.victimOwner !== undefined &&
        death?.kind === 'death' &&
        death.cellId === hit.sourceId
      ) {
        const kind = victimKind(hit.victimOwner)
        if (kind !== 'same-account') {
          this.multi =
            arena.tick - this.lastQualifyingKill <=
            combatRules.multiKillSeconds * simulationConfig.ticksPerSecond
              ? this.multi + 1
              : 1
          this.lastQualifyingKill = arena.tick
          this.bestMulti = Math.max(this.bestMulti, this.multi)
        }
        if (kind === 'bot') this.bots++
        if (kind !== 'bot' && kind !== 'same-account') {
          this.humans++
          if (
            kind !== 'human' &&
            this.opponents.size < seasonDefaults.maximumRecordedOpponentsPerLife
          )
            this.opponents.add(kind)
          this.lastActivity = this.ticks
        }
      }
    }
    if (
      this.ticks - this.lastActivity <
      seasonDefaults.activeWindowSeconds * simulationConfig.ticksPerSecond
    )
      this.engagedTicks++
  }
  /**
   * The participation report is per event and per owner. The first observation is the baseline,
   * so a respawned seat does not inherit its previous life's collection. A new event starts at 0.
   */
  private seasonal(arena: Arena, player: Player) {
    const state = arena.worldEvents.state,
      report = arena.worldEvents.report(player.id)
    const now = {
      event: state.id,
      gold: report?.goldCollected ?? 0,
      hits: state.kind === 'world-boss' ? (report?.points ?? 0) : 0,
      exposure: state.kind === 'black-hole' ? (report?.exposureTicks ?? 0) : 0,
    }
    const last =
      this.seen === null
        ? now
        : this.seen.event !== now.event
          ? { event: now.event, gold: 0, hits: 0, exposure: 0 }
          : this.seen
    this.gold += Math.max(0, now.gold - last.gold)
    this.bossHits += Math.max(0, now.hits - last.hits)
    this.voidTicks += Math.max(0, now.exposure - last.exposure)
    this.seen = now
  }
  /** Authoritative counters so far, for completion notices. Nothing here is persisted. */
  progress(player: Player) {
    return {
      food: player.foodEaten,
      absorb: this.opponents.size + this.bots,
      survive: Math.floor(this.engagedTicks / simulationConfig.ticksPerSecond),
      evolve: this.species.size ? 1 : 0,
      abilities: this.casts,
      counters: this.counters,
      events: this.events,
      peak: Math.round(player.peakMass),
      species: this.species as ReadonlySet<Species>,
      eventKinds: this.eventKinds as readonly WorldEventKind[],
    }
  }
  finish(player: Player): LifeReceipt | undefined {
    if (this.finished) return
    this.finished = true
    return {
      id: this.id,
      account: this.account,
      endedAt: this.now(),
      startedAtMs: this.startedAtMs,
      activeSeconds: Math.floor(this.engagedTicks / simulationConfig.ticksPerSecond),
      objectives: this.objectives,
      opponents: [...this.opponents],
      cause: player.diedAt === null ? 'departure' : 'absorbed',
      abilities: this.abilities,
      mutations: this.mutations,
      mode: this.mode,
      ...(this.grants.length ? { grants: this.grants } : {}),
      abilityCasts: this.casts,
      bestStreak: this.humans + this.bots,
      bestMulti: this.bestMulti,
      escapes: player.combat?.escapes ?? 0,
      counters: this.counters,
      eventKinds: this.eventKinds,
      gold: this.gold,
      bossHits: this.bossHits,
      voidSeconds: Math.floor(this.voidTicks / simulationConfig.ticksPerSecond),
      firstEvolutionSeconds: this.firstEvolution,
      seconds: Math.floor(this.ticks / simulationConfig.ticksPerSecond),
      peak: Math.round(player.peakMass),
      rank: player.bestRank,
      food: player.foodEaten,
      humans: this.humans,
      bots: this.bots,
      events: this.events,
      species: [...this.species],
    }
  }
}
