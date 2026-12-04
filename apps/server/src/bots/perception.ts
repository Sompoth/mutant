import { botConfig as tuning } from '@mutant-io/game-config'
import { ticksFor, type Arena, type Cell } from '@mutant-io/simulation'

type Pose = Pick<Cell, 'x' | 'y' | 'radius' | 'mass' | 'vx' | 'vy' | 'impulseX' | 'impulseY'>

/**
 * Delayed rival observation for bots. A connected player sees rivals after a network trip and an
 * interpolation buffer, so a bot reacts to rival cells as they were `delay` ticks ago. Its own
 * cells, food and hazards stay current, as a player's predicted cell and static bodies do.
 * The same viewed tick accompanies the bot's input, so host lag compensation treats it like a player.
 */
export class BotPerception {
  readonly delay: number
  private readonly frames = new Map<number, Map<number, Pose>>()
  constructor(delaySeconds: number = tuning.perceptionDelaySeconds) {
    this.delay = delaySeconds > 0 ? Math.max(1, ticksFor(delaySeconds)) : 0
  }
  /** Sample every cell at the arena's current tick. Call once per tick before bots decide. */
  record(arena: Arena) {
    if (!this.delay) return
    for (const tick of this.frames.keys())
      if (tick < arena.tick - this.delay || tick > arena.tick) this.frames.delete(tick)
    const poses = new Map<number, Pose>()
    for (const player of arena.players.values())
      for (const { id, x, y, radius, mass, vx, vy, impulseX, impulseY } of player.cells)
        poses.set(id, { x, y, radius, mass, vx, vy, impulseX, impulseY })
    this.frames.set(arena.tick, poses)
  }
  /** The tick whose rival poses the bot sees, or undefined until enough history exists. */
  view(arena: Arena) {
    if (!this.delay) return undefined
    const tick = arena.tick - this.delay
    return this.frames.has(tick) ? tick : undefined
  }
  /** A rival cell as the bot perceives it. Undefined if it did not yet exist at the viewed tick. */
  rival(arena: Arena, cell: Cell): Cell | undefined {
    const tick = this.view(arena)
    if (tick === undefined) return cell
    const pose = this.frames.get(tick)!.get(cell.id)
    return pose ? { ...cell, ...pose } : undefined
  }
}
