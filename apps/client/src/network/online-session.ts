import { Client, type Room } from 'colyseus.js'
import {
  ARENA_PROTOCOL,
  MATCH_PROTOCOL,
  matchRoomName,
  type MatchState,
  decodeArenaFrame,
  hasInputAction,
  sameSteering,
  type ArenaSnapshot,
  type InputFrame,
  type ArenaWireFrame,
  ARENA_ROOM,
  PRIVATE_ARENA,
  type ArenaSignal,
  type TeamUpdate,
  mergeTeamView,
  type TeamCall,
  type TacticalMessage,
  type PrivateRoomInfo,
  type Signal,
  type ArenaReaction,
  type Reaction,
  isReaction,
  isClanMark,
  type RoomStandings,
  type BotObservation,
} from '@mutant-io/shared'
import {
  arenaConfig,
  gameModes,
  networkConfig as net,
  seasonalThemes,
  simulationConfig,
  speciesRules,
  isArenaPack,
  type ArenaPack,
} from '@mutant-io/game-config'
import type { Cell, EventControl, Entity, PlayerInput } from '@mutant-io/simulation'
import { GameSession } from '../game/session'
import type { ArenaEntry } from './lobby'
import { arenaCredential } from './account'
import { ArenaReplica } from './replica'
import { ControlOutbox, PredictionClock } from './client-loops'
import { ConnectionMeter } from './connection-metrics'
import { trackPlaytest } from './playtest'

/** A room's seasonal notice, or null for a malformed or cleared one. Presentation only. */
function seasonEventNotice(data: unknown): import('@mutant-io/shared').SeasonEventNotice | null {
  if (!data || typeof data !== 'object') return null
  const { id, name, theme, announcement } = data as Record<string, unknown>
  const short = (v: unknown, max: number): v is string =>
    typeof v === 'string' && v.length > 0 && v.length <= max
  return short(id, 40) &&
    short(name, 60) &&
    short(announcement, 200) &&
    (seasonalThemes as readonly unknown[]).includes(theme)
    ? { id, name, announcement, theme: theme as (typeof seasonalThemes)[number] }
    : null
}

