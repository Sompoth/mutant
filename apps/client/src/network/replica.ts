import { arenaConfig, networkConfig as net, simulationConfig } from '@mutant-io/game-config'
import {
  Arena,
  groupCenter,
  neutralEvolution,
  updateAim,
  moveCell,
  type Steering,
  type Cell,
  type Entity,
  type Player,
  type Point,
} from '@mutant-io/simulation'
import {
  hasInputAction,
  sameSteering,
  type ArenaSnapshot,
  type InputFrame,
  type OwnerState,
} from '@mutant-io/shared'
import { moveGroup, SplitPreview } from './owner-prediction.js'
import { SnapshotClock } from './snapshot-clock.js'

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
  private remoteOffsets = new Map<number, Point>()
  readonly clock = new SnapshotClock()
  correction = 0
  private lastAlpha = 1
  private renderSteering: Steering | undefined
  private forecast = new Map<number, Point>()
  private project() {
    this.forecast.clear()
    if (!this.renderSteering) return
    const player = this.preview?.player ?? this.world.player,
      center = groupCenter(player)
    for (const c of player.cells) {
      const next = { ...c }
      moveCell(next, this.renderSteering, center, player, this.localTick + 1)
      this.forecast.set(c.id, next)
    }
  }
  private acknowledgedSteering: InputFrame['steering'] = { mode: 'idle' }
  private lastAck = 0
  private latestStamp = -Infinity
  private credited = 0
  private preview: SplitPreview | undefined
  private extra: Cell[] = []
  get localTick() {
    return this.latest + this.history.length - this.credited
  }
  previewCells() {
    return this.extra
  }
  visualBody(e: Entity) {
    return this.preview?.byId.get(e.id) ?? e
  }
  displayCells() {
    return this.preview?.player.cells ?? this.world.player.cells
  }
  resetStream() {
    this.latest = -1
    this.lastAck = 0
    this.latestStamp = -Infinity
  }

  private latest = -1
  private newestSeq = 0
  get nextSeq() {
    return this.newestSeq + 1
  }
  get pending() {
    return this.history.length
  }
  private move(input: InputFrame, tick: number) {
    const player = this.world.player
    if (
      input.split &&
      player.cells.size &&
      tick >= player.splitAt &&
      !this.preview &&
      [...player.cells].some((c) => c.mass >= arenaConfig.minSplitMass)
    )
      this.preview = new SplitPreview(player)
    if (this.preview) {
      const pose = this.preview.player,
        center = groupCenter(pose)
      updateAim(pose, input.steering, center)
      if (input.split) this.preview.divide(input.seq, tick)
      moveGroup(pose, input.steering, tick, center)
      if (input.split) this.extra = [...pose.cells].filter((c) => c.id < 0)
    }
    moveGroup(player, input.steering, tick)
    for (const c of player.cells) this.world.arena.index.update(c)
  }
  predict(input: InputFrame) {
    if (this.latest < 0 || this.history.length >= net.maxPredictionHistory) return false
    this.history.push(input)
    this.newestSeq = input.seq
    this.move(input, this.localTick)
    return true
  }
  private drop(id: number) {
    const arena = this.world.arena,
      body = arena.entities.get(id)
    if (!body) return
    arena.index.remove(body)
    arena.entities.delete(id)
    this.samples.delete(id)
    this.remoteOffsets.delete(id)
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
  private latePosition(body: Entity | undefined) {
    if (!body) return
    const last = this.samples.get(body.id)?.at(-1)
    if (last && this.clock.displayTick > last.tick) return this.position(body, 1)
  }
  private sample(body: Entity, tick: number, before?: Point) {
    const samples = this.samples.get(body.id) ?? []
    if (samples.at(-1)?.tick === tick) samples.pop()
    const last = samples.at(-1)
    if (
      last &&
      Math.hypot(body.x - last.x, body.y - last.y) >
        net.snapDistance +
          (arenaConfig.ejectImpulse * Math.max(0, tick - last.tick)) /
            simulationConfig.ticksPerSecond
    )
      samples.length = 0
    samples.push({ tick, x: body.x, y: body.y })
    if (samples.length > net.maxSnapshots) samples.shift()
    this.samples.set(body.id, samples)
    if (before) {
      this.remoteOffsets.delete(body.id)
      const next = this.remotePosition(body),
        x = before.x - next.x,
        y = before.y - next.y,
        d = Math.hypot(x, y)
      if (samples.length > 1 && d > 0.05 && d < net.snapDistance)
        this.remoteOffsets.set(body.id, { x, y })
    }
  }
  apply(frame: ArenaSnapshot, arrival = performance.now()) {
    const stamp = frame.sentAt ?? (frame.tick * 1000) / simulationConfig.ticksPerSecond
    if (
      frame.tick < this.latest ||
      frame.ack < this.lastAck ||
      (frame.tick === this.latest &&
        frame.sentAt !== undefined &&
        (stamp < this.latestStamp || (!frame.baseline && stamp === this.latestStamp)))
    )
      return false
    const { arena } = this.world
    const previous = new Map<number, Point>()
    const physics = new Map<number, Point>()
    const provisional = this.extra.filter(
      (c) => Math.floor(-c.id / arenaConfig.maxCells) <= frame.ack,
    )
    for (const cell of this.displayCells()) {
      previous.set(cell.id, this.position(cell, this.lastAlpha))
      physics.set(cell.id, { x: cell.x, y: cell.y })
    }
    this.preview = undefined
    this.extra = []
    this.credited = 0
    this.latestStamp = stamp
    this.clock.receive(frame.tick, stamp, arrival, this.latest < 0 || frame.baseline)

    if (frame.baseline) {
      for (const id of arena.entities.keys()) this.drop(id)
      arena.players.clear()
      this.history = []
      this.offsets.clear()
      previous.clear()
      this.newestSeq = frame.ack
      this.acknowledgedSteering = { mode: 'idle' }
    }
    const newOwned: Cell[] = []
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
      const remoteBefore = this.latePosition(source)
      const body: Entity = source ? Object.assign(source, data) : { ...data }
      if (!source) {
        arena.entities.set(body.id, body)
        if (body.kind === 'cell') {
          const p = arena.players.get(body.owner) ?? owner(body.owner)
          p.cells.add(body)
          if (body.owner === self.id) newOwned.push(body)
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
      this.sample(body, frame.tick, remoteBefore)
    }
    for (const [id, x, y] of frame.movedFood ?? []) {
      const food = arena.entities.get(id)
      if (food?.kind !== 'food') continue
      const remoteBefore = this.latePosition(food)
      if (!this.samples.has(id)) this.sample(food, previousTick)
      food.x = x
      food.y = y
      food.movedAt = frame.tick
      arena.index.update(food)
      this.sample(food, frame.tick, remoteBefore)
    }
    for (const state of frame.forms) {
      const p = arena.players.get(state.id)
      if (p && p !== self) Object.assign(p, state)
    }
    for (const cmd of this.history)
      if (cmd.seq <= frame.ack) this.acknowledgedSteering = cmd.steering
    this.lastAck = frame.ack
    this.history = this.history.filter((cmd) => cmd.seq > frame.ack)
    while (this.credited < Math.min(frame.heldTicks ?? 0, this.history.length)) {
      const cmd = this.history[this.credited]!
      if (hasInputAction(cmd) || !sameSteering(cmd.steering, this.acknowledgedSteering)) break
      this.credited++
    }
    for (let i = this.credited; i < this.history.length; i++)
      this.move(this.history[i]!, frame.tick + 1 + i - this.credited)
    if (frame.events.some((e) => e.kind === 'split' && e.owner === self.id)) {
      for (const c of newOwned) {
        if (!provisional.length) break
        provisional.sort(
          (a, b) =>
            Math.hypot(a.birthX - c.birthX, a.birthY - c.birthY) -
            Math.hypot(b.birthX - c.birthX, b.birthY - c.birthY),
        )
        const p = previous.get(provisional.shift()!.id)
        if (p) previous.set(c.id, p)
      }
    }
    this.offsets.clear()
    this.project()
    this.correction = 0
    for (const cell of this.displayCells()) {
      const before = previous.get(cell.id)
      if (!before) continue
      const pose = this.position(cell, this.lastAlpha)
      const dx = before.x - pose.x,
        dy = before.y - pose.y,
        d = Math.hypot(dx, dy)
      const raw = physics.get(cell.id)
      if (raw)
        this.correction = Math.max(this.correction, Math.hypot(raw.x - cell.x, raw.y - cell.y))
      if (d > 0.01 && d < Math.max(net.snapDistance, cell.radius * 2))
        this.offsets.set(cell.id, { x: dx, y: dy })
    }
    return true
  }
  present(ms: number, steering?: Steering) {
    this.renderSteering = steering
    this.project()
    this.clock.advance(ms)
    const decay = Math.exp(-ms / net.correctionMs)
    for (const offsets of [this.offsets, this.remoteOffsets])
      for (const [id, offset] of offsets) {
        offset.x *= decay
        offset.y *= decay
        if (Math.abs(offset.x) + Math.abs(offset.y) < 0.05) offsets.delete(id)
      }
  }
  position(body: Entity, alpha: number): Point {
    if (body.kind === 'cell' && body.owner === this.world.player.id) {
      this.lastAlpha = alpha
      const c: Cell = this.preview?.byId.get(body.id) ?? body,
        off = this.offsets.get(c.id)
      const next = this.forecast.get(c.id)
      if (next)
        return {
          x: c.x + (next.x - c.x) * alpha + (off?.x ?? 0),
          y: c.y + (next.y - c.y) * alpha + (off?.y ?? 0),
        }
      return {
        x: c.previousX + (c.x - c.previousX) * alpha + (off?.x ?? 0),
        y: c.previousY + (c.y - c.previousY) * alpha + (off?.y ?? 0),
      }
    }
    const base = this.remotePosition(body),
      offset = this.remoteOffsets.get(body.id)
    return offset ? { x: base.x + offset.x, y: base.y + offset.y } : base
  }
  private remotePosition(body: Entity): Point {
    const list = this.samples.get(body.id)
    if (!list?.length) return body
    let a = list[0]!
    for (const b of list) {
      if (b.tick >= this.clock.displayTick) {
        const t =
          b.tick === a.tick ? 0 : Math.max(0, (this.clock.displayTick - a.tick) / (b.tick - a.tick))
        return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
      }
      a = b
    }
    if (body.kind === 'food' && this.latest > a.tick) return a
    const prev = list.at(-2)
    if (
      !prev ||
      a.tick <= prev.tick ||
      ('vx' in body &&
        body.vx === 0 &&
        body.vy === 0 &&
        (!('impulseX' in body) || (!body.impulseX && !body.impulseY)))
    )
      return a
    const t =
      Math.min(
        (net.extrapolationMs * simulationConfig.ticksPerSecond) / 1000,
        Math.max(0, this.clock.displayTick - a.tick),
      ) /
      (a.tick - prev.tick)
    const clamp = (v: number) => Math.max(body.radius, Math.min(arenaConfig.size - body.radius, v))
    return { x: clamp(a.x + (a.x - prev.x) * t), y: clamp(a.y + (a.y - prev.y) * t) }
  }
}
