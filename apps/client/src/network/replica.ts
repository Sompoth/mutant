import { survivalZone, survivalDrain } from '@mutant-io/simulation'
import type { SurvivalSchedule } from '@mutant-io/game-config'
import {
  arenaConfig,
  gameModes,
  type GameModeRules,
  counterTools,
  isCounterTool,
  isSpecies,
  worldEventRules,
  networkConfig as net,
  simulationConfig,
  speciesRules,
  type CounterTool,
  type Species,
} from '@mutant-io/game-config'
import {
  Arena,
  abilityFailure,
  beginAbility,
  purchaseFailure,
  isPhased,
  eventRunning,
  castFailure,
  absorptionVerdict,
  maxTravel,
  rewindTicks,
  launchPellet,
  counterToolFailure,
  groupCenter,
  hazardPieces,
  neutralEvolution,
  stepPellet,
  stepHazard,
  radiusForMass,
  setMass,
  ticksFor,
  counterCast,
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
  creditsHeldInput,
  type ArenaSnapshot,
  type InputFrame,
  type OwnerState,
} from '@mutant-io/shared'
import { CaptureSet, claimMargin } from './capture.js'

/** World units a cell may have moved between a wave and the owned pose the client knows. */
const repulseSlack = 40
import { EjectionPrediction } from './ejection-prediction.js'
import { moveGroup, PredictedGroup } from './owner-prediction.js'
import { SnapshotClock } from './snapshot-clock.js'
import {
  InteractionPredictionManager,
  type PendingInteraction,
  type InteractionKind,
  type UndoReason,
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
  readonly world: { arena: Arena; player: Player }
  private history: InputFrame[] = []
  private samples = new Map<number, Sample[]>()
  private offsets = new Map<number, Point>()
  private remoteOffsets = new Map<number, Point>()
  private readonly ejections: EjectionPrediction
  readonly clock = new SnapshotClock()
  readonly interactions = new InteractionPredictionManager()
  /** Cells drawn being pulled into their attacker instead of disappearing or popping back. */
  readonly captures = new CaptureSet()
  /** Presentation time accumulated by `present`, in ms. Drives capture animations. */
  private visualMs = 0
  get catchDurations() {
    return this.captures.durations
  }
  get catchVisible() {
    return this.captures.visibleDurations
  }
  correction: number | null = null
  /** Last actual draw sample. The independent playout timer can progress while the screen is paused. */
  presentedTick: number | undefined
  /** Newest host tick at which the owner was still spawn-protected. A cast ends it early. */
  private protectedThrough = -1
  /** View tick stamped on the newest command. */
  private commandView: number | undefined
  /**
   * Newest view the host has surely accepted. It drops a view older than one it accepted or
   * newer than the frames it sent, and then judges no rewind for that command.
   */
  private viewFloor = -1
  /**
   * The view tick for the next command. A control batch can carry one view for consecutive
   * commands, each one tick newer, and the host rewinds rivals only when it has one. So each
   * command advances the previous view by a tick while that stays within two ticks of the pose
   * on screen. Only a stall or a jump in playout starts a new sequence.
   */
  viewForCommand() {
    const shown = this.presentedTick
    if (shown === undefined) return (this.commandView = undefined)
    const next = this.commandView === undefined ? shown : this.commandView + 1
    const view = Math.abs(next - shown) <= 2 ? next : shown
    if (view <= this.latest && view > this.viewFloor) this.viewFloor = view
    return (this.commandView = view)
  }
  private lastAlpha = 1
  private renderSteering: Steering | undefined
  private forecast = new Map<number, Point>()
  private gateContact = 0
  private gateReadyAt = 0
  private predicted: ArenaEvent[] = []
  private notices: ArenaEvent[] = []
  private projectileCount = 0
  /** Host events of the latest applied frame that were not already shown as predictions. */
  dispatchable: ArenaEvent[] = []
  /** Owned cell positions exactly as the host last reported them. */
  readonly authoritative = new Map<number, Cell>()
  private authoritativeOwner?: OwnerState
  duelOwner(id: number) {
    return id === this.world.player.id ? this.authoritativeOwner : this.world.arena.players.get(id)
  }
  constructor(
    private readonly now: () => number = () => performance.now(),
    mode: GameModeRules = gameModes.endless,
  ) {
    this.world = { arena: new Arena(0, 0, mode.events, mode), player: owner(0) }
    this.ejections = new EjectionPrediction(this.world.arena)
  }
  private project() {
    this.forecast.clear()
    if (!this.renderSteering) return
    const player = this.preview?.player ?? this.world.player,
      center = groupCenter(player)
    for (const c of player.cells) {
      const next = { ...c }
      moveCell(
        next,
        this.renderSteering,
        center,
        player,
        this.localTick + 1,
        undefined,
        this.world.arena.size,
      )
      this.forecast.set(c.id, next)
    }
  }
  private acknowledgedSteering: InputFrame['steering'] = { mode: 'idle' }
  private lastAck = 0
  private latestStamp = -Infinity
  private credited = 0
  survivalSchedule: SurvivalSchedule | undefined
  private readonly stormLoss = new Map<number, number>()
  private preview: PredictedGroup | undefined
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
  addDrawBodies(
    into: Map<number, Entity>,
    left: number,
    top: number,
    right: number,
    bottom: number,
  ) {
    for (const b of this.ejections.displacedIn(left, top, right, bottom))
      if (!this.interactions.claimed(b.id)) into.set(b.id, b)
    for (const b of this.displayCells()) into.set(b.id, b)
    for (const b of this.ejections.previews()) into.set(b.id, b)
    if (!this.captures.size) return
    // A claimed rival is out of the index, and a confirmed one is out of the arena. Both are
    // still drawn while they are pulled in.
    const arena = this.world.arena
    for (const id of this.captures.targets()) {
      const body = arena.entities.get(id)
      if (body) into.set(id, body)
    }
    for (const ghost of this.captures.ghosts((id) => arena.entities.has(id)))
      into.set(ghost.id, ghost)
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
    if (e.kind === 'cell' && this.captures.size) {
      const caught = this.captures.pose(e.id, this.visualMs)
      if (caught)
        return { ...e, radius: caught.radius, mass: Math.max(1, e.mass * caught.scale ** 2) }
    }
    const base = this.preview?.byId.get(e.id) ?? e
    if (base.kind !== 'cell' || base.owner !== this.world.player.id) return base
    const extra =
      (this.preview?.growth.get(base.id) ?? 0) -
      (this.stormLoss.get(base.id) ?? 0) +
      (this.captures.size ? this.captures.growth(base.id, this.visualMs) : 0)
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
    this.presentedTick = undefined
    this.commandView = undefined
    this.viewFloor = -1
    this.repelledAt = -1
    this.lastAck = 0
    this.latestStamp = -Infinity
  }

  private latest = -1
  private newestSeq = 0
  get nextSeq() {
    return Math.max(this.newestSeq, this.lastAck) + 1
  }
  get acknowledged() {
    return this.lastAck
  }
  get pending() {
    return this.history.length
  }
  private move(input: InputFrame, tick: number, fresh = false) {
    const player = this.world.player
    const cast = !!input.ability && this.world.arena.mode.abilities
    if (fresh && this.world.arena.mode.evolution && input.evolve) {
      const species = input.evolve,
        cell = player.cells.values().next().value
      if (
        cell &&
        species !== player.species &&
        player.abilityUntil <= tick &&
        !(cast
          ? castFailure(player, tick, species, groupCenter(player).mass)
          : purchaseFailure(player, species, groupCenter(player).mass)) &&
        this.track({
          kind: 'evolve',
          seq: input.seq,
          tick,
          cellId: cell.id,
          mass: 0,
          deadline: input.seq,
          species,
        })
      )
        this.emit('evolve', cell, cell, { species, inputSeq: input.seq, provisional: true })
    }
    if (fresh && cast) this.anticipateAbility(input, tick, input.evolve)
    const split =
      input.split && (fresh || this.interactions.oldest('split', (p) => p.seq === input.seq))
    const eject =
      input.eject && (fresh || this.interactions.oldest('eject', (p) => p.seq === input.seq))
    if ((split || eject) && player.cells.size)
      this.preview ??= new PredictedGroup(player, this.world.arena.size)
    if (this.preview) {
      const group = this.preview
      const pose = group.player
      const center = groupCenter(pose)
      updateAim(pose, input.steering, center)
      if (split)
        group.divide(
          input.seq,
          tick,
          (parent) =>
            fresh
              ? this.interactions.canPredict('split')
              : !!this.interactions.oldest(
                  'split',
                  (p) => p.seq === input.seq && p.cellId === parent.id,
                ),
          fresh
            ? (parent, child) => {
                this.track({
                  kind: 'split',
                  seq: input.seq,
                  tick,
                  cellId: parent.id,
                  childId: child.id,
                  mass: 0,
                  deadline: input.seq,
                })
                this.emit('split', parent, parent, { inputSeq: input.seq })
              }
            : undefined,
        )
      if (eject) {
        if (fresh) this.anticipateEject(pose, input, tick)
        else
          for (const p of this.interactions.values()) {
            if (p.kind !== 'eject' || p.seq !== input.seq) continue
            const cell = group.byId.get(p.cellId)
            if (cell) setMass(cell, Math.max(1, cell.mass + p.mass), this.world.arena.size)
          }
      }
      moveGroup(pose, input.steering, tick, center, this.world.arena.size)
    }
    moveGroup(player, input.steering, tick, undefined, this.world.arena.size)
    if (this.survivalSchedule) {
      const zone = survivalZone(this.world.arena.size, tick, this.survivalSchedule)
      for (const c of this.preview?.player.cells ?? player.cells) {
        const loss = this.stormLoss.get(c.id) ?? 0
        const change = survivalDrain({ x: c.x, y: c.y, mass: Math.max(1, c.mass - loss) }, zone)
        if (change) this.stormLoss.set(c.id, loss + change)
      }
    }
    for (const c of player.cells) this.world.arena.index.update(c)
    if (!fresh) {
      for (const p of this.interactions.values())
        if (p.seq === input.seq) this.applyContact(p, tick)
      return
    }
    if (this.world.arena.mode.abilities && input.tool) this.anticipateTool(input.tool, input, tick)
    this.anticipateContacts(input, tick)
    this.anticipateGate(input, tick)
  }
  predict(input: InputFrame) {
    if (this.latest < 0 || this.history.length >= net.maxPredictionHistory) return false
    this.history.push(input)
    this.newestSeq = input.seq
    this.move(input, this.localTick, true)
    return true
  }

  private track(entry: Omit<PendingInteraction, 'id' | 'createdAt'>) {
    return this.interactions.add(entry, this.now())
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
      beginAbility(player, p.species, p.tick, false)
      if (p.aim) player.abilityAim = { ...p.aim }
      // A key cast on an empty pack buys a fresh pack first.
      const stock = player.charges[p.species] || speciesRules[p.species].ability.charges
      player.charges = { ...player.charges, [p.species]: stock - 1 }
      player.species = p.species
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
  private anticipateAbility(input: InputFrame, tick: number, key?: Species) {
    const player = this.world.player
    const species = key ?? player.species
    if (!species) return
    if (
      key ? castFailure(player, tick, key, groupCenter(player).mass) : abilityFailure(player, tick)
    )
      return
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
    this.emit('ability', first, first, { species, inputSeq: input.seq })
  }
  private anticipateEject(group: Player, input: InputFrame, tick: number) {
    const player = this.world.player
    if (tick < player.ejectAt) return
    let ejected: PendingInteraction | undefined
    for (const cell of group.cells) {
      const mass = cell.mass
      if (mass < arenaConfig.ejectMass + arenaConfig.ejectMinRemaining) continue
      const projectile = launchPellet(
        projectileBase - ++this.projectileCount,
        player.id,
        tick,
        cell,
        radiusForMass(mass - arenaConfig.ejectMass),
        group.aim,
        input,
        this.world.arena.size,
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
      setMass(cell, mass + p.mass, this.world.arena.size)
      this.ejections.launch(projectile)
      this.emit('eject', cell, projectile, { inputSeq: input.seq })
    }
    if (ejected) this.overlayAll(ejected)
  }
  /** Present a reserved counter edge without simulating another movement tick. */
  previewQueuedTool(input: InputFrame, stepsAhead: number) {
    if (this.world.arena.mode.abilities && input.tool)
      this.anticipateTool(input.tool, input, this.localTick + stepsAhead)
  }
  private anticipateTool(tool: CounterTool, input: InputFrame, tick: number) {
    const player = this.world.player
    if (counterToolFailure(player, tool, tick) || this.interactions.toolShown(input.seq)) return
    const group = this.preview?.player ?? player
    const cast = counterCast(
      this.world.arena,
      group,
      tool,
      tick,
      input.toolTarget ?? (input.steering.mode === 'target' ? input.steering : undefined),
    )
    if (!cast) return
    const p = this.track({
      kind: 'tool',
      seq: input.seq,
      tick,
      cellId: cast.event.cellId,
      mass: 0,
      deadline: input.seq,
      tool,
    })
    if (!p) return
    this.overlayAll(p)
    this.predicted.push({ ...cast.event, inputSeq: input.seq })
  }
  /** Inspect visible bodies around a single cell. Remote interpolation can put a body behind its latest index position. */
  private *contacts(cell: Cell, group: Player, tick: number, viewed = this.presentedTick) {
    const drift = (arenaConfig.ejectImpulse * (this.clock.delayMs + net.extrapolationMs)) / 1000
    const r = cell.radius + arenaConfig.hazardRadius + drift
    const view = {
      tick,
      players: this.world.arena.players,
      maxCellMass: this.world.arena.maxCellMass,
    }
    for (const target of this.bodiesIn(cell.x - r, cell.y - r, cell.x + r, cell.y + r)) {
      if (this.interactions.claimed(target.id)) continue
      if (target.kind === 'pellet' && this.hiddenPellet(target.id)) continue
      const actor = this.preview?.byId.get(cell.id) ?? cell
      if (target.kind === 'cell') {
        const body = this.rivalContact(actor, target, tick, viewed)
        if (body) yield { target, body, pieces: 0, actor }
        continue
      }
      const at =
        target.kind === 'food' && target.movedAt === undefined ? target : this.position(target, 1)
      if (target.kind === 'hazard') {
        const hazard = { ...target, ...at }
        const pieces = hazardPieces(
          this.preview?.player ?? group,
          actor,
          hazard,
          tick,
          this.world.arena.maxCellMass,
        )
        if (pieces) yield { target, body: hazard, pieces }
      } else if (!absorptionVerdict(view, actor, target, at).reason)
        yield { target, body: { ...target, x: at.x, y: at.y }, pieces: 0 }
    }
  }
  /**
   * A rival cell this owner absorbs on screen: the owner's predicted cell against the rival's
   * drawn pose. The host compares the same pair through attacker-view lag compensation, so a
   * covered rival is absorbed at once. Like the host, only a jump beyond ordinary travel since
   * the viewed tick (a teleport) is refused.
   */
  private rivalContact(
    actor: Cell,
    rival: Cell,
    tick: number,
    view: number | undefined,
  ): Cell | undefined {
    const self = this.world.player.id
    if (rival.owner === self || this.world.arena.teammates(self, rival.owner)) return
    // Beyond the host's rewind window the claim would be judged against a newer pose.
    if (view === undefined || tick - view >= rewindTicks(net.lagCompensationMs)) return
    // The host would drop a view it has not sent yet, or one older than a view it accepted.
    if (view > this.latest || view < this.viewFloor) return
    // The host also requires the attacker to have been unprotected at the viewed tick.
    if (this.world.player.protectedUntil > view || view <= this.protectedThrough) return
    // Split pieces glide on their launch impulse, push their siblings and merge, so the predicted
    // layout of a multi-cell owner drifts from the host's. Their catches wait for the host and
    // finish as a short pull instead, which never needs undoing.
    if (this.interactions.oldest('split')) return
    if ((this.preview?.player ?? this.world.player).cells.size > 1) return
    // The host rewinds to the whole viewed tick, within half a tick of the drawn pose.
    const at = this.sampledPose(rival.id, view)
    if (!at) return
    // Remote guards and forms are only known up to the latest host frame.
    const world = {
      tick: this.latest,
      players: this.world.arena.players,
      maxCellMass: this.world.arena.maxCellMass,
    }
    const verdict = absorptionVerdict(world, actor, rival, at)
    if (
      verdict.reason ||
      verdict.distance >
        verdict.reach - claimMargin.depth - claimMargin.depthPerRadius * rival.radius ||
      verdict.ratio < verdict.requiredRatio * claimMargin.ratio
    )
      return
    const ahead = Math.max(0, tick - this.latest) / simulationConfig.ticksPerSecond
    const hostX = rival.x + (rival.vx + rival.impulseX) * ahead,
      hostY = rival.y + (rival.vy + rival.impulseY) * ahead
    if (
      Math.hypot(actor.x - hostX, actor.y - hostY) >
      actor.radius + rival.radius + maxTravel(tick - view)
    )
      return
    return { ...rival, x: at.x, y: at.y }
  }
  /** Idle owners still consume moving nutrients and hazards, and must advance pending claim deadlines. */
  private gateCell(tick: number) {
    const event = this.world.arena.worldEvents.state,
      player = this.preview?.player ?? this.world.player
    if (
      event.kind !== 'portals' ||
      !eventRunning(event) ||
      !event.center ||
      !event.exit ||
      player.protectedUntil > tick ||
      isPhased(player, tick)
    )
      return
    for (const c of player.cells)
      if (
        Math.hypot(c.x - event.center.x, c.y - event.center.y) <= worldEventRules.portals.radius ||
        Math.hypot(c.x - event.exit.x, c.y - event.exit.y) <= worldEventRules.portals.radius
      )
        return c
  }
  private anticipateGate(input: InputFrame, tick: number) {
    const cell = this.gateCell(tick),
      objective = this.world.arena.worldEvents.state.id
    if (!cell) {
      this.gateContact = 0
      return
    }
    if (tick < this.gateReadyAt) this.gateContact = objective
    if (this.gateContact === objective) return
    if (
      this.track({
        kind: 'transit',
        seq: input.seq,
        tick,
        cellId: cell.id,
        mass: 0,
        deadline: input.seq + ticksFor(net.interactionGraceSeconds),
        objective,
      })
    ) {
      this.gateContact = objective
      this.emit('transit', cell, cell, { objective, provisional: true })
    }
  }
  needsInteractionStep() {
    if (this.interactions.size) return true
    if (
      this.world.arena.worldEvents.state.kind === 'portals' &&
      this.gateContact !== this.world.arena.worldEvents.state.id &&
      this.gateCell(this.localTick + 1)
    )
      return true
    const group = this.preview?.player ?? this.world.player
    for (const cell of group.cells)
      if (!this.contacts(cell, group, this.localTick + 1).next().done) return true
    return false
  }
  private anticipateContacts(input: InputFrame, tick: number) {
    const player = this.world.player
    if (player.diedAt !== null) return
    const own = new Map([...player.cells].map((c) => [c.id, c]))
    for (const id of [...(this.preview?.player ?? player).cells].map((c) => c.id)) {
      const group = this.preview?.player ?? player
      const cell = this.preview ? this.preview.byId.get(id) : own.get(id)
      if (!cell || !group.cells.has(cell)) continue
      for (const { target, body, pieces, actor } of this.contacts(cell, group, tick, input.view)) {
        const rival = body.kind === 'cell'
        const p = this.track({
          ...(rival && actor && input.view !== undefined
            ? {
                claim: {
                  view: input.view,
                  pending: input.seq - this.lastAck,
                  latest: this.latest,
                  ack: this.lastAck,
                  credited: this.credited,
                  host: (({ x, y, vx, vy, impulseX, impulseY }) => ({
                    x,
                    y,
                    vx,
                    vy,
                    impulseX,
                    impulseY,
                  }))(this.authoritative.get(cell.id) ?? cell),
                  velocity: { vx: actor.vx, vy: actor.vy },
                  actor: { x: actor.x, y: actor.y, radius: actor.radius, mass: actor.mass },
                  rival: { x: body.x, y: body.y, radius: body.radius, mass: body.mass },
                },
              }
            : {}),
          kind: rival ? 'consume' : pieces ? 'fracture' : 'feed',
          seq: input.seq,
          tick,
          cellId: cell.id,
          target: body.id,
          ...(pieces ? { body, pieces } : {}),
          ...(this.world.arena.mode.abilities && body.kind === 'food' && body.pickup
            ? { pickup: body.pickup, aim: { ...group.aim } }
            : {}),
          mass: pieces ? 0 : body.mass,
          deadline:
            input.seq + ticksFor(rival ? net.consumeGraceSeconds : net.interactionGraceSeconds),
        })
        if (!p) return
        if (rival && target.kind === 'cell') {
          const drawn = this.drawnPosition(target, this.lastAlpha),
            from = this.drawnPosition(cell, this.lastAlpha)
          this.captures.begin(
            { ...target, x: drawn.x, y: drawn.y },
            { ...from, id: cell.id, radius: this.visualBody(cell).radius },
            body.mass,
            this.visualMs,
          )
        }
        this.world.arena.index.remove(target)
        this.applyContact(p, tick)
        if (p.pickup && isSpecies(p.pickup))
          this.emit('ability-start', cell, body, { pickup: p.pickup, species: p.pickup })
        else
          this.emit(
            rival ? 'consume' : pieces > 1 ? 'fracture' : 'feed',
            cell,
            body,
            p.pickup ? { pickup: p.pickup } : {},
          )
      }
    }
  }
  private applyContact(p: PendingInteraction, tick: number) {
    if (p.kind !== 'feed' && p.kind !== 'fracture' && p.kind !== 'consume') return
    this.preview ??= new PredictedGroup(this.world.player, this.world.arena.size)
    if (p.body && p.pieces) this.preview.fracture(p.cellId, p.body, p.seq, tick, p.pieces)
    else this.preview.growth.set(p.cellId, (this.preview.growth.get(p.cellId) ?? 0) + p.mass)
    if (p.pickup)
      for (const player of [this.world.player, this.preview.player]) {
        if (isCounterTool(p.pickup))
          player.toolCharges = {
            ...player.toolCharges,
            [p.pickup]: player.toolCharges[p.pickup] + 1,
          }
        else {
          beginAbility(player, p.pickup, p.tick, true)
          if (p.aim) player.abilityAim = { ...p.aim }
        }
      }
  }
  /** Undo the presentation of a prediction the host did not confirm. */
  private restore(p: PendingInteraction) {
    if (p.projectile) this.ejections.cancel(p.projectile.id)
    if (p.target === undefined) return
    const body = this.world.arena.entities.get(p.target)
    if (body) this.world.arena.index.update(body)
  }
  /** Best client-side explanation for a rival absorption the host did not confirm in time. */
  /** Newest host tick at which a rival's Repulse Wave reached an owned cell. */
  private repelledAt = -1
  private noteRepulse(frame: ArenaSnapshot) {
    const self = this.world.player.id
    for (const e of frame.events) {
      if (e.kind !== 'tool' || e.tool !== 'wave' || e.owner === self) continue
      const hit = (e.pulses ?? [e]).some((origin) =>
        [...this.authoritative.values()].some(
          (c) =>
            Math.hypot(c.x - origin.x, c.y - origin.y) <=
            (origin.radius ?? 0) + c.radius + repulseSlack,
        ),
      )
      if (hit) this.repelledAt = Math.max(this.repelledAt, frame.tick)
    }
  }
  private undoReason(p: PendingInteraction): UndoReason {
    // A rival's wave after the claimed view pushed the attacker off: a fair escape.
    if (p.claim && this.repelledAt >= p.claim.view) return 'repelled'
    const arena = this.world.arena,
      rival = p.target === undefined ? undefined : arena.entities.get(p.target)
    if (rival?.kind !== 'cell') return 'gone'
    const own = this.authoritative.get(p.cellId) ?? [...this.authoritative.values()][0]
    if (!own) return 'reach'
    const { reason } = absorptionVerdict(
      { tick: this.latest, players: arena.players, maxCellMass: arena.maxCellMass },
      own,
      rival,
    )
    if (!reason || reason === 'distance') return 'reach'
    if (reason === 'mass-ratio' || reason === 'world-fit') return 'size'
    return 'guarded'
  }
  private reconcile(frame: ArenaSnapshot) {
    const result = this.interactions.reconcile(frame, this.now(), (p) => this.undoReason(p))
    this.dispatchable = result.dispatchable
    const now = this.visualMs
    for (const p of result.rejected) {
      this.restore(p)
      if (p.kind === 'consume' && p.target !== undefined) this.captures.release(p.target, now)
    }
    for (const { prediction, event } of result.confirmed) {
      if (prediction.kind === 'consume' && prediction.target !== undefined)
        this.captures.confirm(prediction.target, now)
      if (event.disrupted || event.kind === 'transit' || event.kind === 'evolve')
        this.notices.push(event)
      const shot = prediction.projectile
      if (!shot) continue
      if (event.sourceId === undefined) this.ejections.cancel(shot.id)
      else {
        const body = this.world.arena.entities.get(event.sourceId)
        const birth =
          event.ejectedAt ??
          (body?.kind === 'pellet'
            ? body.expiresAt - ticksFor(arenaConfig.ejectLifetime)
            : this.latest)
        this.ejections.confirm(shot.id, event.sourceId, birth)
      }
    }
    if (frame.self.diedAt !== null) this.ejections.clear()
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
    if (body.kind === 'food' && body.eventId === undefined && !body.pickup) arena.foodCount--
  }
  private latePosition(body: Entity | undefined) {
    if (!body) return
    const last = this.samples.get(body.id)?.at(-1)
    if (last && this.clock.displayTick > last.tick) {
      if (body.kind !== 'cell') return this.position(body, 1)
      const base = this.remotePosition(body),
        offset = this.remoteOffsets.get(body.id)
      return { x: base.x + (offset?.x ?? 0), y: base.y + (offset?.y ?? 0) }
    }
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
  apply(frame: ArenaSnapshot, arrival = performance.now(), reserved: readonly InputFrame[] = []) {
    const stamp = frame.sentAt ?? (frame.tick * 1000) / simulationConfig.ticksPerSecond
    if (
      frame.tick < this.latest ||
      frame.ack < this.lastAck ||
      (frame.tick === this.latest &&
        (frame.sentAt !== undefined || frame.baseline) &&
        (stamp < this.latestStamp || (stamp === this.latestStamp && frame.ack === this.lastAck)))
    )
      return false
    const { arena } = this.world
    const previous = new Map<number, Point>()
    const physics = new Map<number, Point>()
    const provisional = this.previewChildren().filter(
      (c) => Math.floor(-c.id / arenaConfig.maxCells) <= frame.ack,
    )
    for (const cell of this.displayCells()) {
      previous.set(cell.id, this.drawnPosition(cell, this.lastAlpha))
      physics.set(cell.id, { x: cell.x, y: cell.y })
    }
    this.preview = undefined
    this.credited = 0
    this.latestStamp = stamp
    this.clock.receive(frame.tick, stamp, arrival, this.latest < 0 || frame.baseline)

    if (frame.baseline) {
      this.presentedTick = undefined
      this.commandView = undefined
      this.viewFloor = frame.tick
      for (const id of arena.entities.keys()) this.drop(id)
      arena.players.clear()
      this.history = []
      this.offsets.clear()
      this.ejections.clear()
      this.interactions.clear()
      this.captures.clear()
      this.gateContact = 0
      this.predicted = []
      this.notices = []
      previous.clear()
      this.newestSeq = frame.ack
      this.acknowledgedSteering = { mode: 'idle' }
    }
    const newOwned: Cell[] = []
    arena.worldEvents.state = frame.worldEvent
    this.gateReadyAt = frame.participation?.gateReadyAt ?? 0
    const previousTick = this.latest
    this.latest = arena.tick = frame.tick
    if (this.world.player.id !== frame.self.id) this.world.player = owner(frame.self.id)
    const self = this.world.player
    this.authoritativeOwner = frame.self
    if (frame.baseline) this.protectedThrough = -1
    if (frame.self.protectedUntil > frame.tick)
      this.protectedThrough = Math.min(frame.self.protectedUntil - 1, frame.tick + 1)
    Object.assign(self, this.authoritativeOwner)
    arena.players.set(self.id, self)
    this.catchReported(frame)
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
        else if (body.eventId === undefined && !body.pickup) arena.foodCount++
      }
      arena.index.update(body)
      if (body.kind === 'cell' && body.owner === self.id) {
        this.authoritative.set(body.id, { ...body })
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
    // Remote shields are a visible boolean in this snapshot. Their exact expiry stays on the host.
    for (const p of arena.players.values())
      if (p !== self) {
        p.protectedUntil = 0
        p.fieldSpecies = null
        p.species = null
        p.abilityUntil = 0
      }
    for (const id of frame.guards) {
      const p = arena.players.get(id)
      if (p && p !== self) p.protectedUntil = frame.tick + 1
    }
    for (const state of frame.forms) {
      const p = arena.players.get(state.id)
      if (p && p !== self) Object.assign(p, state)
    }
    const bound = this.interactions.bindSplits(frame)
    const fallback = frame.events.some(
      (e) =>
        e.owner === self.id &&
        (e.kind === 'fracture' || (e.kind === 'split' && e.inputSeq === undefined)),
    )
    for (const [host, temporary] of bound) this.captures.rebind(temporary, host)
    for (const child of newOwned) {
      const temporary = bound.get(child.id)
      if (temporary !== undefined) {
        const at = previous.get(temporary)
        if (at) previous.set(child.id, at)
      }
    }
    if (fallback) {
      const exact = new Set(bound.values())
      const available = provisional.filter((c) => !exact.has(c.id))
      for (const child of newOwned) {
        if (!available.length) break
        if (bound.has(child.id)) continue
        available.sort(
          (a, b) =>
            Math.hypot(a.birthX - child.birthX, a.birthY - child.birthY) -
            Math.hypot(b.birthX - child.birthX, b.birthY - child.birthY),
        )
        const temporary = available.shift()!.id
        this.interactions.adoptCell(temporary, child.id)
        this.captures.rebind(temporary, child.id)
        const at = previous.get(temporary)
        if (at) previous.set(child.id, at)
      }
    }
    this.noteRepulse(frame)
    this.reconcile(frame)
    this.ejections.reconcile(frame.tick)
    // A stale frame may still carry a claimed body; keep it hidden until settlement.
    for (const p of this.interactions.values()) {
      const body = p.target === undefined ? undefined : arena.entities.get(p.target)
      if (body) arena.index.remove(body)
    }
    for (const cmd of this.history)
      if (cmd.seq <= frame.ack) this.acknowledgedSteering = cmd.steering
    // A low-latency host may acknowledge an immediately sent edge before its local fixed step.
    // Its steering still establishes the reference for the host's held-input credit.
    if (!frame.baseline)
      for (const cmd of reserved) if (cmd.seq <= frame.ack) this.acknowledgedSteering = cmd.steering
    this.lastAck = frame.ack
    this.history = this.history.filter((cmd) => cmd.seq > frame.ack)
    let heldSteering = this.acknowledgedSteering
    while (this.credited < Math.min(frame.heldTicks ?? 0, this.history.length)) {
      const cmd = this.history[this.credited]!
      if (
        cmd.seq !== frame.ack + this.credited + 1 ||
        !creditsHeldInput(heldSteering, cmd, this.history[this.credited + 1])
      )
        break
      heldSteering = cmd.steering
      this.credited++
    }
    this.replayOwner()
    if (
      frame.worldEvent.kind === 'portals' &&
      ((frame.baseline && this.gateReadyAt > 0) ||
        frame.events.some((event) => event.kind === 'transit' && event.owner === self.id)) &&
      this.gateCell(frame.tick)
    )
      this.gateContact = frame.worldEvent.id
    this.offsets.clear()
    this.project()
    this.correction = null
    for (const cell of this.displayCells()) {
      const before = previous.get(cell.id)
      if (!before) continue
      const pose = this.drawnPosition(cell, this.lastAlpha)
      const dx = before.x - pose.x,
        dy = before.y - pose.y,
        d = Math.hypot(dx, dy)
      const raw = physics.get(cell.id)
      if (raw && !frame.baseline)
        this.correction = Math.max(this.correction ?? 0, Math.hypot(raw.x - cell.x, raw.y - cell.y))
      if (d > 0.01 && d < Math.max(net.snapDistance, cell.radius * 2))
        this.offsets.set(cell.id, { x: dx, y: dy })
    }
    return true
  }
  /** Replay the pending input timeline from detached host cells and inventory. Also used on timeout without a new frame. */
  private replayOwner() {
    if (!this.authoritativeOwner) return
    const self = this.world.player
    Object.assign(self, this.authoritativeOwner)
    for (const cell of self.cells) {
      const sample = this.authoritative.get(cell.id)
      if (sample) {
        Object.assign(cell, sample)
        this.world.arena.index.update(cell)
      }
    }
    this.preview = undefined
    this.stormLoss.clear()
    const first = this.history[this.credited]?.seq ?? Infinity
    for (const p of this.interactions.values())
      if (p.seq < first) {
        this.overlayAll(p)
        this.applyContact(p, this.latest)
      }
    for (let i = this.credited; i < this.history.length; i++) {
      const input = this.history[i]!
      for (const p of this.interactions.values()) if (p.seq === input.seq) this.overlayAll(p)
      this.move(input, this.latest + 1 + i - this.credited)
    }
    // Actions sent ahead of movement still reserve their displayed charge across a snapshot.
    if (first !== Infinity) {
      const last = this.history.at(-1)!.seq
      for (const p of this.interactions.values()) if (p.seq > last) this.overlayAll(p)
    }
  }
  present(ms: number, steering?: Steering, alpha = 0) {
    this.visualMs += Math.max(0, ms)
    this.presentedTick = Math.max(0, Math.round(this.clock.displayTick))
    this.renderSteering = steering
    this.project()
    const decay = Math.exp(-ms / net.correctionMs)
    for (const offsets of [this.offsets, this.remoteOffsets])
      for (const [id, offset] of offsets) {
        offset.x *= decay
        offset.y *= decay
        if (Math.abs(offset.x) + Math.abs(offset.y) < 0.05) offsets.delete(id)
      }
    this.ejections.present(ms, alpha)
    if (this.captures.size) {
      const arena = this.world.arena
      this.captures.step(
        this.visualMs,
        (id) => {
          const body = arena.entities.get(id)
          return body && this.drawnPosition(body, this.lastAlpha)
        },
        (id) => {
          const body = this.preview?.byId.get(id) ?? arena.entities.get(id)
          if (body?.kind !== 'cell') return
          return { ...this.drawnPosition(body, this.lastAlpha), radius: body.radius }
        },
      )
    }
  }
  /**
   * Absorptions the host reports that were not predicted here (other owners' eats, the owner's
   * own unpredicted ones and the owner's own losses) finish as a short pull, not a pop.
   */
  private catchReported(frame: ArenaSnapshot) {
    if (frame.baseline || !frame.removed.length) return
    const arena = this.world.arena
    let removed: Set<number> | undefined
    for (const e of frame.events) {
      if (e.kind !== 'consume' || e.sourceId === undefined) continue
      removed ??= new Set(frame.removed)
      if (!removed.has(e.sourceId)) continue
      const body = arena.entities.get(e.sourceId)
      if (body?.kind !== 'cell') continue
      if (this.captures.has(body.id)) {
        // A predicted catch is confirmed through its interaction; only an orphan finishes here.
        if (!this.interactions.claimed(body.id)) this.captures.confirm(body.id, this.visualMs)
        continue
      }
      const at = this.drawnPosition(body, this.lastAlpha),
        attacker = arena.entities.get(e.cellId)
      const from =
        attacker?.kind === 'cell'
          ? {
              ...this.drawnPosition(attacker, this.lastAlpha),
              id: attacker.id,
              radius: attacker.radius,
            }
          : { x: e.x, y: e.y, id: e.cellId, radius: e.radius }
      this.captures.begin(
        { ...body, x: at.x, y: at.y },
        from,
        e.owner === frame.self.id ? body.mass : 0,
        this.visualMs,
        true,
      )
    }
  }
  stepPredictionTime() {
    this.ejections.stepPrediction()
    const expired = this.interactions.expire(this.now())
    if (expired.length) {
      const now = this.visualMs
      for (const p of expired) {
        this.restore(p)
        if (p.kind === 'consume' && p.target !== undefined) this.captures.release(p.target, now)
      }
      this.ejections.reconcile(this.latest)
      this.replayOwner()
      this.project()
    }
  }
  /** Drawn pose: a cell being absorbed follows its pull; everything else its usual pose. */
  position(body: Entity, alpha: number): Point {
    if (body.kind === 'cell' && this.captures.size) {
      const caught = this.captures.pose(body.id, this.visualMs)
      if (caught) return caught
    }
    return this.drawnPosition(body, alpha)
  }
  private drawnPosition(body: Entity, alpha: number): Point {
    if (body.kind === 'food' && body.movedAt === undefined) return body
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
    // Rivals stay on the interpolation clock: the host judges absorption against this viewed pose.
    return { x: base.x + (offset?.x ?? 0), y: base.y + (offset?.y ?? 0) }
  }

  /** Host pose at an exact tick between received samples, or undefined outside them. */
  private sampledPose(id: number, tick: number): Point | undefined {
    const list = this.samples.get(id)
    if (!list?.length || tick < list[0]!.tick || tick > list.at(-1)!.tick) return
    let a = list[0]!
    for (const b of list) {
      if (b.tick >= tick) {
        const t = b.tick === a.tick ? 0 : (tick - a.tick) / (b.tick - a.tick)
        return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
      }
      a = b
    }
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
        if (pose.kind === 'hazard') stepHazard(pose, this.world.arena.size)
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
    const clamp = (v: number) =>
      Math.max(body.radius, Math.min(this.world.arena.size - body.radius, v))
    return { x: clamp(a.x + (a.x - prev.x) * t), y: clamp(a.y + (a.y - prev.y) * t) }
  }
}
