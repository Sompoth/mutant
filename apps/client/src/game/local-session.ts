import {
  arenaConfig as rules,
  sandboxConfig as practice,
  simulationConfig,
} from '@mutant-io/game-config'
import {
  createSandbox,
  FixedStepClock,
  groupCenter,
  type ArenaEvent,
  radiusForMass,
  type PlayerInput,
  type Point,
  type Steering,
} from '@mutant-io/simulation'
import { regionAt, surveyArena } from './arena-hud'

export type ControlMode = 'pointer' | 'wasd'
export type Action = 'split' | 'eject'

/** Browser-local host. The same Arena.step accepts one input per owner on a server. */
export class LocalSession {
  world = createSandbox()
  clock = new FixedStepClock()
  camera = { x: rules.size / 2, y: rules.size / 2, zoom: 1 }
  controlMode: ControlMode = 'pointer'
  showBounds = false
  showBuckets = false
  private pointer: Point | null = null
  private steering: Steering = { mode: 'idle' }
  private actions = { split: false, eject: false }
  private readonly inputs = new Map<number, PlayerInput>()
  private listeners = new Set<() => void>()
  private hudElapsed = 0
  private message = ''
  private snapCamera = true
  private feedback = new Set<(event: ArenaEvent) => void>()
  private notice = ''
  private noticeUntil = 0
  private frameTime = 0
  private frameCount = 0
  private fps = 0
  private renderFrames = 0
  private renderMs = 0
  private viewport = { width: 0, height: 0 }
  private snapshot = this.read()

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
    return {
      ...surveyArena(arena, player),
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
  private publish() {
    this.snapshot = this.read()
    this.listeners.forEach((listener) => listener())
  }
  onFeedback(listener: (event: ArenaEvent) => void) {
    this.feedback.add(listener)
    return () => {
      this.feedback.delete(listener)
    }
  }
  private dispatch(event: ArenaEvent) {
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
      }
      if (notices[event.kind]) {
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
  leavePointer() {
    this.pointer = null
  }
  direction(x: number, y: number) {
    this.pointer = null
    this.steering = x || y ? { mode: 'direction', x, y } : { mode: 'idle' }
  }
  action(action: Action) {
    if (this.world.player.cells.size) this.actions[action] = true
  }
  stop() {
    this.direction(0, 0)
    this.actions = { split: false, eject: false }
  }
  frame(ms: number, width: number, height: number) {
    const { arena, player } = this.world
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
      const pointer = this.pointer
      const steering: Steering = pointer
        ? {
            mode: 'target',
            x: this.camera.x + pointer.x / this.camera.zoom,
            y: this.camera.y + pointer.y / this.camera.zoom,
          }
        : this.steering
      this.inputs.set(player.id, { steering, ...this.actions })
      this.actions.split = this.actions.eject = false
      arena.step(this.inputs)
      for (const event of arena.events) this.dispatch(event)
    })
    this.follow(ms, width, height)
    this.hudElapsed += ms
    if (this.hudElapsed >= 200 || this.snapshot.alive !== (player.diedAt === null)) {
      this.hudElapsed = 0
      this.publish()
    }
  }
  private follow(ms: number, width: number, height: number) {
    const { player } = this.world
    if (!player.cells.size) return
    const { mass } = groupCenter(player)
    const alpha = this.clock.alpha
    let x = 0,
      y = 0
    for (const c of player.cells) {
      x += ((c.previousX + (c.x - c.previousX) * alpha) * c.mass) / mass
      y += ((c.previousY + (c.y - c.previousY) * alpha) * c.mass) / mass
    }
    let spread = 1
    for (const c of player.cells) spread = Math.max(spread, Math.hypot(c.x - x, c.y - y) + c.radius)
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
  respawn() {
    this.stop()
    if (this.world.arena.respawn(this.world.player.id)) {
      this.snapCamera = true
      this.message = ''
      this.signalSpawn()
    } else this.message = 'No clear spawn location. Try again.'
    this.publish()
  }
  reset(seed: number) {
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
      return this.notify('Use a whole seed from 0 to 4294967295.')
    this.stop()
    this.world = createSandbox(seed)
    this.inputs.clear()
    this.clock = new FixedStepClock()
    this.snapCamera = true
    this.hudElapsed = 0
    this.notice = ''
    this.signalSpawn()
    this.notify('Seeded arena reset.')
  }
  setMass(total: number) {
    if (
      total > practice.maxToolMass ||
      !this.world.arena.setPlayerMass(this.world.player.id, total)
    ) {
      return this.notify(
        'Use a mass between 1 and ' + practice.maxToolMass + ' for a living specimen.',
      )
    }
    this.notify('Mass set.')
  }
  toggleOverlay(kind: 'bounds' | 'buckets') {
    if (kind === 'bounds') this.showBounds = !this.showBounds
    else this.showBuckets = !this.showBuckets
    this.publish()
  }
  spawn(kind: 'food' | 'prey' | 'threat' | 'hazard') {
    const { player, arena } = this.world
    if (!player.cells.size) return this.notify('Respawn to place specimens.')
    const lead = [...player.cells][0]!
    const mass = kind === 'prey' ? practice.preyMass : practice.threatMass
    const radius =
      kind === 'food'
        ? rules.foodRadius
        : kind === 'hazard'
          ? rules.hazardRadius
          : radiusForMass(mass)
    const gap = lead.radius + radius + practice.toolSpawnGap
    const at = { x: lead.x + player.aim.x * gap, y: lead.y + player.aim.y * gap }
    if (kind === 'food') {
      for (let i = 0; i < practice.toolFoodCount; i++)
        arena.addFood({
          x: at.x + (arena.random() - 0.5) * practice.toolSpawnGap,
          y: at.y + (arena.random() - 0.5) * practice.toolSpawnGap,
        })
    } else if (kind === 'hazard') arena.addHazard(at)
    else arena.addPlayer(at, mass)
    this.notify(
      kind === 'food'
        ? 'Food placed ahead.'
        : kind === 'hazard'
          ? 'Hazard placed ahead.'
          : 'Dummy placed ahead.',
    )
  }
  private notify(message: string) {
    this.message = message
    this.publish()
  }
}
