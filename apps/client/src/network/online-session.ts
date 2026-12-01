import { Client, type Room } from 'colyseus.js'
import {
  ARENA_PROTOCOL,
  decodeArenaFrame,
  hasInputAction,
  sameSteering,
  packControls,
  type OwnerState,
  type InputFrame,
  type ArenaWireFrame,
  ARENA_ROOM,
  PRIVATE_ARENA,
  type ArenaSignal,
  type PrivateRoomInfo,
  type Signal,
  type RoomStandings,
  type BotObservation,
} from '@mutant-io/shared'
import { networkConfig as net } from '@mutant-io/game-config'
import type { EventControl, Entity, PlayerInput } from '@mutant-io/simulation'
import { GameSession } from '../game/session'
import type { ArenaEntry } from './lobby'
import { arenaCredential } from './account'
import { ArenaReplica } from './replica'
import { ConnectionMeter } from './connection-metrics'
import { trackPlaytest } from './playtest'

export class OnlineSession extends GameSession {
  private room: Room | undefined
  private meter = new ConnectionMeter()
  private detachMeter: (() => void) | undefined
  private outgoing: InputFrame[] = []
  private lastIntent: PlayerInput['steering'] | undefined
  private frameMs: number | null = null
  private snapshotBytes: number | null = null
  private generation = 0
  private connecting = false
  private observedDeath = false
  private debugOpen = false
  private graceSeconds: number = net.graceSeconds
  private pings = new Map<number, number>()
  private pingNonce = 0
  private nextPing = 0
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private expiryTimer: ReturnType<typeof setTimeout> | undefined
  private sdk: Client
  constructor(
    private nickname: string,
    private entry: ArenaEntry = { kind: 'quick' },
    private replica = new ArenaReplica(),
  ) {
    super(replica.world)
    const url = new URL('/arena-net', location.href)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    this.sdk = new Client(url.toString())
    this.standings = { connected: 0, rows: [] }
    this.network = {
      roomId: '',
      distortion: false,
      state: 'joining',
      ping: null,
      detail: 'Connecting to the arena…',
      connected: 0,
      bots: 0,
      botCellsEaten: 0,
      supportsBotDiagnostics: false,
      supportsEventTools: false,
      participation: null,
      decisions: [],
    }
    this.publish()
  }
  async connect() {
    if (this.connecting || this.room) return
    this.connecting = true
    const generation = ++this.generation
    this.network!.state = 'joining'
    this.network!.detail = 'Connecting to the arena…'
    this.publish()
    try {
      const credential = await arenaCredential().catch(() => undefined)
      if (generation !== this.generation) return
      const join = {
        v: ARENA_PROTOCOL,
        nickname: this.nickname,
        ...(credential ? { credential } : {}),
      }
      const e = this.entry
      const room =
        e.kind === 'quick'
          ? await this.sdk.joinOrCreate(ARENA_ROOM, join)
          : e.kind === 'create'
            ? await this.sdk.create(PRIVATE_ARENA, { ...join, ticket: e.ticket })
            : await this.sdk.joinById(
                e.id,
                e.kind === 'invite' ? { ...join, ticket: e.ticket } : join,
              )
      this.attach(room, generation)
    } catch (error) {
      if (this.generation === generation) {
        const message = error instanceof Error ? error.message : ''
        this.lost(
          /arenas are busy/i.test(message)
            ? 'All arenas are busy. Try again shortly.'
            : /full|locked/i.test(message)
              ? 'This room is full. Choose another room.'
              : /expired|not found|not defined|auth failed/i.test(message)
                ? 'Room or admission expired. Reopen the invitation or choose a room.'
                : 'The arena could not be reached. Check your connection and retry.',
        )
      }
    } finally {
      if (this.generation === generation) this.connecting = false
    }
  }
  private attach(room: Room, generation: number) {
    if (generation !== this.generation) {
      void room.leave()
      return
    }
    this.room = room
    this.replica.resetStream()
    this.outgoing = []
    this.lastIntent = undefined
    this.meter = new ConnectionMeter()
    this.detachMeter = this.meter.attach(room)
    let previous: OwnerState | undefined
    this.network!.roomId = room.roomId
    this.nextPing = 0
    this.pingNonce = 0
    this.pings.clear()
    this.network!.ping = null
    room.onMessage('room-info', (info: PrivateRoomInfo) => {
      if (this.room === room) {
        this.network!.privateRoom = info
        this.publish()
      }
    })
    room.onMessage('signal', (signal: ArenaSignal) => {
      if (this.room !== room) return
      this.network!.signals = [
        ...(this.network!.signals ?? []).filter((s) => s.owner !== signal.owner),
        signal,
      ].slice(-net.maxVisibleSignals)
      this.publish()
    })
    room.onMessage('frame', (wire: ArenaWireFrame) => {
      if (this.room !== room || wire.v !== ARENA_PROTOCOL || (!previous && !wire.baseline)) return
      const frame = decodeArenaFrame(wire, previous)
      const now = performance.now()
      if (!this.replica.apply(frame, now)) return
      previous = frame.self
      this.meter.snapshot(now, frame.timing)
      this.snapshotBytes = this.meter.lastBytes
      if (frame.baseline) {
        this.outgoing = []
        this.lastIntent = undefined
      }
      if (frame.baseline) trackPlaytest('join')
      if (frame.self.foodEaten) trackPlaytest('first_food')
      if (frame.self.species) trackPlaytest('first_evolution')
      if (frame.self.diedAt !== null) {
        this.observedDeath = true
        trackPlaytest('death')
      } else if (this.observedDeath) {
        this.observedDeath = false
        trackPlaytest('respawn')
      }
      this.network!.signals = (this.network!.signals ?? []).filter(
        (s) =>
          s.until > frame.tick &&
          (s.owner === frame.self.id || this.world.arena.players.has(s.owner)),
      )
      if (frame.baseline) this.appearances.clear()
      for (const { id, equipped } of frame.appearances ?? []) this.appearances.set(id, equipped)
      for (const id of this.appearances.keys())
        if (id !== frame.self.id && !this.world.arena.players.has(id)) this.appearances.delete(id)
      if (frame.progress || frame.baseline) this.network!.progress = frame.progress ?? 'unavailable'
      this.network!.participation = frame.participation
      this.network!.distortion = frame.distortion
      this.network!.decisions = this.network!.decisions.filter((row) =>
        this.world.arena.players.has(row.id),
      )
      this.guards.clear()
      for (const id of frame.guards) this.guards.add(id)
      this.network!.botCellsEaten = frame.botCellsEaten ?? 0
      if (frame.baseline) {
        this.network!.supportsEventTools = import.meta.env.DEV && frame.eventTools === true
        this.network!.supportsBotDiagnostics = import.meta.env.DEV && frame.botDiagnostics === true
        this.network!.decisions = []
        if (this.debugOpen && this.network!.supportsBotDiagnostics) room.send('bot-debug', true)
        clearTimeout(this.expiryTimer)
        this.graceSeconds = frame.reconnectSeconds ?? net.graceSeconds
        this.stop()
        this.snapCamera = true
        this.clearTiming()
        this.clearNotice()
        this.message = ''
      }
      if (frame.self.diedAt !== null && this.getSnapshot().alive) this.stop()
      this.network!.state = 'live'
      this.network!.detail = ''
      for (const e of frame.events)
        if (e.owner === frame.self.id && e.kind === 'split') trackPlaytest('first_split')
      // Outcomes already shown as confirmed predictions are not replayed.
      for (const e of this.replica.dispatchable) this.dispatch(e)
      for (const e of this.replica.takeNotices())
        if (e.disrupted)
          this.actionNotice(
            e.disrupted === 'shield' ? 'Energy Shield disrupted' : 'Spiky Carapace disrupted',
          )
      if (frame.baseline || this.getSnapshot().alive !== (frame.self.diedAt === null))
        this.publish()
    })
    if (import.meta.env.DEV)
      room.onMessage('bot-debug', (rows: BotObservation[]) => {
        if (this.room === room && this.debugOpen)
          this.network!.decisions = rows.filter((row) => this.world.arena.players.has(row.id))
      })
    room.onMessage('standings', (data: RoomStandings) => {
      if (this.room !== room) return
      this.standings = data
      this.network!.connected = data.connected
      this.network!.bots = data.bots ?? 0
    })
    room.onMessage('notice', (message: string) => {
      if (this.room === room) {
        this.message = message
        this.actionNotice(message)
      }
    })
    room.onMessage('pong', (nonce: number) => {
      const sent = this.pings.get(nonce)
      if (this.room === room && sent !== undefined) {
        this.network!.ping = Math.round(performance.now() - sent)
        this.pings.delete(nonce)
      }
    })
    room.onError(() => {
      /* The leave notification owns reconnect and UI recovery. */
    })
    room.onLeave(() => {
      if (this.room !== room || generation !== this.generation) return
      this.room = undefined
      this.detachMeter?.()
      this.detachMeter = undefined
      this.stop()
      this.network!.distortion = false
      this.network!.state = 'reconnecting'
      this.debugOpen = false
      this.network!.decisions = []
      this.network!.ping = null
      this.network!.detail = 'Reconnecting… Your cells remain in the arena and can be eaten.'
      this.publish()
      this.expiryTimer = setTimeout(() => {
        if (generation !== this.generation) return
        this.dispose()
        this.lost('Your room or reconnection window has ended. Join a new arena.')
      }, this.graceSeconds * 1000)
      void this.reconnect(room.reconnectionToken, generation)
    })
    room.send('ready', ARENA_PROTOCOL)
  }
  private async reconnect(token: string, generation: number) {
    if (generation !== this.generation) return
    try {
      this.attach(await this.sdk.reconnect(token), generation)
    } catch {
      if (generation !== this.generation) return
      this.retryTimer = setTimeout(
        () => void this.reconnect(token, generation),
        net.reconnectRetryMs,
      )
    }
  }
  private lost(message: string) {
    this.network!.state = 'lost'
    this.network!.connected = 0
    this.network!.bots = 0
    this.network!.decisions = []
    this.network!.detail = message
    this.publish()
  }
  dispose() {
    this.generation++
    this.connecting = false
    clearTimeout(this.expiryTimer)
    clearTimeout(this.retryTimer)
    const room = this.room
    this.detachMeter?.()
    this.detachMeter = undefined
    this.room = undefined
    if (room) void room.leave().catch(() => {})
    this.stop()
  }
  protected advance(input: PlayerInput) {
    if (!this.room || this.network!.state !== 'live') return
    const { split, eject, ...rest } = input
    const frame = {
      ...rest,
      ...(split ? { split: true } : {}),
      ...(eject ? { eject: true } : {}),
      v: ARENA_PROTOCOL,
      seq: this.replica.nextSeq,
      // The host tick of the remote poses on screen, for bounded rival lag compensation.
      view: Math.max(0, Math.round(this.replica.clock.displayTick)),
    }
    const quiet =
      input.steering.mode === 'idle' &&
      this.lastIntent?.mode === 'idle' &&
      !hasInputAction(frame) &&
      !this.outgoing.length &&
      !this.replica.previewCells().length &&
      [...this.world.player.cells].every(
        (c) => !c.vx && !c.vy && Math.abs(c.impulseX) + Math.abs(c.impulseY) < 0.01,
      )
    const predicted = !quiet && this.world.player.diedAt === null && this.replica.predict(frame)
    if (predicted) {
      this.outgoing.push(frame)
      for (const e of this.replica.takePredicted()) this.dispatch(e)
    }
    const edge =
      !this.lastIntent ||
      input.steering.mode !== this.lastIntent.mode ||
      (input.steering.mode === 'direction' && !sameSteering(input.steering, this.lastIntent)) ||
      hasInputAction(frame)
    this.lastIntent = input.steering
    if (
      this.outgoing.length &&
      this.meter.queued < net.socketHighWaterBytes &&
      (edge || !predicted || this.outgoing.length >= net.inputBatchTicks)
    ) {
      this.room.send('controls', packControls(this.outgoing.splice(0, net.inputBatchTicks)))
    }
    const now = performance.now()
    if (now >= this.nextPing) {
      this.nextPing = now + net.pingMs
      this.pings.set(++this.pingNonce, now)
      if (this.pings.size > 8) this.pings.delete(this.pings.keys().next().value!)
      this.room.send('ping', this.pingNonce)
    }
  }
  protected override present(ms: number) {
    this.replica.present(ms, this.currentSteering())
    this.frameMs = this.frameMs === null ? ms : this.frameMs + (ms - this.frameMs) * 0.12
    const clock = this.replica.clock,
      t = this.meter.timing
    if (this.network)
      this.network.measurements = {
        ...this.meter.rates(),
        frameMs: this.frameMs,
        jitterMs: clock.jitter,
        tickHz: t?.tickHz ?? null,
        tickMs: t?.tickMs ?? null,
        frameBytes: this.snapshotBytes,
        pending: this.replica.pending,
        correction: this.replica.correction,
        bufferMs: clock.delayMs,
        underruns: clock.underruns,
        queuedBytes: this.meter.queued,
        serverQueued: t?.queuedBytes ?? null,
        skipped: t?.skipped ?? 0,
        pendingInteractions: this.replica.interactions.size,
        confirmMs: this.replica.interactions.stats.confirmMs,
        rejectedPredictions: this.replica.interactions.stats.rejected,
        confirmedPredictions: this.replica.interactions.stats.confirmed,
      }
  }
  override displayCells() {
    return this.replica.displayCells()
  }
  override previewCells() {
    return this.replica.previewCells()
  }
  override bodiesIn(left: number, top: number, right: number, bottom: number) {
    return this.replica.bodiesIn(left, top, right, bottom)
  }
  override hiddenPellet(id: number) {
    return this.replica.hiddenPellet(id)
  }
  override visualBody(e: Entity) {
    return this.replica.visualBody(e)
  }
  override presentationTick(e: Entity) {
    return e.kind === 'cell' && e.owner === this.world.player.id
      ? this.replica.localTick
      : this.replica.clock.displayTick
  }
  override authoritativePose(e: Entity) {
    return (e.kind === 'cell' && this.replica.authoritative.get(e.id)) || e
  }
  override positionOf(e: Entity, alpha: number) {
    return this.replica.position(e, alpha)
  }
  override setBotDiagnostics(open: boolean) {
    this.debugOpen = open
    if (!open) this.network!.decisions = []
    if (import.meta.env.DEV && this.network!.supportsBotDiagnostics)
      this.room?.send('bot-debug', open)
  }
  override eventControl(command: EventControl) {
    if (import.meta.env.DEV && this.network!.supportsEventTools && this.network!.state === 'live')
      this.room?.send('event-control', command)
  }
  override sendSignal(signal: Signal) {
    if (this.network?.state === 'live') this.room?.send('signal', signal)
  }
  override respawn() {
    if (this.network!.state === 'live') this.room?.send('respawn', ARENA_PROTOCOL)
  }
  override signalSpawn() {
    /* Online spawns arrive as authoritative receipts. */
  }
}
