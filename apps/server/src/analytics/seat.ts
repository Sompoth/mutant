import { simulationConfig } from '@mutant-io/game-config'
import type { Arena, Player } from '@mutant-io/simulation'
import { once, type AnalyticsCollector } from './collector.js'

const firsts = [
  'first_food',
  'first_absorb',
  'first_split',
  'first_evolution',
  'first_death',
] as const

/**
 * One account's gameplay session in one room: from taking the seat to the final departure,
 * across any reconnection inside the grace period. Reads only host state, so a client cannot
 * report a milestone. Recording appends to the collector's memory queue.
 */
export class SeatAnalytics {
  private readonly joinedAt: number
  private lifeTick: number
  private dead = false
  private ended = false
  private pending = new Set<string>(firsts)
  constructor(
    private readonly collector: AnalyticsCollector,
    readonly account: string,
    readonly mode: string,
    arena: Arena,
    private readonly now = () => Date.now(),
  ) {
    this.joinedAt = this.now()
    this.lifeTick = arena.tick
    collector.active(account)
    collector.record({ name: 'game_joined', account, mode })
    collector.record({
      name: 'first_game_joined',
      account,
      mode,
      key: once('first_game_joined', account),
    })
  }
  private first(name: (typeof firsts)[number], detail?: string) {
    if (!this.pending.delete(name)) return
    this.collector.record({
      name,
      account: this.account,
      mode: this.mode,
      key: once(name, this.account),
      ...(detail ? { detail } : {}),
    })
  }
  /** Called once per fixed step for a seated account. Cheap once every first is recorded. */
  observe(arena: Arena, player: Player, isBot: (owner: number) => boolean) {
    if (this.ended) return
    if (this.pending.size) {
      if (player.foodEaten > 0) this.first('first_food')
      if (player.species) this.first('first_evolution', player.species)
      for (const e of arena.events) {
        if (e.owner !== player.id) continue
        if (e.kind === 'split') this.first('first_split')
        else if (e.kind === 'consume' && e.victimOwner !== undefined && e.victimOwner !== player.id)
          this.first('first_absorb', isBot(e.victimOwner) ? 'bot' : 'human')
      }
    }
    if (!this.dead && player.diedAt !== null) {
      this.dead = true
      this.first('first_death')
      this.collector.record({
        name: 'life_completed',
        account: this.account,
        mode: this.mode,
        detail: 'absorbed',
        value: Math.floor((arena.tick - this.lifeTick) / simulationConfig.ticksPerSecond),
      })
    }
  }
  respawned(arena: Arena) {
    if (this.ended) return
    this.dead = false
    this.lifeTick = arena.tick
    this.collector.record({ name: 'respawn', account: this.account, mode: this.mode })
  }
  /** The final departure. A live organism ends its life by departure. */
  end(arena: Arena, player: Player | undefined) {
    if (this.ended) return
    this.ended = true
    if (!this.dead && player?.cells.size)
      this.collector.record({
        name: 'life_completed',
        account: this.account,
        mode: this.mode,
        detail: 'departure',
        value: Math.floor((arena.tick - this.lifeTick) / simulationConfig.ticksPerSecond),
      })
    this.collector.record({
      name: 'session_completed',
      account: this.account,
      mode: this.mode,
      value: Math.floor((this.now() - this.joinedAt) / 1000),
    })
  }
}
