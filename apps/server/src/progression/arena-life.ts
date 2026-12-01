import { randomUUID } from 'node:crypto'
import { progressionRules, simulationConfig, type Species } from '@mutant-io/game-config'
import { eventRunning, type Arena, type Player } from '@mutant-io/simulation'
import type { LifeReceipt } from './contracts.js'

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
    if (!eventRunning(state) || this.accounts.has(account)) return false
    const participation = arena.worldEvents.report(player.id)
    if (
      !participation ||
      (participation.goldCollected === 0 &&
        participation.exposureTicks <
          simulationConfig.ticksPerSecond * progressionRules.eventExposureSeconds)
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
  private species = new Set<Species>()
  private events = 0
  private humans = 0
  private bots = 0
  finished = false
  constructor(
    private account: string,
    private credited: EventCredits,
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
      if (
        hit.kind === 'consume' &&
        hit.owner === player.id &&
        hit.victimOwner !== undefined &&
        death?.kind === 'death' &&
        death.cellId === hit.sourceId
      ) {
        const kind = victimKind(hit.victimOwner)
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
