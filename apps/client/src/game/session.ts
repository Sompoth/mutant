import {
  arenaConfig as rules,
  simulationConfig,
  speciesRules,
  counterTools,
  counterToolIds,
  type CounterTool,
  speciesChoices,
  type Appearance,
  type Species,
} from '@mutant-io/game-config'
import {
  canEvolve,
  purchaseFailure,
  abilityPackFailure,
  packMassFailure,
  counterToolFailure,
  eventRunning,
  type EventControl,
  type Participation,
  abilityFailure,
  isHidden,
  type Arena,
  type Player,
  type Entity,
  ticksFor,
  FixedStepClock,
  groupCenter,
  type ArenaEvent,
  type PlayerInput,
  type Point,
  type Steering,
} from '@mutant-io/simulation'
import type {
  RoomStandings,
  BotObservation,
  ArenaSignal,
  PrivateRoomInfo,
  Signal,
} from '@mutant-io/shared'
import { regionAt, surveyArena } from './arena-hud'

export type ControlMode = 'pointer' | 'wasd'
export type Action = 'split' | 'eject'

export interface ConnectionStatus {
  progress?: import('@mutant-io/shared').SaveStatus
  privateRoom?: PrivateRoomInfo
  signals?: ArenaSignal[]
  roomId: string
  state: 'joining' | 'live' | 'reconnecting' | 'lost'
  ping: number | null
  measurements?: import('../network/connection-metrics.js').NetworkMeasurements
  detail: string
  connected: number
  bots: number
  botCellsEaten: number
  supportsBotDiagnostics: boolean
  supportsEventTools: boolean
  participation: Participation | null
  distortion: boolean
  decisions: BotObservation[]
}
export abstract class GameSession {
  network: ConnectionStatus | null = null
  protected standings: RoomStandings | null = null
  readonly appearances = new Map<number, Appearance>()
  readonly guards = new Set<number>()
  sendSignal?(signal: Signal): void
  abstract respawn(): void
  abstract eventControl(command: EventControl): void
  setBotDiagnostics?(open: boolean): void
  constructor(public world: { arena: Arena; player: Player }) {
    this.snapshot = this.read()
  }
  clock = new FixedStepClock()
  camera = { x: rules.size / 2, y: rules.size / 2, zoom: 1 }
  controlMode: ControlMode = 'pointer'
  showBounds = false
  showBuckets = false
  /** Development-only overlay of absorption geometry and rejection reasons. */
  showCollisions = false
  private pointer: Point | null = null
  private steering: Steering = { mode: 'idle' }
  private pending: Record<Action, number[]> = { split: [], eject: [] }
  private available = { split: 0, eject: 0 }
  private nextEvolution: Species | undefined
  private abilityPurchases: Species[] = []
  private nextCycle = false
  private nextAbility = false
  private pendingTools: CounterTool[] = []
  private pendingToolPurchases: CounterTool[] = []
  private inputTick = 0
  private heldEject = false
  private urgent = false
  private listeners = new Set<() => void>()
  private hudElapsed = 0
  protected message = ''
  protected snapCamera = true
  private feedback = new Set<(event: ArenaEvent) => void>()
  private notice = ''
  private noticeUntil = 0
  private frameTime = 0
  private frameCount = 0
  private fps = 0
  private renderFrames = 0
  private renderMs = 0
  private viewport = { width: 0, height: 0 }
  private snapshot: ReturnType<GameSession['read']>

