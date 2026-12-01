import { networkConfig as net, simulationConfig } from '@mutant-io/game-config'
import {
  Arena,
  groupCenter,
  moveCell,
  neutralEvolution,
  separateSiblings,
  type Cell,
  type Entity,
  type Player,
  type PlayerInput,
  type Point,
} from '@mutant-io/simulation'
import type { ArenaSnapshot, InputFrame, OwnerState } from '@mutant-io/shared'

function owner(id: number): Player {
  return {
    ...neutralEvolution(),
    id,
    cells: new Set(),
    aim: { x: 1, y: 0 },
    splitAt: 0,
    ejectAt: 0,
    bornAt: 0,
    diedAt: null,
    protectedUntil: 0,
    peakMass: 0,
    foodEaten: 0,
    cellsEaten: 0,
    opponentsDefeated: 0,
    partialLosses: 0,
    bestRank: null,
    lastSpecies: null,
  }
}
interface Sample extends Point {
  tick: number
}
/** A read replica. Only the movement of locally owned cells is predicted. */
export class ArenaReplica {
  readonly world = { arena: new Arena(0, 0), player: owner(0) }
  private history: InputFrame[] = []
  private samples = new Map<number, Sample[]>()
  private offsets = new Map<number, Point>()
  private displayTick = 0
  private ticksSinceSnapshot = 0
  private latest = -1
  private newestSeq = 0
  get nextSeq() {
    return this.newestSeq + 1
  }
  get pending() {
    return this.history.length
  }
  private move(input: PlayerInput, tick: number) {
    const player = this.world.player,
      center = groupCenter(player)
    for (const cell of player.cells) {
      cell.previousX = cell.x
      cell.previousY = cell.y
      // Dash displacement arrives in server frames. Never advance the burst from an input edge.
      if (player.species !== 'predator' || this.latest >= player.abilityUntil)
        moveCell(cell, input.steering, center, player, tick)
    }
    for (const a of player.cells)
      for (const b of player.cells) {
        if (b.id <= a.id || tick >= Math.max(a.mergeAt, b.mergeAt)) continue
        const dx = b.x - a.x,
          dy = b.y - a.y,
          distance = Math.hypot(dx, dy)
        if (distance < a.radius + b.radius) separateSiblings(a, b, dx, dy, distance)
      }
    for (const c of player.cells) this.world.arena.index.update(c)
  }
  predict(input: InputFrame) {
    if (this.latest < 0 || this.history.length >= net.maxPredictionHistory) return false
    this.history.push(input)
    this.newestSeq = input.seq
    this.move(input, this.latest + this.history.length)
    return true
  }
  private drop(id: number) {
    const arena = this.world.arena,
      body = arena.entities.get(id)
    if (!body) return
    arena.index.remove(body)
    arena.entities.delete(id)
    this.samples.delete(id)
    this.offsets.delete(id)
    if (body.kind === 'cell') {
      const p = arena.players.get(body.owner)
      p?.cells.delete(body)
      if (p && !p.cells.size && p.id !== this.world.player.id) arena.players.delete(p.id)
    }
    if (body.kind === 'pellet') arena.pellets.delete(body)
    if (body.kind === 'hazard') arena.hazards.delete(body)
    if (body.kind === 'food' && body.eventId === undefined) arena.foodCount--
  }
  private sample(body: Entity, tick: number) {
    const samples = this.samples.get(body.id) ?? []
    if (samples.at(-1)?.tick === tick) samples.pop()
    samples.push({ tick, x: body.x, y: body.y })
    if (samples.length > net.maxSnapshots) samples.shift()
    this.samples.set(body.id, samples)
  }
  apply(frame: ArenaSnapshot) {
    if (!frame.baseline && frame.tick < this.latest) return false
    const { arena } = this.world
    const previous = new Map<number, Point>()
    for (const cell of this.world.player.cells) {
      const offset = this.offsets.get(cell.id)
      previous.set(cell.id, { x: cell.x + (offset?.x ?? 0), y: cell.y + (offset?.y ?? 0) })
    }
    if (frame.baseline) {
      for (const id of arena.entities.keys()) this.drop(id)
      arena.players.clear()
      this.history = []
      this.offsets.clear()
      previous.clear()
      this.displayTick = frame.tick - (net.interpolationMs * simulationConfig.ticksPerSecond) / 1000
      this.newestSeq = frame.ack
    }
    if (frame.baseline || frame.tick > this.latest) this.ticksSinceSnapshot = 0
    arena.worldEvents.state = frame.worldEvent
    const previousTick = this.latest
    this.latest = arena.tick = frame.tick
    if (this.world.player.id !== frame.self.id) this.world.player = owner(frame.self.id)
    const self = this.world.player
    Object.assign(self, frame.self satisfies OwnerState)
    arena.players.set(self.id, self)
    for (const id of frame.removed) this.drop(id)
    for (const data of frame.bodies) {
      const source = arena.entities.get(data.id)
      const body: Entity = source ? Object.assign(source, data) : { ...data }
      if (!source) {
        arena.entities.set(body.id, body)
        if (body.kind === 'cell') {
          const p = arena.players.get(body.owner) ?? owner(body.owner)
          p.cells.add(body)
          arena.players.set(p.id, p)
        } else if (body.kind === 'pellet') arena.pellets.add(body)
        else if (body.kind === 'hazard') arena.hazards.add(body)
        else if (body.eventId === undefined) arena.foodCount++
      }
      arena.index.update(body)
      if (
        (body.kind === 'food' && body.movedAt === undefined) ||
        (body.kind === 'cell' && body.owner === self.id)
      )
        continue
      this.sample(body, frame.tick)
    }
    for (const [id, x, y] of frame.movedFood ?? []) {
      const food = arena.entities.get(id)
      if (food?.kind !== 'food') continue
      if (!this.samples.has(id)) this.sample(food, previousTick)
      food.x = x
      food.y = y
      food.movedAt = frame.tick
      arena.index.update(food)
      this.sample(food, frame.tick)
    }
    for (const state of frame.forms) {
      const p = arena.players.get(state.id)
      if (p && p !== self) Object.assign(p, state)
    }
    this.history = this.history.filter((input) => input.seq > frame.ack)
    for (const [i, input] of this.history.entries()) this.move(input, frame.tick + i + 1)
    for (const cell of self.cells) {
      const before = previous.get(cell.id)
      if (!before) continue
      const dx = before.x - cell.x,
        dy = before.y - cell.y
      if (Math.hypot(dx, dy) < Math.max(100, cell.radius * 2))
        this.offsets.set(cell.id, { x: dx, y: dy })
      else this.offsets.delete(cell.id)
    }
    return true
  }
  present(ms: number) {
    const delay = (net.interpolationMs * simulationConfig.ticksPerSecond) / 1000
    const step = (ms * simulationConfig.ticksPerSecond) / 1000
    this.ticksSinceSnapshot += step
    const target = this.latest - delay + Math.min(delay, this.ticksSinceSnapshot)
    // Let fresh samples refill the interpolation buffer after a stall without rewinding.
    this.displayTick = Math.max(
      this.displayTick,
      this.latest - delay * 2,
      Math.min(target, this.displayTick + step * 1.15),
    )
    const decay = Math.exp(-ms / 75)
    for (const [id, offset] of this.offsets) {
      offset.x *= decay
      offset.y *= decay
      if (Math.abs(offset.x) + Math.abs(offset.y) < 0.05) this.offsets.delete(id)
    }
  }
  position(body: Entity, alpha: number): Point {
    if (body.kind === 'cell' && body.owner === this.world.player.id) {
      const c: Cell = body,
        off = this.offsets.get(c.id)
      return {
        x: c.previousX + (c.x - c.previousX) * alpha + (off?.x ?? 0),
        y: c.previousY + (c.y - c.previousY) * alpha + (off?.y ?? 0),
      }
    }
    const list = this.samples.get(body.id)
    if (!list?.length) return body
    let a = list[0]!
    for (const b of list) {
      if (b.tick >= this.displayTick) {
        const t =
          b.tick === a.tick ? 0 : Math.max(0, (this.displayTick - a.tick) / (b.tick - a.tick))
        return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
      }
      a = b
    }
    return a
  }
}
