import { randomUUID } from 'node:crypto'
import {
  fieldLimits,
  speciesRules,
  combatRules,
  progressionRules,
  simulationConfig,
  type Species,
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
  private casts = 0
  private firstEvolution: number | null = null
  private species = new Set<Species>()
  private abilities: Record<string, number> = {}
  private mutations: Species[] = []
  private events = 0
  private humans = 0
  private bots = 0
  private lastQualifyingKill = -Infinity
  private multi = 0
  private bestMulti = 0
  private grants: FieldGrant[] = []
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
  ) {}
  observe(
    arena: Arena,
    player: Player,
    victimKind: (id: number) => 'human' | 'bot' | 'same-account',
  ) {
    if (this.finished) return
    this.ticks++
    if (player.species) this.species.add(player.species)
    if (this.credited.credit(arena, player, this.account)) this.events++
    for (let i = 0; i < arena.events.length; i++) {
      const hit = arena.events[i]!,
        death = arena.events[i + 1]
      if (hit.owner === player.id) {
        if (hit.kind === 'ability-start') this.casts++
        const ability =
          hit.kind === 'ability-start' && hit.species
            ? speciesRules[hit.species].ability.name
            : hit.kind === 'tool'
              ? hit.tool
              : undefined
        if (ability) this.abilities[ability] = (this.abilities[ability] ?? 0) + 1
        if (hit.kind === 'evolve' && hit.species && !this.mutations.includes(hit.species))
          this.mutations.push(hit.species)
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
        if (kind === 'human') this.humans++
      }
    }
  }
  finish(player: Player): LifeReceipt | undefined {
    if (this.finished) return
    this.finished = true
    return {
      id: this.id,
      account: this.account,
      endedAt: new Date(),
      cause: player.diedAt === null ? 'departure' : 'absorbed',
      abilities: this.abilities,
      mutations: this.mutations,
      mode: this.mode,
      ...(this.grants.length ? { grants: this.grants } : {}),
      abilityCasts: this.casts,
      bestStreak: this.humans + this.bots,
      bestMulti: this.bestMulti,
      escapes: player.combat?.escapes ?? 0,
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