  getSnapshot = () => this.snapshot
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private read() {
    const { arena, player } = this.world
    const center = groupCenter(player)
    const mergeAt = Math.max(arena.tick, ...Array.from(player.cells, (c) => c.mergeAt))
    const survey = surveyArena(arena, player)
    if (this.standings) {
      const rows = this.standings.rows
      survey.rank = rows.findIndex((row) => row.id === player.id) + 1
      survey.population = rows.length
      for (const contact of survey.contacts) contact.name = this.nameOf(contact.id)
      survey.leaders = rows.slice(0, 3).map((row) => ({
        ...row,
        name: this.nameOf(row.id),
        local: row.id === player.id,
        x: 0,
        y: 0,
      }))
    }
    return {
      ...survey,
      species: player.species,
      charges: { ...player.charges },
      spendableMass: Math.max(0, Math.floor(center.mass - rules.metabolicFloor)),
      toolSlots: counterToolIds.map((id) => ({
        id,
        ...counterTools[id],
        charges: player.toolCharges[id],
        purchaseFailure: packMassFailure(center.mass, counterTools[id].pack.cost),
        remaining: Math.max(
          0,
          Math.ceil(((player.toolReadyAt[id] ?? 0) - arena.tick) / simulationConfig.ticksPerSecond),
        ),
      })),
      revealed: player.revealedUntil > arena.tick,
      bestRank: player.bestRank,
      partialLosses: player.partialLosses,
      defeated: player.opponentsDefeated,
      lastSpecies: player.lastSpecies,
      purchaseFailures: Object.fromEntries(
        speciesChoices.map((id) => [id, purchaseFailure(player, id, center.mass)]),
      ),
      refillFailures: Object.fromEntries(
        speciesChoices.map((id) => [id, abilityPackFailure(player, id, center.mass)]),
      ),
      evolutionAvailable: !player.species && canEvolve(player),
      unlocked: speciesChoices.filter((id) => canEvolve(player, id)),
      worldEvent: arena.worldEvents.state,
      eventSeconds: Math.max(
        0,
        Math.ceil(
          ((eventRunning(arena.worldEvents.state)
            ? arena.worldEvents.state.activeUntil
            : arena.worldEvents.state.until) -
            arena.tick) /
            simulationConfig.ticksPerSecond,
        ),
      ),
      participation: this.network
        ? this.network.participation
        : arena.worldEvents.report(player.id),
      eventTools: import.meta.env.DEV && (!this.network || this.network.supportsEventTools),

      ability: player.species ? speciesRules[player.species].ability : null,
      abilityUnavailable: player.species ? abilityFailure(player, arena.tick) : undefined,
      abilityActive:
        Math.max(0, player.abilityUntil - arena.tick) / simulationConfig.ticksPerSecond,
      abilityCooldown:
        Math.max(0, player.abilityReadyAt - arena.tick) / simulationConfig.ticksPerSecond,
      distortion: this.network?.distortion ?? survey.distortion,
      network: this.network ? { ...this.network } : null,
      shieldSeconds: Math.max(
        0,
        Math.ceil((player.protectedUntil - arena.tick) / simulationConfig.ticksPerSecond),
      ),
      region: regionAt(
        center.mass ? center.x : this.camera.x,
        center.mass ? center.y : this.camera.y,
      ),
      fps: this.fps,
      renderFrames: this.renderFrames,
      renderMs: this.renderMs,
      notice: arena.tick < this.noticeUntil ? this.notice : '',
      splitCooldown: Math.max(0, player.splitAt - arena.tick) / simulationConfig.ticksPerSecond,
      ejectCooldown: Math.max(0, player.ejectAt - arena.tick) / simulationConfig.ticksPerSecond,
      viewX: this.camera.x / rules.size,
      viewY: this.camera.y / rules.size,
      viewWidth: this.viewport.width / (this.camera.zoom * rules.size),
      viewHeight: this.viewport.height / (this.camera.zoom * rules.size),
      alive: player.diedAt === null,
      mass: Math.round(center.mass),
      cells: player.cells.size,
      x: Math.round(center.mass ? center.x : this.camera.x),
      y: Math.round(center.mass ? center.y : this.camera.y),
      peak: Math.round(player.peakMass),
      food: player.foodEaten,
      consumed: player.cellsEaten,
      seconds: Math.floor(
        ((player.diedAt ?? arena.tick) - player.bornAt) / simulationConfig.ticksPerSecond,
      ),
      mergeSeconds:
        player.cells.size > 1
          ? Math.ceil((mergeAt - arena.tick) / simulationConfig.ticksPerSecond)
          : 0,
      tick: arena.tick,
      seed: arena.seed,
      pellets: arena.pellets.size,
      dropped: Math.round(this.clock.droppedMs),
      mode: this.controlMode,
      bounds: this.showBounds,
      buckets: this.showBuckets,
      message: this.message,
    }
  }
  protected publish() {
    this.snapshot = this.read()
    this.listeners.forEach((listener) => listener())
  }
  onFeedback(listener: (event: ArenaEvent) => void) {
    this.feedback.add(listener)
    return () => {
      this.feedback.delete(listener)
    }
  }
  protected dispatch(event: ArenaEvent) {
    if (
      event.owner !== this.world.player.id &&
      isHidden(this.world.arena.players.get(event.owner), this.world.arena.tick)
    )
      return
    if (event.owner === this.world.player.id) {
      const notices = {
        split: 'Cell divided',
        merge: 'Cells recombined',
        consume: 'Specimen absorbed',
        fracture: 'Hazard fracture',
        spawn: 'Specimen spawned',
        death: 'Specimen lost',
        eject: 'Mass ejected',
        feed: '',
        tool:
          event.disrupted === 'shield'
            ? 'Energy Shield disrupted'
            : event.disrupted === 'spikes'
              ? 'Spiky Carapace disrupted'
              : event.tool
                ? counterTools[event.tool].name + ' used'
                : '',
        evolve: event.species ? speciesRules[event.species].name + ' equipped' : '',
        'ability-start': event.species ? speciesRules[event.species].ability.name + ' active' : '',
        'ability-end': event.species ? speciesRules[event.species].ability.name + ' ended' : '',
      }
      if (notices[event.kind]) {
        this.urgent = true
        this.notice = notices[event.kind]
        this.noticeUntil = this.world.arena.tick + simulationConfig.ticksPerSecond * 2
      }
    }
    this.feedback.forEach((listener) => listener(event))
  }
  signalSpawn() {
    const [cell] = this.world.player.cells
    if (cell)
      this.dispatch({
        kind: 'spawn',
        owner: cell.owner,
        cellId: cell.id,
        x: cell.x,
        y: cell.y,
        fromX: cell.x,
        fromY: cell.y,
        radius: cell.radius,
      })
  }
  setMode(mode: ControlMode) {
    this.stop()
    this.controlMode = mode
    this.publish()
  }
  aimAtScreenOffset(x: number, y: number) {
    if (this.controlMode === 'pointer') this.pointer = { x, y }
  }
  direction(x: number, y: number) {
    this.pointer = null
    const length = Math.max(1, Math.hypot(x, y))
    this.steering = x || y ? { mode: 'direction', x: x / length, y: y / length } : { mode: 'idle' }
  }
  action(action: Action) {
    if (this.world.player.cells.size && this.pending[action].length < rules.maxBufferedActions)
      this.pending[action].push(this.inputTick + ticksFor(rules.actionBufferSeconds))
  }
  evolve(species: Species) {
    const { player, arena } = this.world
    const failure = purchaseFailure(player, species, groupCenter(player).mass)
    if (failure) return this.actionNotice(failure)
    if (player.abilityUntil > arena.tick)
      return this.actionNotice('Switch after the active ability ends.')
    this.nextEvolution = species
  }
  cycleAbility() {
    this.nextCycle = true
  }
  buyAbility(species: Species) {
    const player = this.world.player
    const failure = abilityPackFailure(player, species, groupCenter(player).mass)
    if (failure) return this.actionNotice(failure)
    if (this.abilityPurchases.length < rules.maxBufferedActions) this.abilityPurchases.push(species)
  }
  buyTool(tool: CounterTool) {
    const { player } = this.world
    if (!player.cells.size) return
    const failure = packMassFailure(groupCenter(player).mass, counterTools[tool].pack.cost)
    if (failure) return this.actionNotice(failure)
    this.pendingToolPurchases.push(tool)
  }
  useTool(tool: CounterTool) {
    const { player, arena } = this.world
    const failure = counterToolFailure(player, tool, arena.tick)
    if (failure) return this.actionNotice(failure)
    if (!this.pendingTools.includes(tool)) this.pendingTools.push(tool)
  }
  activateAbility() {
    const { player, arena } = this.world
    const reason = abilityFailure(player, arena.tick)
    if (reason) this.actionNotice(reason)
    else this.nextAbility = true
  }
  protected actionNotice(message: string) {
    this.notice = message
    this.noticeUntil = this.world.arena.tick + ticksFor(2)
    this.publish()
  }
  holdEject(held: boolean) {
    this.heldEject = held
  }
  private takeAction(kind: Action, readyAt: number) {
    const queue = this.pending[kind]
    while (queue.length && queue[0]! < this.inputTick) queue.shift()
    if (!queue.length && !(kind === 'eject' && this.heldEject)) return false
    if (this.inputTick < this.available[kind] || this.world.arena.tick + 1 < readyAt) return false
    queue.shift()
    this.available[kind] =
      this.inputTick + ticksFor(kind === 'split' ? rules.splitCooldown : rules.ejectCooldown)
    return true
  }
  stop() {
    this.direction(0, 0)
    this.pending.split.length = this.pending.eject.length = 0
    this.heldEject = false
    this.pendingTools.length = 0
    this.pendingToolPurchases.length = 0
    this.abilityPurchases.length = 0
    this.nextEvolution = undefined
    this.nextAbility = false
    this.nextCycle = false
  }
  protected currentSteering(): Steering {
    const pointer = this.pointer
    if (!pointer) return this.steering
    return {
      mode: 'target',
      x: Math.max(0, Math.min(rules.size, this.camera.x + pointer.x / this.camera.zoom)),
      y: Math.max(0, Math.min(rules.size, this.camera.y + pointer.y / this.camera.zoom)),
    }
  }
  displayCells() {
    return this.world.player.cells
  }
  /** Draw-only bodies that are not in the replica's spatial index. */
  previewCells(): readonly Entity[] {
    return []
  }
  bodiesIn(left: number, top: number, right: number, bottom: number) {
    return this.world.arena.index.query(left, top, right, bottom)
  }
  hiddenPellet(id: number) {
    void id
    return false
  }
  visualBody(e: Entity): Entity {
    return e
  }
  presentationTick(entity: Entity) {
    void entity
    return this.world.arena.tick
  }
  frame(ms: number, width: number, height: number) {
    const { player } = this.world
    this.viewport.width = width
    this.viewport.height = height
    this.frameTime += ms
    this.frameCount++
    this.renderFrames++
    this.renderMs += ms
    if (this.frameTime >= 1000) {
      this.fps = Math.round((this.frameCount * 1000) / this.frameTime)
      this.frameCount = 0
      this.frameTime = 0
    }
    this.clock.advance(ms, () => {
      const steering = this.currentSteering()
      this.inputTick++
      const tool = this.pendingTools.shift()
      const buyTool = this.pendingToolPurchases.shift()
      const buyAbility = this.abilityPurchases.shift()
      this.advance({
        ...(buyAbility ? { buyAbility } : {}),
        ...(buyTool ? { buyTool } : {}),
        ...(tool ? { tool } : {}),
        steering,
        ...(this.nextEvolution ? { evolve: this.nextEvolution } : {}),
        ...(this.nextCycle ? { cycle: true } : {}),
        ...(this.nextAbility ? { ability: true } : {}),
        split: this.takeAction('split', player.splitAt),
        eject: this.takeAction('eject', player.ejectAt),
      })
      this.nextEvolution = undefined
      this.nextAbility = false
      this.nextCycle = false
    })
    this.present(ms)
    this.follow(ms, width, height)
    this.hudElapsed += ms
    if (this.urgent || this.hudElapsed >= 200 || this.snapshot.alive !== (player.diedAt === null)) {
      this.urgent = false
      this.hudElapsed = 0
      this.publish()
    }
  }
  private follow(ms: number, width: number, height: number) {
    const { player } = this.world
    if (!player.cells.size) return
    const { mass } = groupCenter(player)
    const alpha = this.clock.alpha
    const visible = this.displayCells()
    let x = 0,
      y = 0
    for (const c of visible) {
      const point = this.positionOf(c, alpha)
      x += (point.x * c.mass) / mass
      y += (point.y * c.mass) / mass
    }
    let spread = 1
    for (const c of visible) spread = Math.max(spread, Math.hypot(c.x - x, c.y - y) + c.radius)
    const base = Math.min(1.65, Math.max(0.8, width / 650), height / 380)
    const zoom = Math.max(
      0.14,
      Math.min(
        base * (rules.startMass / Math.max(rules.startMass, mass)) ** 0.23,
        Math.min(width, height) / (3.4 * spread),
      ),
    )
    const blend = this.snapCamera ? 1 : 1 - Math.exp(-Math.max(0, ms) / 130)
    this.camera.x += (x - this.camera.x) * blend
    this.camera.y += (y - this.camera.y) * blend
    this.camera.zoom += (zoom - this.camera.zoom) * blend
    this.snapCamera = false
  }
  protected abstract advance(input: PlayerInput): void
  protected present(_ms: number) {
    void _ms
  }
  protected clearTiming() {
    this.hudElapsed = 0
    this.available = { split: 0, eject: 0 }
  }
  protected clearNotice() {
    this.notice = ''
    this.noticeUntil = 0
  }
  protected notify(message: string) {
    this.message = message
    this.publish()
  }
  nameOf(id: number) {
    const row = this.standings?.rows.find((r) => r.id === id)
    return row ? (row.bot ? 'AI · ' : '') + row.name : this.network ? 'Specimen' : 'DUMMY'
  }
  /** Where the host last placed a body. Local worlds are their own authority. */
  authoritativePose(e: Entity): Point {
    return e
  }
  positionOf(e: Entity, alpha: number): Point {
    return 'previousX' in e
      ? {
          x: e.previousX + (e.x - e.previousX) * alpha,
          y: e.previousY + (e.y - e.previousY) * alpha,
        }
      : e
  }
}
