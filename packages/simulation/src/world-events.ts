import {
  arenaConfig,
  worldEventConfig as timing,
  worldEventRules as rules,
  type WorldEventKind,
} from '@mutant-io/game-config'
import type { Arena } from './arena.js'
import { moveWithinWalls } from './walls.js'
import {
  groupCenter,
  setMass,
  type Cell,
  type Disc,
  type Food,
  type Player,
  type Point,
  type Pellet,
} from './entities.js'
import { stepSeconds as dt, ticksFor } from './fixed-step.js'
import { movementSpeed } from './movement.js'

export type EventControl = WorldEventKind | 'cancel' | 'inspect'
/** Development hosts pass only a validated command and their own observed player. */
export function controlWorldEvent(arena: Arena, player: Player, command: EventControl) {
  const events = arena.worldEvents
  if (command === 'inspect') {
    const s = events.inspect()
    return `Event ${s.phase} · ${s.liveDrops} live drops · ${s.spawned} spawned · ${s.participants} participants`
  }
  if (command === 'cancel') return events.cancel(arena) ? 'Event cancelled.' : 'No event to cancel.'
  return events.trigger(arena, command, player.cells.size ? groupCenter(player) : undefined)
    ? rules[command].name + ' announced.'
    : 'Event unavailable.'
}
export type EventPhase = 'scheduled' | 'announced' | 'active' | 'ending' | 'completed' | 'cooldown'
export interface WorldEventState {
  id: number
  kind: WorldEventKind | null
  phase: EventPhase
  center: Point | null
  until: number
  activeUntil: number
  cancelled: boolean
}
export interface Participation {
  goldCollected: number
  massGained: number
  exposureTicks: number
  massDrained: number
}
export function eventRunning(state: WorldEventState) {
  return state.phase === 'active' || state.phase === 'ending'
}
export function eventRegion(state: WorldEventState) {
  return state.center && state.kind && (state.phase === 'announced' || eventRunning(state))
    ? { center: state.center, kind: state.kind, radius: rules[state.kind].radius }
    : null
}

/** Per-arena fixed-tick lifecycle. Clients only consume the public state and their own report. */
export class WorldEvents {
  state: WorldEventState
  private rng: number
  private nextKind: WorldEventKind
  private nextAnnouncement = 0
  private nextWave = 0
  private spawned = 0
  private drops = new Map<number, number>()
  private speeds = new Map<number, number>()
  private participation = new Map<number, Participation & { lastExposure: number }>()

