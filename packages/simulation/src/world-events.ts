import {
  arenaConfig,
  worldEventConfig as timing,
  worldEventKinds,
  worldEventRules as rules,
  voidMoteRules,
  type SeasonalArenaRules,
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
import { isPhased } from './evolution.js'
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
  exit?: Point
  progress?: number
  contested?: boolean
  pulseAt?: number
}
export interface Participation {
  gateReadyAt?: number
  points?: number
  qualified?: boolean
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
  private controller: number | undefined
  private held = 0
  private gateOccupied = new Set<number>()
  private nextAnnouncement = 0
  private nextWave = 0
  private spawned = 0
  private drops = new Map<number, number>()
  private speeds = new Map<number, number>()
  /** Scheduled seasonal rules. Null keeps the standard rotation. */
  private feature: SeasonalArenaRules | null = null
  private participation = new Map<number, Participation & { lastExposure: number }>()

  constructor(
    seed: number,
    private frequency: 'standard' | 'frequent' | 'off' = 'standard',
    readonly size: number = arenaConfig.size,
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
            (this.frequency === 'frequent' ? timing.frequentIntervalScale : 1) *
            (this.feature?.intervalScale ?? 1),
        )
  }
  /**
   * Applies a seasonal event's arena rules from the next scheduled event on. A running event keeps
   * its kind. Ranked and private rooms never call this, so their rotation stays balanced.
   */
  setFeature(feature: SeasonalArenaRules | null) {
    if (this.frequency === 'off') return
    this.feature = feature?.featured.length ? feature : null
    const featured = this.feature?.featured
    if (featured && !featured.includes(this.nextKind)) this.nextKind = featured[0]!
  }
  get featured() {
    return this.feature
  }
  private following(kind: WorldEventKind) {
    const featured = this.feature?.featured
    if (featured?.length) return featured[(featured.indexOf(kind) + 1) % featured.length]!
    return worldEventKinds[(worldEventKinds.indexOf(kind) + 1) % worldEventKinds.length]!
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
      span = this.size - 2 * inset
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
    this.nextKind = this.following(kind)
    this.controller = undefined
    this.held = 0
    const until = arena.tick + ticksFor(timing.announcement)
    this.state = {
      id: old.id + 1,
      kind,
      center,
      phase: 'announced',
      ...(kind === 'world-boss'
        ? {
            progress: rules['world-boss'].health,
            pulseAt: until + ticksFor(rules['world-boss'].pulseSeconds),
          }
        : {}),
      ...(kind === 'king-arena' ? { progress: 0 } : {}),
      ...(kind === 'portals'
        ? {
            exit: {
              x: center.x + (center.x < this.size / 2 ? 1 : -1) * rules.portals.span,
              y: center.y + (center.y < this.size / 2 ? 1 : -1) * rules.portals.span,
            },
          }
        : {}),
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
    this.gateOccupied.clear()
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
    if (
      (this.state.kind === 'golden-rain' || this.state.kind === 'treasure-zone') &&
      eventRunning(this.state)
    )
      this.rain(arena)
    else if (
      this.state.kind === 'black-hole' &&
      this.feature?.voidMotes &&
      eventRunning(this.state)
    )
      this.motes(arena)
  }
  /** Valuable motes scattered through a black hole's pull ring, through the ordinary drop path. */
  private motes(arena: Arena) {
    const m = voidMoteRules,
      center = this.state.center!
    for (const [id, expires] of this.drops) if (arena.tick >= expires) arena.expireEventFood(id)
    if (arena.tick < this.nextWave) return
    this.nextWave = arena.tick + ticksFor(m.waveSeconds)
    const count = Math.min(m.waveCount, m.maxLive - this.drops.size, m.maxSpawned - this.spawned)
    for (let i = 0; i < count; i++) {
      const a = this.random() * 2 * Math.PI,
        r = Math.sqrt(
          m.innerRadius ** 2 + this.random() * (m.outerRadius ** 2 - m.innerRadius ** 2),
        )
      const food = arena.addFood(
        { x: center.x + r * Math.cos(a), y: center.y + r * Math.sin(a) },
        this.state.id,
      )
      this.drops.set(food.id, arena.tick + ticksFor(m.lifetime))
      this.spawned++
    }
  }
  private occupants(arena: Arena, center: Point, radius: number) {
    const owners = new Set<number>()
    for (const cell of arena.index.query(
      center.x - radius,
      center.y - radius,
      center.x + radius,
      center.y + radius,
    )) {
      if (cell.kind !== 'cell' || Math.hypot(cell.x - center.x, cell.y - center.y) > radius)
        continue
      const owner = arena.players.get(cell.owner)!
      if (owner.protectedUntil <= arena.tick && !isPhased(owner, arena.tick)) owners.add(owner.id)
    }
    return owners
  }
  resolveObjectives(arena: Arena) {
    const s = this.state,
      c = s.center
    if (!c || !eventRunning(s)) return
    if (s.kind === 'portals' && s.exit && arena.tick % 3 === 0) {
      const touching = new Set<number>()
      for (const [entry, exit] of [
        [c, s.exit],
        [s.exit, c],
      ] as const) {
        for (const id of this.occupants(arena, entry, rules.portals.radius)) {
          if (touching.has(id)) continue
          touching.add(id)
          if (
            this.gateOccupied.has(id) ||
            (this.participation.get(id)?.gateReadyAt ?? 0) > arena.tick
          )
            continue
          if (arena.transferThroughGate(arena.players.get(id)!, entry, exit)) {
            const cell = arena.players.get(id)!.cells.values().next().value!
            arena.events.push({
              kind: 'transit',
              owner: id,
              objective: s.id,
              occurredAt: arena.tick,
              cellId: cell.id,
              x: cell.x,
              y: cell.y,
              fromX: cell.x,
              fromY: cell.y,
              radius: cell.radius,
            })
            const p = this.record(id)
            p.gateReadyAt = arena.tick + ticksFor(rules.portals.transitCooldown)
            p.points = (p.points ?? 0) + 1
            p.qualified = true
          }
        }
      }
      this.gateOccupied = touching
    } else if (s.kind === 'king-arena') {
      const owners = this.occupants(arena, c, rules['king-arena'].radius),
        id = owners.size === 1 ? owners.values().next().value : undefined
      this.held = id === undefined ? 0 : id === this.controller ? this.held + 1 : 1
      this.controller = id
      const contested = owners.size > 1
      const seconds = Math.floor(this.held / ticksFor(1))
      if (seconds !== s.progress || contested !== !!s.contested)
        this.state = { ...s, progress: seconds, contested }
      if (id !== undefined) {
        const p = this.record(id)
        p.points = Math.max(p.points ?? 0, seconds)
        if (seconds >= rules['king-arena'].captureSeconds) {
          p.qualified = true
          this.finish(arena, false)
        }
      }
    } else if (s.kind === 'world-boss') {
      const boss = rules['world-boss'],
        r = boss.coreRadius
      let hp = s.progress ?? boss.health
      if (arena.pellets.size)
        for (const shot of arena.index.query(c.x - r, c.y - r, c.x + r, c.y + r)) {
          if (
            !hp ||
            shot.kind !== 'pellet' ||
            Math.hypot(shot.x - c.x, shot.y - c.y) > r + shot.radius
          )
            continue
          const owner = arena.players.get(shot.owner)
          if (
            !owner?.cells.size ||
            shot.expiresAt - ticksFor(arenaConfig.ejectLifetime) < owner.bornAt ||
            owner.protectedUntil > arena.tick ||
            isPhased(owner, arena.tick) ||
            !arena.expireObjectivePellet(shot)
          )
            continue
          hp--
          const p = this.record(owner.id)
          p.points = (p.points ?? 0) + 1
        }
      if (hp !== s.progress) this.state = { ...s, progress: hp }
      if (!hp) {
        for (const [id, p] of this.participation)
          p.qualified = !!arena.players.get(id)?.cells.size && (p.points ?? 0) >= boss.minHits
        this.finish(arena, false)
        return
      }
      if (s.pulseAt !== undefined && arena.tick >= s.pulseAt) {
        for (const id of this.occupants(arena, c, boss.radius))
          for (const cell of arena.players.get(id)!.cells) {
            const dx = cell.x - c.x,
              dy = cell.y - c.y,
              distance = Math.hypot(dx, dy)
            if (distance > 0 && distance <= boss.radius) {
              cell.impulseX += (dx / distance) * boss.pulseImpulse
              cell.impulseY += (dy / distance) * boss.pulseImpulse
            }
          }
        this.state = { ...this.state, pulseAt: arena.tick + ticksFor(boss.pulseSeconds) }
      }
    }
  }
  private rain(arena: Arena) {
    const rain =
        this.state.kind === 'treasure-zone' ? rules['treasure-zone'] : rules['golden-rain'],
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
    if (this.state.kind === 'treasure-zone') {
      entry.points = entry.goldCollected
      entry.qualified = entry.goldCollected >= rules['treasure-zone'].quota
    }
  }
  report(owner: number): Participation | null {
    const e = this.participation.get(owner)
    return e
      ? {
          ...(e.points !== undefined ? { points: e.points, qualified: !!e.qualified } : {}),
          ...(e.gateReadyAt !== undefined ? { gateReadyAt: e.gateReadyAt } : {}),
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
  respawn(id: number) {
    if (this.state.kind !== 'golden-rain' && this.state.kind !== 'black-hole') this.forgetOwner(id)
  }
  forgetOwner(id: number) {
    if (this.controller === id) {
      this.controller = undefined
      this.held = 0
    }
    this.participation.delete(id)
    this.gateOccupied.delete(id)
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
    moveWithinWalls(body, dx * fraction, dy * fraction, undefined, this.size)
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
      setMass(cell, cell.mass - loss, this.size)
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
