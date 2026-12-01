import {
  arenaConfig,
  counterTools,
  networkConfig as net,
  simulationConfig,
  speciesRules,
  type CounterTool,
} from '@mutant-io/game-config'
import {
  Arena,
  abilityFailure,
  absorptionVerdict,
  launchPellet,
  counterToolFailure,
  groupCenter,
  hazardPieces,
  neutralEvolution,
  stepPellet,
  stepHazard,
  radiusForMass,
  ticksFor,
  toolOrigin,
  traceDisruptor,
  updateAim,
  moveCell,
  type ArenaEvent,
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
import { EjectionPrediction } from './ejection-prediction.js'
import { moveGroup, SplitPreview } from './owner-prediction.js'
import { SnapshotClock } from './snapshot-clock.js'
import {
  InteractionRegistry,
  type PendingInteraction,
  type InteractionKind,
} from './interactions.js'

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
/** Draw-only projectile IDs stay far below split-preview IDs, which are −(seq × maxCells + n). */
const projectileBase = -(2 ** 48)

/**
 * A read replica. The owner's movement, manual and hazard splits, food and pellet contacts,
 * ejections, abilities and counter-tools are predicted for presentation only. The host's
 * acknowledged frames confirm or reject each prediction; remote bodies interpolate.
 */
export class ArenaReplica {
  readonly world = { arena: new Arena(0, 0), player: owner(0) }
  private history: InputFrame[] = []
  private samples = new Map<number, Sample[]>()
  private offsets = new Map<number, Point>()
  private remoteOffsets = new Map<number, Point>()
  private readonly ejections = new EjectionPrediction(this.world.arena)
  readonly clock = new SnapshotClock()
  readonly interactions = new InteractionRegistry()
  correction = 0
  private lastAlpha = 1
  private renderSteering: Steering | undefined
  private forecast = new Map<number, Point>()
  private predicted: ArenaEvent[] = []
  private notices: ArenaEvent[] = []
  private projectileCount = 0
  /** Host events of the latest applied frame that were not already shown as predictions. */
  dispatchable: ArenaEvent[] = []
  /** Owned cell positions exactly as the host last reported them. */
  readonly authoritative = new Map<number, Point>()
  constructor(private readonly now: () => number = () => performance.now()) {}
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
  get localTick() {
    return this.latest + this.history.length - this.credited
  }
  private previewChildren() {
    return this.preview ? [...this.preview.player.cells].filter((c) => c.id < 0) : []
  }
  bodiesIn(left: number, top: number, right: number, bottom: number) {
    const bodies = this.world.arena.index.query(left, top, right, bottom)
    const displaced = this.ejections.displacedIn(left, top, right, bottom)
    if (!displaced.length) return bodies
    for (const body of displaced) if (!this.interactions.claimed(body.id)) bodies.push(body)
    return bodies.sort((a, b) => a.id - b.id)
  }
  hiddenPellet(id: number) {
    return this.ejections.hidden(id)
  }
  /** Draw-only bodies: predicted descendants and ejected projectiles. */
  previewCells(): Entity[] {
    return [...this.previewChildren(), ...this.ejections.previews()]
  }
  /** Predicted pose and provisional radius. Provisional mass never reaches the HUD or physics. */
  visualBody(e: Entity): Entity {
    const base = this.preview?.byId.get(e.id) ?? e
    if (base.kind !== 'cell' || base.owner !== this.world.player.id) return base
    const extra = this.interactions.massFor(base.id)
    if (!extra) return base
    const mass = Math.max(1, base.mass + extra)
    return { ...base, mass, radius: radiusForMass(mass) }
  }
  displayCells() {
    return this.preview?.player.cells ?? this.world.player.cells
  }
  /** Predicted feedback events produced since the last call, each exactly once. */
  takePredicted() {
    const out = this.predicted
    this.predicted = []
    return out
  }
  /** Confirmed host outcomes worth announcing although their prediction was already shown. */
  takeNotices() {
    const out = this.notices
    this.notices = []
    return out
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
  private move(input: InputFrame, tick: number, fresh = false) {
    const player = this.world.player
    if (fresh && input.ability && !input.evolve && !input.cycle) this.anticipateAbility(input, tick)
    if (
      input.split &&
      player.cells.size &&
      tick >= player.splitAt &&
      !this.preview &&
      [...player.cells].some((c) => c.mass >= arenaConfig.minSplitMass)
    )
      this.preview = new SplitPreview(player)
    const pose = this.preview?.player
    if (pose) {
      const center = groupCenter(pose)
      updateAim(pose, input.steering, center)
      if (input.split) this.preview!.divide(input.seq, tick)
      if (fresh && input.eject) this.anticipateEject(pose, input, tick)
      moveGroup(pose, input.steering, tick, center)
    } else if (fresh && input.eject) {
      updateAim(player, input.steering, groupCenter(player))
      this.anticipateEject(player, input, tick)
    }
    moveGroup(player, input.steering, tick)
    for (const c of player.cells) this.world.arena.index.update(c)
    if (!fresh) {
      for (const p of this.interactions.values())
        if (p.kind === 'fracture' && p.seq === input.seq) this.fracture(p, tick)
      return
    }
    if (input.tool) this.anticipateTool(input.tool, input, tick)
    this.anticipateContacts(input, tick)
  }
  predict(input: InputFrame) {
    if (this.latest < 0 || this.history.length >= net.maxPredictionHistory) return false
    this.history.push(input)
    this.newestSeq = input.seq
    this.move(input, this.localTick, true)
    return true
  }

  private track(entry: Omit<PendingInteraction, 'id' | 'createdAt'>) {
    const added = this.interactions.add(entry, this.now())
    if (!added) return undefined
    if (added.evicted) {
      this.restore(added.evicted)
      if (added.evicted.projectile) this.ejections.reconcile(this.latest)
    }
    return added.stored
  }
  private emit(
    kind: InteractionKind | 'ability-start',
    cell: Cell,
    from: Point & { id?: number },
    extra: Partial<ArenaEvent> = {},
  ) {
    this.predicted.push({
      kind: kind === 'ability' ? 'ability-start' : kind,
      owner: cell.owner,
      cellId: cell.id,
      x: cell.x,
      y: cell.y,
      radius: cell.radius,
      ...(from.id === undefined ? {} : { sourceId: from.id }),
      fromX: from.x,
      fromY: from.y,
      ...extra,
    })
  }
  /** Own cooldowns, charges and spawn-shield loss implied by unconfirmed actions. */
  private overlay(player: Player, p: PendingInteraction) {
    if (p.kind === 'eject') {
      player.ejectAt = Math.max(player.ejectAt, p.tick + ticksFor(arenaConfig.ejectCooldown))
      player.protectedUntil = 0
    } else if (p.kind === 'ability' && p.species) {
      const ability = speciesRules[p.species].ability
      player.abilityStartedAt = p.tick
      player.abilityUntil = p.tick + ticksFor(ability.duration)
      player.abilityReadyAt = p.tick + ticksFor(ability.cooldown)
      if (p.aim) player.abilityAim = { ...p.aim }
      player.charges = { ...player.charges, [p.species]: (player.charges[p.species] ?? 1) - 1 }
      player.protectedUntil = 0
    } else if (p.kind === 'tool' && p.tool) {
      player.toolReadyAt = {
        ...player.toolReadyAt,
        [p.tool]: p.tick + ticksFor(counterTools[p.tool].cooldown),
      }
      player.toolCharges = { ...player.toolCharges, [p.tool]: player.toolCharges[p.tool] - 1 }
      player.protectedUntil = 0
    }
  }
  private overlayAll(p: PendingInteraction) {
    this.overlay(this.world.player, p)
    if (this.preview) this.overlay(this.preview.player, p)
  }
  private anticipateAbility(input: InputFrame, tick: number) {
    const player = this.world.player
    if (abilityFailure(player, tick)) return
    const species = player.species!
    if ((input.split || input.eject) && speciesRules[species].ability.cancelsOnAggression) return
    updateAim(player, input.steering, groupCenter(player))
    const first = player.cells.values().next().value!
    const p = this.track({
      kind: 'ability',
      seq: input.seq,
      tick,
      cellId: first.id,
      mass: 0,
      deadline: input.seq,
      species,
      aim: { ...player.aim },
    })
    if (!p) return
    this.overlayAll(p)
    this.emit('ability', first, first, { species })
  }
  private anticipateEject(group: Player, input: InputFrame, tick: number) {
    const player = this.world.player
    if (tick < player.ejectAt) return
    let ejected: PendingInteraction | undefined
    for (const cell of group.cells) {
      const mass = cell.mass - this.interactions.spentBy(cell.id)
      if (mass < arenaConfig.ejectMass + arenaConfig.ejectMinRemaining) continue
      const projectile = launchPellet(
        projectileBase - ++this.projectileCount,
        player.id,
        tick,
        cell,
        radiusForMass(mass - arenaConfig.ejectMass),
        group.aim,
      )
      const p = this.track({
        kind: 'eject',
        seq: input.seq,
        tick,
        cellId: cell.id,
        mass: -arenaConfig.ejectMass,
        deadline: input.seq,
        projectile,
      })
      if (!p) continue
      ejected = p
      this.ejections.launch(projectile)
      this.emit('eject', cell, projectile)
    }
    if (ejected) this.overlayAll(ejected)
  }
  private anticipateTool(tool: CounterTool, input: InputFrame, tick: number) {
    const player = this.world.player
    if (counterToolFailure(player, tool, tick)) return
    const group = this.preview?.player ?? player
    const origin = toolOrigin(group.cells)
    if (!origin) return
    const p = this.track({
      kind: 'tool',
      seq: input.seq,
      tick,
      cellId: origin.id,
      mass: 0,
      deadline: input.seq,
      tool,
    })
    if (!p) return
    this.overlayAll(p)
    if (tool === 'disruptor') {
      // Path only: which rival is hit, and whether a defense breaks, comes from the host.
      const path = traceDisruptor(this.world.arena, group, origin, tick)
      this.emit('tool', origin, origin, {
        tool,
        x: path.x,
        y: path.y,
        ...(path.ricochets.length ? { ricochets: path.ricochets } : {}),
        radius: counterTools.disruptor.beamRadius,
      })
    } else
      this.emit('tool', origin, origin, { tool, radius: origin.radius + counterTools[tool].range })
  }
  private anticipateContacts(input: InputFrame, tick: number) {
    const player = this.world.player
    if (player.diedAt !== null) return
    const { arena } = this.world
    const view = { tick, players: arena.players }
    const grace = input.seq + ticksFor(net.interactionGraceSeconds)
    const own = new Map([...player.cells].map((c) => [c.id, c]))
    for (const id of [...(this.preview?.player ?? player).cells].map((c) => c.id)) {
      // A fracture earlier in this pass moves the group into a preview; follow the same cell.
      const group = this.preview?.player ?? player
      const cell = this.preview ? this.preview.byId.get(id) : own.get(id)
      if (!cell || !group.cells.has(cell)) continue
      const r = cell.radius + arenaConfig.hazardRadius
      for (const target of this.bodiesIn(cell.x - r, cell.y - r, cell.x + r, cell.y + r)) {
        if (this.interactions.claimed(target.id)) continue
        if (target.kind === 'food' || target.kind === 'pellet') {
          if (target.kind === 'pellet' && this.hiddenPellet(target.id)) continue
          const at = target.kind === 'pellet' ? this.position(target, 1) : target
          if (absorptionVerdict(view, cell, target, at).reason) continue
          const p = this.track({
            kind: 'feed',
            seq: input.seq,
            tick,
            cellId: cell.id,
            target: target.id,
            mass: target.mass,
            deadline: grace,
          })
          if (!p) continue
          arena.index.remove(target)
          this.emit('feed', cell, { id: target.id, x: at.x, y: at.y })
        } else if (target.kind === 'hazard') {
          const at = this.ejections.position(target)
          const hazard = at ? { ...target, ...at } : target
          const pieces = hazardPieces(group, cell, hazard, tick)
          if (!pieces) continue
          const p = this.track({
            kind: 'fracture',
            seq: input.seq,
            tick,
            cellId: cell.id,
            target: target.id,
            body: { ...hazard },
            mass: 0,
            deadline: grace,
          })
          if (!p) continue
          arena.index.remove(target)
          this.fracture(p, tick)
          this.emit(pieces > 1 ? 'fracture' : 'feed', cell, hazard)
        }
      }
    }
  }
  private fracture(p: PendingInteraction, tick: number) {
    if (!p.body) return
    this.preview ??= new SplitPreview(this.world.player)
    this.preview.fracture(p.cellId, p.body, p.seq, tick)
  }
  /** Undo the presentation of a prediction the host did not confirm. */
  private restore(p: PendingInteraction) {
    if (p.projectile) this.ejections.cancel(p.projectile.id)
    if (p.target === undefined) return
    const body = this.world.arena.entities.get(p.target)
    if (body) this.world.arena.index.update(body)
  }
  private reject(p: PendingInteraction) {
    if (this.interactions.settle(p, 'rejected', this.now())) this.restore(p)
  }
  /** Match a host receipt to an unconfirmed prediction. True when it was already presented. */
  private confirms(e: ArenaEvent, ack: number) {
    const now = this.now()
    const settle = (p: PendingInteraction | undefined) =>
      !!p && this.interactions.settle(p, 'confirmed', now)
    if (e.kind === 'feed' || e.kind === 'fracture') {
      const p = e.sourceId === undefined ? undefined : this.interactions.byTarget(e.sourceId)
      return (p?.kind === 'feed' || p?.kind === 'fracture') && settle(p)
    }
    if (e.kind === 'eject') {
      const p =
        this.interactions.oldest('eject', (q) => q.seq <= ack && q.cellId === e.cellId) ??
        this.interactions.oldest('eject', (q) => q.seq <= ack)
      if (!settle(p)) return false
      if (p?.projectile && e.sourceId !== undefined) {
        const body = this.world.arena.entities.get(e.sourceId)
        const birth =
          e.ejectedAt ??
          (body?.kind === 'pellet'
            ? body.expiresAt - ticksFor(arenaConfig.ejectLifetime)
            : this.latest)
        this.ejections.confirm(p.projectile.id, e.sourceId, birth)
      } else if (p?.projectile) this.ejections.cancel(p.projectile.id)
      return true
    }
    if (e.kind === 'ability-start')
      return settle(this.interactions.oldest('ability', (q) => q.seq <= ack))
    if (e.kind === 'tool') {
      const p = this.interactions.oldest('tool', (q) => q.seq <= ack && q.tool === e.tool)
      if (!settle(p)) return false
      if (e.disrupted) this.notices.push(e)
      return true
    }
    return false
  }
  private reconcile(frame: ArenaSnapshot) {
    const self = this.world.player.id
    this.dispatchable = []
    for (const e of frame.events) {
      if (e.owner === self && this.confirms(e, frame.ack)) continue
      // Another owner reached a claimed nutrient or hazard first.
      if (
        e.owner !== self &&
        (e.kind === 'feed' || e.kind === 'fracture') &&
        e.sourceId !== undefined
      ) {
        const p = this.interactions.byTarget(e.sourceId)
        if (p) this.reject(p)
      }
      this.dispatchable.push(e)
    }
    for (const p of [...this.interactions.values()]) if (frame.ack >= p.deadline) this.reject(p)
    if (this.world.player.diedAt !== null) {
      this.ejections.clear()
      for (const p of this.interactions.clear()) this.restore(p)
    }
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
    this.authoritative.delete(id)
    if (body.kind === 'cell') {
      const p = arena.players.get(body.owner)
      p?.cells.delete(body)
      if (p && !p.cells.size && p.id !== this.world.player.id) arena.players.delete(p.id)
    }
    if (body.kind === 'pellet') {
      arena.pellets.delete(body)
      arena.worldEvents.forget(id)
    }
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
    const provisional = this.previewChildren().filter(
      (c) => Math.floor(-c.id / arenaConfig.maxCells) <= frame.ack,
    )
    for (const cell of this.displayCells()) {
      previous.set(cell.id, this.position(cell, this.lastAlpha))
      physics.set(cell.id, { x: cell.x, y: cell.y })
    }
    this.preview = undefined
    this.credited = 0
    this.latestStamp = stamp
    this.clock.receive(frame.tick, stamp, arrival, this.latest < 0 || frame.baseline)

    if (frame.baseline) {
      for (const id of arena.entities.keys()) this.drop(id)
      arena.players.clear()
      this.history = []
      this.offsets.clear()
      this.ejections.clear()
      this.interactions.clear()
      this.predicted = []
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
      if (body.kind === 'pellet' && data.kind === 'pellet' && data.pullSpeed === undefined)
        delete body.pullSpeed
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
      if (body.kind === 'cell' && body.owner === self.id) {
        this.authoritative.set(body.id, { x: body.x, y: body.y })
        continue
      }
      if (body.kind === 'food' && body.movedAt === undefined) continue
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
    this.reconcile(frame)
    this.ejections.reconcile(frame.tick)
    // A stale frame may still carry a claimed body; keep it hidden until settlement.
    for (const p of this.interactions.values()) {
      const body = p.target === undefined ? undefined : arena.entities.get(p.target)
      if (body) arena.index.remove(body)
    }
    for (const p of this.interactions.values()) this.overlay(self, p)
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
    // The host may resolve a contact a few ticks later than predicted; keep its pieces in view.
    for (const p of this.interactions.values())
      if (p.kind === 'fracture' && p.seq <= frame.ack) this.fracture(p, this.localTick)
    if (
      frame.events.some((e) => (e.kind === 'split' || e.kind === 'fracture') && e.owner === self.id)
    ) {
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
    this.ejections.present(ms)
    const expired = this.now() - net.interactionTimeoutSeconds * 1000
    for (const p of [...this.interactions.values()])
      if (p.createdAt < expired) {
        this.reject(p)
        if (p.projectile) this.ejections.reconcile(this.latest)
      }
  }
  position(body: Entity, alpha: number): Point {
    if (body.kind === 'pellet' || body.kind === 'hazard') {
      const at = this.ejections.position(body)
      if (at) return at
    }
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
    return { x: base.x + (offset?.x ?? 0), y: base.y + (offset?.y ?? 0) }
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
    const ahead = Math.min(
      (net.extrapolationMs * simulationConfig.ticksPerSecond) / 1000,
      Math.max(0, this.clock.displayTick - a.tick),
    )
    if (body.kind === 'pellet' || body.kind === 'hazard') {
      if (
        !ahead ||
        (!body.vx && !body.vy && !(body.kind === 'pellet' && this.world.arena.worldEvents.pulling))
      )
        return a
      const pose = { ...body },
        turns: Point[] = []
      for (let step = 0; step < Math.ceil(ahead); step++) {
        if (pose.kind === 'hazard') stepHazard(pose)
        else stepPellet(pose, turns, this.world.arena.worldEvents)
      }
      const t = ahead - (Math.ceil(ahead) - 1)
      return {
        x: pose.previousX + (pose.x - pose.previousX) * t,
        y: pose.previousY + (pose.y - pose.previousY) * t,
      }
    }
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
    const t = ahead / (a.tick - prev.tick)
    const clamp = (v: number) => Math.max(body.radius, Math.min(arenaConfig.size - body.radius, v))
    return { x: clamp(a.x + (a.x - prev.x) * t), y: clamp(a.y + (a.y - prev.y) * t) }
  }
}