export class OnlineSession extends GameSession {
  protected override requestPack(pack: ArenaPack) {
    this.room?.send('buy-pack', { v: ARENA_PROTOCOL, pack })
  }
  private room: Room | undefined
  private hostMutes = new Set<number>()
  private readonly teamMutes = new Map<number, { muted: boolean; sent: number }>()
  private meter = new ConnectionMeter()
  private detachMeter: (() => void) | undefined
  private outbox = new ControlOutbox()
  private predictionClock = new PredictionClock()
  private reserved: InputFrame[] = []
  private transmitTimer: ReturnType<typeof setInterval> | undefined
  private playoutTimer: ReturnType<typeof setInterval> | undefined
  private congested = false
  private respawnRequested = false
  private lastIntent: PlayerInput['steering'] | undefined
  private frameMs: number | null = null
  private snapshotBytes: number | null = null
  private generation = 0
  private connecting = false
  private observedDeath = false
  private debugOpen = false
  private debugSent = false
  private graceSeconds: number = net.graceSeconds
  private pings = new Map<number, number>()
  private pingNonce = 0
  private missionNotices = 0
  private nextPing = 0
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private expiryTimer: ReturnType<typeof setTimeout> | undefined
  private sdk: Client
  constructor(
    private nickname: string,
    private entry: ArenaEntry = { kind: 'quick' },
    private replica = new ArenaReplica(
      undefined,
      gameModes[
        entry.kind === 'competitive'
          ? entry.mode
          : entry.kind === 'create' || entry.kind === 'invite'
            ? 'private'
            : 'endless'
      ],
    ),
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
      const e = this.entry
      const credential = await arenaCredential(
        (e.kind === 'invite' && e.accountRequired) || (e.kind === 'competitive' && 'grant' in e),
      )
      if (generation !== this.generation) return
      const join = {
        v: ARENA_PROTOCOL,
        nickname: this.nickname,
        ...(credential ? { credential } : {}),
      }
      const room =
        e.kind === 'quick'
          ? await this.sdk.joinOrCreate(ARENA_ROOM, join)
          : e.kind === 'competitive'
            ? 'grant' in e
              ? await this.sdk.joinById(e.id, {
                  ...join,
                  mode: e.mode,
                  matchVersion: MATCH_PROTOCOL,
                  grant: e.grant,
                })
              : await this.sdk.joinOrCreate(matchRoomName(e.mode), {
                  ...join,
                  mode: e.mode,
                  matchVersion: MATCH_PROTOCOL,
                })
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
    this.stopLoops()
    this.frameMs = this.snapshotBytes = this.visibleEntities = null
    this.meter = new ConnectionMeter()
    this.detachMeter = this.meter.attach(room)
    let previous: ArenaSnapshot | undefined
    this.network!.roomId = room.roomId
    this.nextPing = 0
    this.pingNonce = 0
    this.pings.clear()
    this.network!.ping = null
    if (this.entry.kind === 'competitive')
      room.onMessage('match-state', (state: MatchState) => {
        const netState = this.network!,
          last = netState.match
        if (
          this.room !== room ||
          this.entry.kind !== 'competitive' ||
          state.v !== MATCH_PROTOCOL ||
          state.mode !== this.entry.mode ||
          (last &&
            (state.matchId !== last.matchId ||
              state.revision < last.revision ||
              (state.revision === last.revision && this.network?.state === 'live')))
        )
          return
        if (last?.phase !== state.phase || last?.round !== state.round) {
          this.stop()
          this.reserved = []
          this.outbox = new ControlOutbox()
          this.lastIntent = undefined
        }
        this.replica.survivalSchedule =
          state.phase === 'active' ? state.survival?.schedule : undefined
        netState.match = state
        netState.matchDeadline =
          performance.now() + (state.remainingTicks * 1000) / simulationConfig.ticksPerSecond
        if (this.world.arena.mode.teamSize > 1) {
          this.world.arena.teams.clear()
          for (const seat of state.seats)
            if (seat.side) this.world.arena.teams.set(seat.owner, seat.side)
        }
        this.publish()
      })
    if (this.world.arena.mode.teamSize > 1) {
      const authorized = (v: TeamUpdate | TeamCall) =>
        this.room === room &&
        this.network?.match?.matchId === v.matchId &&
        this.world.arena.teams.get(this.world.player.id) === v.side
      room.onMessage('team-view', (update: TeamUpdate) => {
        if (!authorized(update) || (this.network!.team?.tick ?? -1) > update.tick) return
        const view = mergeTeamView(this.network!.team, update)
        this.hostMutes = new Set(view.muted)
        const muted = new Set(view.muted)
        for (const [owner, preference] of this.teamMutes) {
          if (preference.muted) muted.add(owner)
          else muted.delete(owner)
        }
        view.muted = [...muted]
        this.network!.team = view
        this.network!.calls =
          this.network!.calls?.filter((c) => !view.muted.includes(c.owner)) ?? []
        this.publish()
      })
      room.onMessage('team-call', (call: TeamCall) => {
        if (
          !authorized(call) ||
          this.network!.team?.muted.includes(call.owner) ||
          !this.world.arena.teammates(this.world.player.id, call.owner)
        )
          return
        this.network!.calls = [
          ...(this.network!.calls ?? []).filter((c) => c.owner !== call.owner),
          call,
        ]
        this.publish()
      })
    }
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
    room.onMessage('reaction', (data: ArenaReaction) => {
      if (this.room !== room || !data || !isReaction(data.reaction)) return
      if (!Number.isSafeInteger(data.owner) || !Number.isSafeInteger(data.until)) return
      // A teammate muted for tactical calls is muted here too.
      if (this.network?.team?.muted.includes(data.owner)) return
      this.showReaction(data.owner, data.reaction, data.until)
    })
    room.onMessage('mission', (data: unknown) => {
      const name = (data as { name?: unknown } | null)?.name
      if (this.room !== room || typeof name !== 'string' || !name || name.length > 80) return
      this.network!.missions = [
        ...(this.network!.missions ?? []),
        { id: ++this.missionNotices, name, until: performance.now() + 5000 },
      ].slice(-3)
      this.publish()
    })
    room.onMessage('season-event', (data: unknown) => {
      if (this.room !== room) return
      const notice = seasonEventNotice(data)
      if (notice?.id !== this.network!.seasonEvent?.id)
        this.network!.seasonAnnouncedUntil = performance.now() + 10_000
      this.network!.seasonEvent = notice
      this.publish()
    })
    room.onMessage('frame', (wire: ArenaWireFrame) => {
      if (this.room !== room || wire.v !== ARENA_PROTOCOL || (!previous && !wire.baseline)) return
      const frame = decodeArenaFrame(wire, previous)
      const now = performance.now()
      if (
        this.world.arena.mode.respawn === 'team-wave' &&
        previous &&
        previous.self.bornAt !== frame.self.bornAt
      ) {
        this.stop()
        this.reserved = []
        this.outbox = new ControlOutbox()
        this.lastIntent = undefined
        this.predictionClock.prepaid = false
      }
      if (!this.replica.apply(frame, now, this.reserved)) return
      previous = frame
      this.meter.snapshot(now, frame.timing)
      if (this.teamMutes.size)
        for (const [owner, pref] of this.teamMutes) {
          if (this.hostMutes.has(owner) !== pref.muted && now - pref.sent >= 1000) {
            this.sendOptional('team-mute', [owner, pref.muted])
            pref.sent = now
          }
        }
      this.snapshotBytes = this.meter.lastBytes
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
      if (this.network!.calls?.length)
        this.network!.calls = this.network!.calls.filter((c) => c.until > frame.tick)
      if (this.network!.missions?.length)
        this.network!.missions = this.network!.missions.filter((m) => m.until > now)
      if (frame.baseline) {
        this.appearances.clear()
        this.clans.clear()
        this.limits.clear()
        this.scout = frame.scout === true
        if (frame.packCurrency === 'mass' || frame.packCurrency === 'crystals')
          this.world.arena.adoptPackCurrency(frame.packCurrency)
      }
      for (const row of frame.limits ?? [])
        if (Array.isArray(row) && Number.isSafeInteger(row[0]) && Number.isFinite(row[1]))
          this.limits.set(row[0], row[1])
      for (const id of this.limits.keys())
        if (!this.world.arena.players.has(id)) this.limits.delete(id)
      for (const { id, equipped, clan } of frame.appearances ?? []) {
        this.appearances.set(id, equipped)
        // A malformed mark is dropped; the owner keeps its other looks.
        if (isClanMark(clan)) this.clans.set(id, clan)
        else this.clans.delete(id)
      }
      for (const id of this.appearances.keys())
        if (id !== frame.self.id && !this.world.arena.players.has(id)) {
          this.appearances.delete(id)
          this.clans.delete(id)
        }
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
        clearTimeout(this.expiryTimer)
        this.graceSeconds = frame.reconnectSeconds ?? net.graceSeconds
        this.stop()
        this.snapCamera = true
        this.clearTiming()
        this.clearNotice()
        this.message = ''
      }
      if (frame.self.diedAt !== null && this.getSnapshot().alive) {
        this.stop()
        this.reserved = []
        this.outbox = new ControlOutbox()
        this.predictionClock.prepaid = false
      }
      this.network!.state = 'live'
      if (frame.baseline) {
        if (this.network!.match?.result) this.stopLoops()
        else this.startLoops()
      }
      this.network!.detail = ''
      for (const e of frame.events) {
        if (e.owner !== frame.self.id) continue
        if (e.kind === 'split') trackPlaytest('first_split')
        // All pieces in one confirmed volley publish one HUD mass update on the next frame.
        if (e.kind === 'eject') this.urgent = true
      }
      // Outcomes already shown as confirmed predictions are not replayed.
      for (const e of this.replica.dispatchable) this.dispatch(e)
      for (const e of this.replica.takeNotices())
        if (e.kind === 'transit') this.actionNotice('Gate crossed')
        else if (e.kind === 'evolve' && e.species)
          this.actionNotice(speciesRules[e.species].name + ' equipped')
        else if (e.disrupted)
          this.actionNotice(
            e.disrupted === 'dash'
              ? 'Rush interrupted'
              : e.disrupted === 'shield'
                ? 'Energy Shield disrupted'
                : 'Spiky Carapace disrupted',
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
      const countsChanged =
        this.network!.connected !== data.connected || this.network!.bots !== (data.bots ?? 0)
      this.standings = data
      this.network!.connected = data.connected
      this.network!.bots = data.bots ?? 0
      if (countsChanged) this.publish()
    })
    room.onMessage('pack-wallet', (wallet: unknown) => {
      if (this.room !== room || !wallet || typeof wallet !== 'object') return
      const { crystals, credits } = wallet as { crystals?: unknown; credits?: unknown }
      if (!Number.isSafeInteger(crystals) || !credits || typeof credits !== 'object') return
      this.packWallet = {
        crystals: crystals as number,
        credits: Object.fromEntries(
          Object.entries(credits).filter(
            ([pack, n]) => isArenaPack(pack) && Number.isSafeInteger(n) && (n as number) > 0,
          ),
        ),
      }
      this.publish()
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
      this.stopLoops()
      this.detachMeter?.()
      this.detachMeter = undefined
      this.stop()
      this.network!.distortion = false
      if (this.network!.match?.result) {
        this.network!.ping = null
        this.publish()
        return
      }
      this.network!.state = 'reconnecting'
      this.debugOpen = false
      this.network!.decisions = []
      this.network!.ping = null
      this.network!.detail = 'Reconnecting… Your cells remain in the arena and can be eaten.'
      this.publish()
      this.expiryTimer = setTimeout(() => {
        if (generation !== this.generation) return
        this.dispose()
        this.lost(
          this.world.arena.mode.duel
            ? 'The host could not confirm a result. Reconnect time has ended.'
            : 'Your room or reconnection window has ended. Join a new arena.',
        )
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
    this.stopLoops()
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
  private startLoops() {
    this.stopLoops()
    this.predictionClock = new PredictionClock()
    this.clock = this.predictionClock
    this.predictionClock.start(() => {
      if (this.predictionClock.prepaid) this.predictionClock.prepaid = false
      else {
        const reserved = this.reserved.shift()
        if (reserved) {
          if (reserved.seq > this.replica.acknowledged) this.predict(reserved)
        } else if (this.canIssue()) this.advance(this.sampleInput())
      }
      if (this.entry.kind !== 'competitive' || this.network?.match?.phase === 'active')
        this.replica.stepPredictionTime()
    })
    this.transmitTimer = setInterval(
      () => this.transmit(true),
      (1000 * net.inputBatchTicks) / simulationConfig.ticksPerSecond,
    )
    this.playoutTimer = setInterval(
      () => this.replica.clock.advanceTo(performance.now()),
      1000 / net.snapshotHz,
    )
  }
  private stopLoops() {
    this.predictionClock.stop()
    clearInterval(this.transmitTimer)
    clearInterval(this.playoutTimer)
    this.reserved = []
    this.outbox = new ControlOutbox()
    this.lastIntent = undefined
    this.congested = false
    this.respawnRequested = false
    this.debugSent = false
  }
  protected override advanceFromRender() {
    // A render samples the fixed prediction phase without consuming an input step.
  }
  private canIssue() {
    return (
      this.room &&
      this.network?.state === 'live' &&
      (this.entry.kind !== 'competitive' || this.network.match?.phase === 'active') &&
      this.world.player.diedAt === null &&
      this.replica.pending + this.reserved.length < net.maxPredictionHistory &&
      this.outbox.size < net.maxPredictionHistory
    )
  }
  private command(input: PlayerInput): InputFrame {
    const { split, eject, ...rest } = input
    const view = this.replica.viewForCommand()
    return {
      ...rest,
      ...(split ? { split: true } : {}),
      ...(eject ? { eject: true } : {}),
      v: ARENA_PROTOCOL,
      seq: Math.max(this.replica.nextSeq, (this.reserved.at(-1)?.seq ?? 0) + 1),
      ...(view === undefined ? {} : { view }),
    }
  }
  private predict(frame: InputFrame) {
    if (!this.replica.predict(frame)) return false
    for (const event of this.replica.takePredicted()) this.dispatch(event)
    return true
  }
  protected override actionQueued() {
    if (!this.canIssue() || this.reserved.length >= net.inputBatchTicks) return
    const input = this.sampleInput(true)
    if (!input) return
    const frame = this.command(input)
    // An edge can spend the next fixed step early. More simultaneous edges are transmitted
    // immediately. Their movement still waits for its original fixed step.
    if (!this.predictionClock.prepaid && !this.reserved.length) {
      if (!this.predict(frame)) return
      this.predictionClock.prepaid = true
    } else {
      this.reserved.push(frame)
      // The current split geometry and inventory are available when only counter casts precede it.
      if (frame.tool && this.reserved.every(({ tool, ...rest }) => tool && !hasInputAction(rest))) {
        this.replica.previewQueuedTool(frame, this.reserved.length)
        for (const event of this.replica.takePredicted()) this.dispatch(event)
      }
    }
    this.lastIntent = input.steering
    this.outbox.add(frame, performance.now())
    this.transmit()
  }
  protected advance(input: PlayerInput) {
    if (!this.canIssue()) return
    const frame = this.command(input)
    const quiet =
      !this.heldEject &&
      input.steering.mode === 'idle' &&
      this.lastIntent?.mode === 'idle' &&
      !hasInputAction(frame) &&
      !this.outbox.size &&
      !this.replica.previewCells().length &&
      [...this.world.player.cells].every(
        (c) => !c.vx && !c.vy && Math.abs(c.impulseX) + Math.abs(c.impulseY) < 0.01,
      ) &&
      !this.replica.needsInteractionStep()
    if (quiet || !this.predict(frame)) return
    const edge =
      !this.lastIntent ||
      input.steering.mode !== this.lastIntent.mode ||
      (input.steering.mode === 'direction' && !sameSteering(input.steering, this.lastIntent)) ||
      hasInputAction(frame)
    this.lastIntent = input.steering
    this.outbox.add(frame, performance.now())
    if (edge) this.transmit()
  }
  private transmit(periodic = false) {
    const room = this.room
    if (!room || this.network?.state !== 'live') return
    const now = performance.now()
    const status = this.outbox.flush(
      now,
      () => this.meter.queued ?? 0,
      (batch) => {
        if (this.world.arena.mode.duel)
          room.send('duel-controls', [this.network!.match!.round, batch])
        else if (this.world.arena.mode.respawn === 'team-wave')
          room.send('wave-controls', [this.world.player.bornAt, batch])
        else room.send('controls', batch)
      },
    )
    this.congested = status !== 'ready'
    if (status === 'reconnect') {
      room.connection.close(4001)
      return
    }
    if (
      !this.congested &&
      import.meta.env.DEV &&
      this.network.supportsBotDiagnostics &&
      this.debugOpen !== this.debugSent
    ) {
      room.send('bot-debug', this.debugOpen)
      this.debugSent = this.debugOpen
    }
    if (!this.congested && this.respawnRequested) {
      this.respawnRequested = false
      if (this.world.player.diedAt !== null) room.send('respawn', ARENA_PROTOCOL)
    }
    if (periodic && !this.congested && now >= this.nextPing) {
      this.nextPing = now + net.pingMs
      this.pings.set(++this.pingNonce, now)
      if (this.pings.size > 8) this.pings.delete(this.pings.keys().next().value!)
      room.send('ping', this.pingNonce)
    }
  }
  protected override present(ms: number) {
    this.replica.clock.advanceTo(performance.now())
    const steering =
      this.entry.kind !== 'competitive' || this.network?.match?.phase === 'active'
        ? this.currentSteering()
        : undefined
    this.replica.present(ms, steering, this.predictionClock.phase)
    this.frameMs = this.frameMs === null ? ms : this.frameMs + (ms - this.frameMs) * 0.12
  }
  protected override publish() {
    const clock = this.replica.clock,
      t = this.meter.timing
    if (this.network)
      this.network.measurements = {
        ...this.meter.rates(),
        frameMs: this.frameMs,
        jitterMs: clock.measuredJitter,
        tickHz: t?.tickHz ?? null,
        tickMs: t?.tickMs ?? null,
        frameBytes: this.snapshotBytes,
        pending:
          this.replica.pending +
          this.reserved.filter((input) => input.seq > this.replica.acknowledged).length,
        correction: this.replica.correction,
        bufferMs: clock.delayMs,
        underruns: clock.underruns,
        queuedBytes: this.meter.queued,
        unsent: this.outbox.size,
        deliveryStalled: clock.deliveryStalled(performance.now()),
        congested: this.congested || (t?.congested ?? false),
        serverQueued: t?.queuedBytes ?? null,
        skipped: t?.skipped ?? null,
        visibleEntities: this.visibleEntities,
        pendingInteractions: this.replica.interactions.size,
        confirmMs: this.replica.interactions.stats.confirmMs,
        rejectedPredictions: this.replica.interactions.stats.rejected,
        confirmedPredictions: this.replica.interactions.stats.confirmed,
        eats: {
          ...this.replica.interactions.stats.eats,
          reasons: { ...this.replica.interactions.stats.eats.reasons },
        },
      }
    super.publish()
  }
  override displayCells() {
    return this.replica.displayCells()
  }
  override previewCells() {
    return this.replica.previewCells()
  }
  override collectDrawBodies(
    into: Map<number, Entity>,
    left: number,
    top: number,
    right: number,
    bottom: number,
  ) {
    // The index holds the latest host pose. A remote body can still be visible at an older
    // playout pose, including a small reconciliation offset beyond the usual bucket margin.
    const travel =
      (arenaConfig.ejectImpulse * (this.replica.clock.delayMs + net.extrapolationMs)) / 1000
    const extra = Math.max(0, travel + net.snapDistance - arenaConfig.bucketSize)
    super.collectDrawBodies(into, left - extra, top - extra, right + extra, bottom + extra)
    this.replica.addDrawBodies(into, left, top, right, bottom)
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
  protected override get ownerTick() {
    // GameSession also reads the initial HUD while this subclass is being constructed.
    return this.replica?.localTick ?? this.world.arena.tick
  }
  override presentationTick(e: Entity) {
    return e.kind === 'cell' && e.owner === this.world.player.id
      ? this.ownerTick
      : this.replica.clock.displayTick
  }
  override authoritativeCell(cell: Cell) {
    return cell.owner === this.world.player.id ? this.replica.authoritative.get(cell.id) : cell
  }
  override duelOwner(id: number) {
    return this.replica.duelOwner(id)
  }
  override authoritativePose(e: Entity) {
    return (e.kind === 'cell' && this.replica.authoritative.get(e.id)) || e
  }
  override positionOf(e: Entity, alpha: number) {
    return this.replica.position(e, alpha)
  }
  private sendOptional(type: string, data: unknown) {
    if (this.network?.state === 'live' && (this.meter.queued ?? 0) <= net.socketHighWaterBytes)
      this.room?.send(type, data)
  }
  override setBotDiagnostics(open: boolean) {
    this.debugOpen = open
    if (!open) this.network!.decisions = []
    if (import.meta.env.DEV && this.network!.supportsBotDiagnostics) this.transmit()
  }
  override eventControl(command: EventControl) {
    if (import.meta.env.DEV && this.network!.supportsEventTools && this.network!.state === 'live')
      this.sendOptional('event-control', command)
  }
  override moderate(action: 'kick' | 'ban', id: number) {
    this.sendOptional('room-control', { action, id })
  }
  override teamCall(message: TacticalMessage) {
    this.sendOptional('team-call', message)
  }
  override muteTeammate(owner: number, muted: boolean) {
    const team = this.network?.team
    if (
      !team ||
      !this.world.arena.teammates(this.world.player.id, owner) ||
      owner === this.world.player.id
    )
      return
    this.teamMutes.set(owner, { muted, sent: performance.now() })
    team.muted = team.muted.filter((id) => id !== owner)
    if (muted) {
      team.muted.push(owner)
      this.network!.calls = (this.network!.calls ?? []).filter((c) => c.owner !== owner)
    }
    this.publish()
    this.sendOptional('team-mute', [owner, muted])
  }
  override sendSignal(signal: Signal) {
    this.sendOptional('signal', signal)
  }
  protected override sendReaction(reaction: Reaction) {
    this.sendOptional('react', reaction)
  }
  override confirmMatch(ready: boolean) {
    const match = this.network?.match
    if (match && (match.phase === 'ready' || match.phase === 'countdown'))
      this.sendOptional('match-ready', { v: MATCH_PROTOCOL, matchId: match.matchId, ready })
  }
  override respawn() {
    if (this.world.arena.mode.respawn !== 'per-life') return
    if (this.network?.state !== 'live' || this.world.player.diedAt === null) return
    this.respawnRequested = true
    this.transmit()
  }
  override signalSpawn() {
    /* Online spawns arrive as authoritative receipts. */
  }
}