  constructor(
    seed: number,
    private frequency: 'standard' | 'frequent' | 'off' = 'standard',
  ) {
    this.rng = (seed ^ 0x4b56f19d) >>> 0
    this.nextKind = this.random() < 0.5 ? 'golden-rain' : 'black-hole'
    this.state = this.schedule(0, 0)
  }
  private random() {
    this.rng = (Math.imul(this.rng, 1664525) + 1013904223) >>> 0
    return this.rng / 4294967296
  }
  private interval() {
    return this.frequency === 'off'
      ? Number.MAX_SAFE_INTEGER
      : ticksFor(
          (timing.minInterval + this.random() * (timing.maxInterval - timing.minInterval)) *
            (this.frequency === 'frequent' ? timing.frequentIntervalScale : 1),
        )
  }
  private schedule(tick: number, id: number): WorldEventState {
    this.nextAnnouncement = Math.max(tick + 1, this.nextAnnouncement || tick + this.interval())
    return {
      id,
      kind: null,
      phase: 'scheduled',
      center: null,
      until: this.nextAnnouncement,
      activeUntil: 0,
      cancelled: false,
    }
  }
  blocksSpawn(point: Point, radius: number) {
    const s = this.state
    return (
      s.kind === 'black-hole' &&
      s.center !== null &&
      (s.phase === 'announced' || eventRunning(s)) &&
      Math.hypot(point.x - s.center.x, point.y - s.center.y) <= rules['black-hole'].radius + radius
    )
  }
  trigger(arena: Arena, kind: WorldEventKind, preferred?: Point) {
    const old = this.state
    if (this.frequency === 'off') return false
    if (old.phase !== 'scheduled' && old.phase !== 'cooldown') return false
    const inset = rules[kind].radius + timing.edgeMargin,
      span = arenaConfig.size - 2 * inset
    let center: Point | undefined
    for (let i = 0; i < timing.positionAttempts; i++) {
      const p =
        i === 0 && preferred
          ? {
              x: Math.min(inset + span, Math.max(inset, preferred.x)),
              y: Math.min(inset + span, Math.max(inset, preferred.y)),
            }
          : { x: inset + this.random() * span, y: inset + this.random() * span }
      if (
        kind === 'black-hole' &&
        [...arena.players.values()].some(
          (owner) =>
            owner.protectedUntil > arena.tick &&
            [...owner.cells].some(
              (c) => Math.hypot(c.x - p.x, c.y - p.y) <= rules[kind].radius + c.radius,
            ),
        )
      )
        continue
      center = p
      break
    }
    if (!center) return false
    this.participation.clear()
    this.spawned = 0
    this.nextAnnouncement = arena.tick + this.interval()
    this.nextKind = kind === 'golden-rain' ? 'black-hole' : 'golden-rain'
    const until = arena.tick + ticksFor(timing.announcement)
    this.state = {
      id: old.id + 1,
      kind,
      center,
      phase: 'announced',
      until,
      activeUntil: until + ticksFor(rules[kind].duration),
      cancelled: false,
    }
    return true
  }
  cancel(arena: Arena) {
    if (this.state.phase !== 'announced' && !eventRunning(this.state)) return false
    this.finish(arena, true)
    return true
  }
  private finish(arena: Arena, cancelled: boolean) {
    for (const id of this.drops.keys()) arena.expireEventFood(id)
    this.drops.clear()
    this.speeds.clear()
    this.state = {
      ...this.state,
      phase: 'completed',
      cancelled,
      until: arena.tick + ticksFor(timing.summary),
    }
  }
  advance(arena: Arena) {
    const s = this.state
    if (arena.tick >= s.until) {
      switch (s.phase) {
        case 'scheduled':
          if (!this.trigger(arena, this.nextKind))
            this.state = { ...s, until: arena.tick + ticksFor(timing.cooldown) }
          break
        case 'announced':
          this.state = { ...s, phase: 'active', until: s.activeUntil - ticksFor(timing.ending) }
          this.nextWave = arena.tick
          break
        case 'active':
          this.state = { ...s, phase: 'ending', until: s.activeUntil }
          break
        case 'ending':
          this.finish(arena, false)
          break
        case 'completed':
          this.state = { ...s, phase: 'cooldown', until: arena.tick + ticksFor(timing.cooldown) }
          break
        case 'cooldown':
          this.participation.clear()
          this.spawned = 0
          this.state = this.schedule(arena.tick, s.id)
          break
      }
    }
    if (this.state.kind === 'golden-rain' && eventRunning(this.state)) this.rain(arena)
  }
  private rain(arena: Arena) {
    const rain = rules['golden-rain'],
      center = this.state.center!
    for (const [id, expires] of this.drops) if (arena.tick >= expires) arena.expireEventFood(id)
    if (arena.tick < this.nextWave) return
    this.nextWave = arena.tick + ticksFor(rain.waveSeconds)
    const count = Math.min(
      rain.waveCount,
      rain.maxLive - this.drops.size,
      rain.maxSpawned - this.spawned,
    )
    for (let i = 0; i < count; i++) {
      const a = this.random() * 2 * Math.PI,
        r = Math.sqrt(this.random()) * (rain.radius - arenaConfig.foodRadius)
      const food = arena.addFood(
        { x: center.x + r * Math.cos(a), y: center.y + r * Math.sin(a) },
        this.state.id,
      )
      this.drops.set(food.id, arena.tick + ticksFor(rain.lifetime))
      this.spawned++
    }
  }
  private record(owner: number) {
    let entry = this.participation.get(owner)
    if (!entry) {
      entry = {
        goldCollected: 0,
        massGained: 0,
        exposureTicks: 0,
        massDrained: 0,
        lastExposure: -1,
      }
      this.participation.set(owner, entry)
    }
    return entry
  }
  collect(owner: number, food: Food) {
    if (food.eventId !== this.state.id || !this.drops.delete(food.id)) return
    const entry = this.record(owner)
    entry.goldCollected++
    entry.massGained += food.mass
  }
  report(owner: number): Participation | null {
    const e = this.participation.get(owner)
    return e
      ? {
          goldCollected: e.goldCollected,
          massGained: e.massGained,
          exposureTicks: e.exposureTicks,
          massDrained: e.massDrained,
        }
      : null
  }
  inspect() {
    return {
      phase: this.state.phase,
      spawned: this.spawned,
      liveDrops: this.drops.size,
      moving: this.speeds.size,
      participants: this.participation.size,
    }
  }
  forget(id: number) {
    this.drops.delete(id)
    this.speeds.delete(id)
  }
  forgetOwner(id: number) {
    this.participation.delete(id)
  }
  get pulling() {
    return this.state.kind === 'black-hole' && eventRunning(this.state)
  }
  private pull(body: Disc, maxSpeed: number, previousSpeed = this.speeds.get(body.id) ?? 0) {
    const center = this.state.center!,
      hole = rules['black-hole']
    const dx = center.x - body.x,
      dy = center.y - body.y,
      distance = Math.hypot(dx, dy)
    if (distance >= hole.radius || !distance) {
      this.speeds.delete(body.id)
      return distance
    }
    const speed = Math.min(
      maxSpeed,
      previousSpeed + hole.acceleration * (1 - distance / hole.radius) * dt,
    )
    const fraction = Math.min(1, (speed * dt) / distance)
    moveWithinWalls(body, dx * fraction, dy * fraction)
    this.speeds.set(body.id, speed)
    return Math.hypot(center.x - body.x, center.y - body.y)
  }
  pullCell(arena: Arena, cell: Cell, owner: Player) {
    if (!this.pulling) return
    if (owner.protectedUntil > arena.tick) {
      this.speeds.delete(cell.id)
      return
    }
    const hole = rules['black-hole']
    const distance = this.pull(
      cell,
      Math.min(
        hole.maxPullSpeed,
        movementSpeed(cell.mass, owner, arena.tick) * hole.escapeSpeedFraction,
      ),
    )
    if (distance >= hole.radius) return
    const entry = this.record(owner.id)
    if (entry.lastExposure !== arena.tick) {
      entry.lastExposure = arena.tick
      entry.exposureTicks++
    }
    if (distance >= hole.coreRadius) return
    const surplus = Math.max(0, groupCenter(owner).mass - arenaConfig.metabolicFloor)
    const loss = Math.min(surplus, cell.mass * hole.coreDrainPerSecond * dt)
    if (loss > 0) {
      setMass(cell, cell.mass - loss)
      entry.massDrained += loss
      arena.massFlow.decayed += loss
    }
  }
  pullPellet(body: Pellet) {
    if (!this.pulling) return
    this.pull(body, rules['black-hole'].maxPullSpeed, body.pullSpeed ?? 0)
    const speed = this.speeds.get(body.id)
    if (speed === undefined) delete body.pullSpeed
    else body.pullSpeed = speed
  }
  moveFood(arena: Arena) {
    if (!this.pulling) return
    const center = this.state.center!,
      r = rules['black-hole'].radius
    for (const body of arena.index.query(center.x - r, center.y - r, center.x + r, center.y + r)) {
      if (body.kind !== 'food') continue
      const { x, y } = body
      this.pull(body, rules['black-hole'].maxPullSpeed)
      if (x !== body.x || y !== body.y) {
        body.movedAt = arena.tick
        arena.index.update(body)
      }
    }
  }
}
