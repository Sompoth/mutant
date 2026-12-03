import { ArenaLife, EventCredits } from './progression/arena-life.js'
import type { ProgressionService } from './progression/service.js'
import type { Admission } from './progression/contracts.js'
import type { Appearance } from '@mutant-io/game-config'
import type { SaveStatus } from '@mutant-io/shared'
import { randomInt } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { Room, ServerError, type Client } from '@colyseus/core'
import type { Operations } from './operations.js'
import {
  arenaConfig,
  botConfig,
  cosmeticSlots,
  networkConfig as net,
  simulationConfig,
  isWorldEventKind,
  type BotDifficulty,
} from '@mutant-io/game-config'
import {
  Arena,
  FixedStepClock,
  controlWorldEvent,
  groupCenter,
  rankingMass,
  rewindTicks,
  idleInput,
  isPhased,
  isHidden,
  ticksFor,
  type Player,
  type PlayerInput,
} from '@mutant-io/simulation'
import {
  ARENA_PROTOCOL,
  guestName,
  isInputFrame,
  unpackControls,
  creditsHeldInput,
  hasInputAction,
  FrameDelta,
  validJoin,
  isSignal,
  type EventFrequency,
  type ObserverView,
  encodeArenaFrame,
  type BodyRowCache,
  type InputFrame,
  type RoomStandings,
} from '@mutant-io/shared'
import { LobbyDirectory, grantLifetimeMs } from './lobby.js'
import { Bounties, type BountySettings } from './bounties.js'
import { every } from './room-timer.js'
import { InterestView } from './room-snapshot.js'
import { BotPopulation, shieldSpawn } from './bots/population.js'

export interface ArenaRoomOptions {
  bounty?: BountySettings
  capacity?: number
  maxRooms?: number
  operations?: Operations
  populationTarget?: number
  botDifficulty?: BotDifficulty
  botDiagnostics?: boolean
  eventTools?: boolean
  graceSeconds?: number
  protectionSeconds?: number
  /** Longest rival rewind for a lagging human attacker, in ms. 0 disables compensation. */
  lagCompensationMs?: number
  snapshotHz?: number
  createWorld?: () => Arena
  onSnapshotBatch?: (durationMs: number) => void
  onTick?: (durationMs: number, world: Arena) => void
}
export function publicWorld(seed = randomInt(0x100000000), frequency: EventFrequency = 'standard') {
  const arena = new Arena(seed, arenaConfig.foodTarget, frequency)
  while (arena.foodCount < arena.foodTarget) arena.addFood()
  for (let i = 0; i < arenaConfig.hazardCount; i++) arena.addHazard(arena.randomPoint())
  return arena
}
interface Seat {
  admission?: Admission
  expelled?: boolean
  life?: ArenaLife
  progress: SaveStatus
  sentProgress?: SaveStatus
  sentLooks: Map<number, Appearance>
  player: Player
  name: string
  link: Client | null
  signalAt: number
  ready: boolean
  debug: boolean
  botCellsEaten: number
  view: InterestView
  inputs: InputFrame[]
  received: number
  ack: number
  lastTick: number
  held: number
  delta: FrameDelta
  lastTiming: number
  skipped: number
  blockedSince: number | undefined
  lastReportedSkipped: number
  standingsRevision: number
  lastSentTick: number
  steering: PlayerInput['steering']
  /** Earliest admissible view for this seat, reset on a new stream or life. */
  earliestView: number
  tokens: number
  refill: number
}
export function arenaRoom(
  options: ArenaRoomOptions,
  lobby = new LobbyDirectory(),
  privateArena = false,
  progression?: ProgressionService,
): new () => Room {
  const eventTools = options.eventTools === true && process.env.NODE_ENV !== 'production'
  const botDiagnostics = options.botDiagnostics === true && process.env.NODE_ENV !== 'production'
  const ops = options.operations
  function refused(reason: string) {
    if (ops) ops.rejected(reason)
    return false
  }
  return class PublicArena extends Room {
    private arena!: Arena
    private bots!: BotPopulation
    private hunts = new Bounties(options.bounty)
    private eventCredits = new EventCredits()
    private looks = new Map<number, Appearance>()
    private unsubscribe: (() => void) | undefined
    private fixed = new FixedStepClock()
    private seats = new Map<string, Seat>()
    private commands = new Map<number, PlayerInput>()
    private timers: (() => void)[] = []
    private lastStandings: RoomStandings | undefined
    private standingsRevision = 0
    private timingStart = performance.now()
    private timingTicks = 0
    private timingMs = 0
    private measuredTiming: { tickHz: number; tickMs: number } | undefined
    private privateRules?: ReturnType<LobbyDirectory['claimCreation']>
    private banned = new Set<string>()
    private hostId: string | undefined
    static override async onAuth(_token: string, options: unknown) {
      if (!privateArena) return validJoin(options) || refused('join_options')
      if (!options || typeof options !== 'object' || !('ticket' in options))
        return refused('invite')
      const { ticket, ...join } = options
      return (validJoin(join) && lobby.hasTicket(ticket)) || refused('invite')
    }
    override async onCreate(join: { ticket?: string }) {
      if (options.maxRooms !== undefined && lobby.roomCount >= options.maxRooms) {
        refused('room_limit')
        throw new ServerError(503, 'All arenas are busy. Try again shortly.')
      }
      if (privateArena) {
        this.privateRules = lobby.claimCreation(join?.ticket, this.roomId)
        if (!this.privateRules) throw new Error('Private room creation requires a valid grant.')
        if (this.privateRules.group) {
          this.setSeatReservationTime(grantLifetimeMs / 1000)
          this.resetAutoDisposeTimeout(grantLifetimeMs / 1000)
        }
      }
      this.arena = options.createWorld?.() ?? publicWorld(undefined, this.privateRules?.frequency)
      this.arena.lagCompensationTicks = rewindTicks(
        options.lagCompensationMs ?? net.lagCompensationMs,
      )
      this.maxClients = this.privateRules?.capacity ?? options.capacity ?? net.capacity
      this.bots = new BotPopulation(
        this.arena,
        this.privateRules?.bots === false
          ? 0
          : Math.min(this.maxClients, options.populationTarget ?? botConfig.targetPopulation),
        options.botDifficulty ?? botConfig.defaultDifficulty,
        this.privateRules?.protectionSeconds ?? options.protectionSeconds,
      )
      lobby.register(
        this.roomId,
        () => ({
          id: this.roomId,
          name: this.privateRules?.name ?? 'Primordial Basin · ' + this.roomId,
          region: lobby.region,
          humans: [...this.seats.values()].filter((s) => s.link).length,
          bots: this.bots.living,
          capacity: this.maxClients,
          full: this.locked || this.seats.size >= this.maxClients,
        }),
        this.privateRules,
        {
          owner: (account) => {
            for (const [id, s] of this.seats)
              if (s.admission?.account === account && s.link && !s.expelled)
                return { host: id === this.hostId }
            return undefined
          },
          banned: (account) => this.banned.has(account),
          observe: (x, y, follow) => this.observe(x, y, follow),
        },
      )
      // Register the allocation before the first await so concurrent creations share one room limit.
      if (privateArena) await this.setPrivate(true)
      this.unsubscribe = progression?.subscribe((change) => {
        for (const s of this.seats.values())
          if (s.admission?.account === change.account) {
            if (change.kind === 'rotate') {
              if (s.admission.sessionDigest === change.previous) {
                s.admission.sessionDigest = change.next
                s.admission.expiresAt = change.expiresAt
                continue
              }
              if (!change.all) continue
            }
            if (
              change.kind === 'revoke' &&
              change.binding &&
              s.admission.sessionDigest &&
              s.admission.sessionDigest !== change.binding
            )
              continue
            const appearance = change.kind === 'appearance' ? change.appearance : null
            if (appearance) s.admission.appearance = appearance
            else {
              this.releaseAdmission(s)
              continue
            }
            const look = appearance ?? {},
              previous = this.looks.get(s.player.id)
            if (!previous || cosmeticSlots.some((slot) => previous[slot] !== look[slot]))
              this.looks.set(s.player.id, look)
          }
      })
      this.setPatchRate(null)
      this.onMessage('signal', (client, value: unknown) => {
        const s = this.seat(client)
        if (
          !s?.ready ||
          !s.player.cells.size ||
          !isSignal(value) ||
          s.signalAt > this.arena.tick ||
          isPhased(s.player, this.arena.tick)
        )
          return
        s.signalAt = this.arena.tick + ticksFor(net.signalCooldownSeconds)
        const message = {
          owner: s.player.id,
          name: s.name,
          signal: value,
          until: this.arena.tick + ticksFor(net.signalDisplaySeconds),
        }
        for (const peer of this.seats.values())
          if (
            peer.ready &&
            (peer === s || peer.view.visibleOwners.has(s.player.id)) &&
            this.writable(peer)
          )
            peer.link?.send('signal', message)
      })
      if (privateArena)
        this.onMessage('room-control', (client, cmd: unknown) => {
          const host = this.seat(client)
          if (
            !host?.ready ||
            this.hostId !== client.sessionId ||
            !cmd ||
            typeof cmd !== 'object' ||
            !('action' in cmd) ||
            !('id' in cmd)
          )
            return
          if (cmd.action !== 'kick' && cmd.action !== 'ban') return
          const target = [...this.seats.values()].find((s) => s.player.id === cmd.id)
          if (!target || target === host) return
          if (cmd.action === 'ban') {
            if (!target.admission || this.banned.size >= 128) return
            this.banned.add(target.admission.account)
          }
          target.expelled = true
          target.link?.leave(4003)
        })
      this.onMessage('ready', (client, value: unknown) => {
        const s = this.seat(client)
        if (!s || s.ready || value !== ARENA_PROTOCOL) return
        s.ready = true
        s.standingsRevision = -1
        s.blockedSince = undefined
        this.sendFrame(s)
        this.publishStandings()
      })
      if (eventTools && this.privateRules?.frequency !== 'off')
        this.onMessage('event-control', (client, command: unknown) => {
          const seat = this.seat(client)
          if (
            seat?.ready &&
            (isWorldEventKind(command) || command === 'cancel' || command === 'inspect')
          )
            client.send('notice', controlWorldEvent(this.arena, seat.player, command))
        })
      if (botDiagnostics)
        this.onMessage('bot-debug', (client, value: unknown) => {
          const seat = this.seat(client)
          if (seat?.ready && typeof value === 'boolean') seat.debug = value
        })
      this.onMessage('input', (client, value: unknown) => {
        const seat = this.seat(client)
        if (seat?.ready && isInputFrame(value)) this.enqueue(seat, [value])
      })
      this.onMessage('controls', (client, value: unknown) => {
        const seat = this.seat(client)
        if (!seat?.ready) return
        const inputs = unpackControls(value)
        if (!inputs || seat.tokens < inputs.length - 1) return
        seat.tokens -= inputs.length - 1
        this.enqueue(seat, inputs)
      })
      this.onMessage('ping', (client, nonce: unknown) => {
        const seat = this.seat(client)
        if (
          seat?.ready &&
          this.writable(seat) &&
          typeof nonce === 'number' &&
          Number.isSafeInteger(nonce) &&
          nonce >= 0
        )
          client.send('pong', nonce)
      })
      this.onMessage('respawn', (client, v: unknown) => {
        const s = this.seat(client)
        if (!s?.ready || v !== ARENA_PROTOCOL || s.player.diedAt === null) return
        if (this.arena.respawn(s.player.id)) {
          this.protect(s)
          this.beginLife(s)
          s.botCellsEaten = 0
          s.view.baseline = true
          this.spawnCue(s.player)
        } else client.send('notice', 'No clear spawn location. Try again.')
      })
      this.onMessage('*', (client) => {
        this.seat(client)
      })
      this.timers.push(
        every(1000 / simulationConfig.ticksPerSecond, (elapsed) => {
          this.clock.tick()
          this.fixed.advance(elapsed, () => this.step())
        }),
      )
      const period = 1000 / (options.snapshotHz ?? net.snapshotHz)
      // The Colyseus room clock is pumped by simulation callbacks. These timers use wall time.
      this.timers.push(
        every(period, () => {
          const start = options.onSnapshotBatch || ops ? performance.now() : 0
          const bodyRows: BodyRowCache = new WeakMap()
          for (const s of this.seats.values()) if (s.ready && s.link) this.sendFrame(s, bodyRows)
          if (ops || options.onSnapshotBatch) {
            const duration = performance.now() - start
            ops?.snapshots.record(duration)
            options.onSnapshotBatch?.(duration)
          }
        }),
      )
      this.timers.push(
        every(net.standingsMs, () => {
          const now = Date.now()
          for (const s of this.seats.values())
            if (s.admission?.expiresAt !== undefined && s.admission.expiresAt <= now)
              this.releaseAdmission(s)
          this.publishStandings()
        }),
      )
    }
    private enqueue(seat: Seat, inputs: InputFrame[]) {
      for (const input of inputs) {
        if (input.seq <= seat.received) continue
        if (seat.inputs.length >= net.maxInputQueue) {
          // An ordered burst may contain old steering. Preserve action edges and the newest intent.
          const obsolete = seat.inputs.findIndex((i) => !hasInputAction(i))
          if (obsolete < 0) continue
          seat.inputs.splice(obsolete, 1)
        }
        if (input.view !== undefined) {
          if (input.view < seat.earliestView || input.view > seat.lastSentTick) delete input.view
          else seat.earliestView = input.view
        }
        seat.received = input.seq
        seat.inputs.push(input)
      }
    }
    private queuedBytes(s: Seat) {
      const socket = s.link?.ref
      return socket && 'bufferedAmount' in socket && typeof socket.bufferedAmount === 'number'
        ? socket.bufferedAmount
        : undefined
    }
    private writable(s: Seat) {
      if (!s.link) return false
      const queued = this.queuedBytes(s) ?? 0
      if (queued <= net.socketHighWaterBytes) {
        s.blockedSince = undefined
        return true
      }
      const now = performance.now()
      s.blockedSince ??= now
      if (queued > net.socketHardLimitBytes || now - s.blockedSince >= net.maxBlockedMs)
        s.link.leave(4001, 'Slow connection')
      return false
    }
    private sendFrame(seat: Seat, bodyRows?: BodyRowCache) {
      if (!this.writable(seat)) {
        seat.skipped++
        return
      }
      if (!seat.view.baseline && seat.lastSentTick === this.arena.tick) return
      seat.lastSentTick = this.arena.tick
      const frame = seat.view.frame(this.arena, seat.player, seat.ack)
      const now = performance.now()
      frame.sentAt = now
      if (seat.held) frame.heldTicks = seat.held
      if (this.measuredTiming && now - seat.lastTiming >= 1000) {
        const queued = this.queuedBytes(seat)
        frame.timing = {
          ...this.measuredTiming,
          ...(queued === undefined ? {} : { queuedBytes: queued }),
          skipped: seat.skipped,
          ...(seat.skipped > seat.lastReportedSkipped ? { congested: true } : {}),
        }
        seat.lastReportedSkipped = seat.skipped
        seat.lastTiming = now
      }
      if (frame.baseline && eventTools && this.privateRules?.frequency !== 'off')
        frame.eventTools = true
      if (frame.baseline) seat.sentLooks.clear()
      for (const id of seat.sentLooks.keys())
        if (!seat.view.visibleOwners.has(id)) seat.sentLooks.delete(id)
      for (const id of seat.view.visibleOwners) {
        const look = this.looks.get(id)
        if (look && look !== seat.sentLooks.get(id)) {
          if (Object.keys(look).length || seat.sentLooks.has(id))
            (frame.appearances ??= []).push({ id, equipped: look })
          seat.sentLooks.set(id, look)
        }
      }
      if (progression && (frame.baseline || seat.sentProgress !== seat.progress)) {
        frame.progress = seat.progress
        seat.sentProgress = seat.progress
      }
      frame.botCellsEaten = seat.botCellsEaten
      if (frame.baseline && botDiagnostics) frame.botDiagnostics = true
      if (frame.baseline && this.privateRules) this.sendRoomInfo(seat)
      seat.link?.send('frame', encodeArenaFrame(frame, bodyRows, seat.delta))
    }
    private sendRoomInfo(s: Seat) {
      if (this.privateRules && s.link)
        s.link.send('room-info', {
          code: this.privateRules.code,
          name: this.privateRules.name,
          host: this.hostId === s.link.sessionId,
          ...(this.hostId === s.link.sessionId
            ? {
                members: [...this.seats.values()]
                  .filter((p) => p !== s)
                  .map((p) => ({ id: p.player.id, name: p.name, canBan: !!p.admission })),
              }
            : {}),
        })
    }
    private observe(cameraX: number, cameraY: number, follow: number) {
      const arena = this.arena,
        size = arenaConfig.size
      const player = arena.players.get(follow)
      const center =
        player?.cells.size && !isHidden(player, arena.tick) ? groupCenter(player) : null
      const clamp = (n: number) => (Number.isFinite(n) ? Math.min(size, Math.max(0, n)) : size / 2)
      const x = clamp(center?.x ?? cameraX),
        y = clamp(center?.y ?? cameraY)
      const cells: ObserverView['cells'] = [],
        field: ObserverView['field'] = []
      for (const e of arena.index.query(x - 850, y - 550, x + 850, y + 550)) {
        if (e.kind === 'cell') {
          const owner = arena.players.get(e.owner)
          if (cells.length < 240 && !isHidden(owner, arena.tick))
            cells.push({
              id: e.id,
              owner: e.owner,
              x: e.x,
              y: e.y,
              r: e.radius,
              species: owner?.species ?? null,
            })
        } else if (field.length < 160)
          field.push({ id: e.id, kind: e.kind, x: e.x, y: e.y, r: e.radius })
      }
      const roster = (this.lastStandings?.rows ?? [])
        .filter((r) => !isHidden(arena.players.get(r.id), arena.tick))
        .map((r) => ({ id: r.id, name: r.name, mass: r.mass }))
      return { name: this.privateRules!.name, size, tick: arena.tick, x, y, cells, field, roster }
    }
    private refreshHost() {
      const host = this.hostId && this.seats.get(this.hostId)
      if (host && host.ready) this.sendRoomInfo(host)
    }
    override onDispose() {
      for (const cancel of this.timers) cancel()
      this.unsubscribe?.()
      lobby.remove(this.roomId)
    }
    private seat(client: Client) {
      const s = this.seats.get(client.sessionId)
      if (!s || s.link !== client) return
      const now = performance.now()
      s.tokens = Math.min(net.maxInputRate, s.tokens + ((now - s.refill) * net.maxInputRate) / 1000)
      s.refill = now
      if (s.tokens < 1) return
      s.tokens--
      return s
    }
    private step() {
      const start = performance.now()
      this.commands.clear()
      for (const s of this.seats.values()) {
        // Retire movement already simulated while waiting for the next ordered batch.
        let heldSteering = s.steering
        let head = s.inputs[0]
        while (
          s.held > 0 &&
          head &&
          head.seq === s.ack + 1 &&
          creditsHeldInput(heldSteering, head, s.inputs[1])
        ) {
          heldSteering = head.steering
          s.ack = head.seq
          s.held--
          s.lastTick = this.arena.tick
          s.inputs.shift()
          head = s.inputs[0]
        }
        const input = s.inputs.shift()
        if (input) {
          s.held = 0
          s.ack = input.seq
          s.steering = input.steering
          s.lastTick = this.arena.tick
          this.commands.set(s.player.id, input)
        } else if (s.link && this.arena.tick - s.lastTick < ticksFor(net.inputTimeoutSeconds)) {
          this.commands.set(s.player.id, { steering: s.steering })
          if (s.ack) s.held++
        }
      }
      if (this.seats.size) {
        const born = this.bots.control(
          [...this.seats.values()].map((s) => s.player),
          this.commands,
        )
        if (born) this.spawnCue(born)
      }
      this.arena.step(this.commands)
      this.hunts.advance(this.arena, this.seats.values())
      this.hunts.revenge(this.arena, this.seats.values())
      for (const e of this.arena.events)
        if (
          e.kind === 'consume' &&
          e.victimOwner !== undefined &&
          this.bots.members.has(e.victimOwner)
        ) {
          for (const seat of this.seats.values())
            if (seat.player.id === e.owner) seat.botCellsEaten++
        }
      for (const s of this.seats.values()) {
        if (s.life && !s.life.finished) {
          if (s.ready)
            s.life.observe(this.arena, s.player, (id) => {
              if (this.bots.members.has(id)) return 'bot'
              for (const victim of this.seats.values()) {
                if (victim.player.id === id && victim.admission?.account === s.admission?.account)
                  return 'same-account'
              }
              return 'human'
            })
          if (s.player.diedAt !== null) this.finishLife(s)
        }
        if (s.ready) {
          s.view.collect(this.arena, s.player, this.arena.events, s.ack)
          const failure = this.arena.actionFailures.get(s.player.id)
          if (failure && this.writable(s)) s.link?.send('notice', failure)
        }
      }
      const duration = performance.now() - start
      this.timingTicks++
      this.timingMs += duration
      const elapsed = performance.now() - this.timingStart
      if (elapsed >= 1000) {
        this.measuredTiming = {
          tickHz: (1000 * this.timingTicks) / elapsed,
          tickMs: this.timingMs / this.timingTicks,
        }
        this.timingStart += elapsed
        this.timingTicks = 0
        this.timingMs = 0
      }
      ops?.ticks.record(duration)
      options.onTick?.(duration, this.arena)
    }
    private beginLife(s: Seat) {
      if (!s.admission) return
      s.life = new ArenaLife(
        s.admission.account,
        this.eventCredits,
        (role) => {
          if (this.writable(s))
            s.link?.send(
              'notice',
              role === 'revenge'
                ? 'Revenge recorded'
                : role === 'bounty-survive'
                  ? 'Bounty survived'
                  : 'Bounty target defeated',
            )
        },
        privateArena ? 'private' : 'public',
      )
      s.progress = privateArena ? 'practice' : 'tracking'
    }
    private finishLife(s: Seat) {
      const life = s.life,
        receipt = life?.finish(s.player)
      if (!receipt || !progression) return
      if (!privateArena) s.progress = 'pending'
      progression.outbox.enqueue(receipt, () => {
        if (s.life === life && !privateArena) s.progress = 'saved'
      })
    }
    private releaseAdmission(s: Seat) {
      this.finishLife(s)
      delete s.admission
      delete s.life
      s.progress = privateArena ? 'practice' : 'unavailable'
      this.looks.set(s.player.id, {})
      if (this.privateRules?.group || this.banned.size) {
        s.expelled = true
        s.link?.leave(4003)
      }
    }
    private spawnCenter() {
      for (const s of this.seats.values()) if (s.player.cells.size) return groupCenter(s.player)
      return { x: arenaConfig.size / 2, y: arenaConfig.size / 2 }
    }
    private protect(s: Seat) {
      shieldSpawn(
        this.arena,
        s.player,
        this.privateRules?.protectionSeconds ?? options.protectionSeconds ?? net.protectionSeconds,
      )
      s.inputs.length = 0
      s.steering = idleInput.steering
      s.held = 0
      s.ack = s.received
      s.earliestView = this.arena.tick
    }
    private spawnCue(player: Player) {
      const [cell] = player.cells
      if (!cell) return
      const cue = {
        kind: 'spawn' as const,
        owner: player.id,
        cellId: cell.id,
        x: cell.x,
        y: cell.y,
        fromX: cell.x,
        fromY: cell.y,
        radius: cell.radius,
      }
      for (const peer of this.seats.values()) peer.view.collect(this.arena, peer.player, [cue])
    }
    override async onJoin(
      client: Client,
      join: { nickname?: string; ticket?: string; credential?: string },
    ) {
      const admission = join.credential ? await progression?.repo.admit(join.credential) : undefined
      if (join.credential && !admission) {
        refused('guest_ticket')
        throw new Error('Invalid guest credential.')
      }
      if (
        this.privateRules?.group &&
        (!admission || !(await lobby.partyEligible?.(this.privateRules.group, admission.account)))
      )
        throw new Error('Party admission unavailable.')
      const grant = privateArena
        ? lobby.admit(join.ticket, this.roomId, admission?.account)
        : undefined
      if (privateArena && this.banned.size && (!admission || this.banned.has(admission.account)))
        throw new Error('Room admission unavailable.')
      if (privateArena && !grant) throw new Error('Invalid or expired room admission.')
      const point = this.arena.findSpawn(this.spawnCenter(), net.nearSpawnRange)
      if (!point) throw new Error('Arena has no clear spawn location.')
      const player = this.arena.addPlayer(point)
      const s: Seat = {
        ...(admission ? { admission } : {}),
        sentLooks: new Map(),
        progress: privateArena ? 'practice' : 'unavailable',
        player,
        name: guestName(join.nickname, player.id),
        link: client,
        signalAt: 0,
        ready: false,
        debug: false,
        botCellsEaten: 0,
        view: new InterestView(options.graceSeconds),
        inputs: [],
        received: 0,
        ack: 0,
        lastTick: this.arena.tick,
        held: 0,
        delta: new FrameDelta(),
        lastTiming: -Infinity,
        skipped: 0,
        lastReportedSkipped: 0,
        blockedSince: undefined,
        standingsRevision: -1,
        lastSentTick: -1,
        earliestView: this.arena.tick,
        steering: idleInput.steering,
        tokens: net.maxInputRate,
        refill: performance.now(),
      }
      if (grant?.host) this.hostId = client.sessionId
      this.seats.set(client.sessionId, s)
      if (privateArena) this.refreshHost()
      if (ops) ops.counts.joins++
      if (admission) this.looks.set(player.id, admission.appearance)
      this.beginLife(s)
      this.protect(s)
      this.spawnCue(s.player)
    }
    private publishStandings() {
      const seats = [...this.seats.values()]
      const bounty = this.hunts.publicState(this.arena)
      const standings: RoomStandings = {
        ...(bounty ? { bounty } : {}),
        connected: seats.filter((s) => s.link).length,
        bots: this.bots.living,
        rows: seats
          .filter((s) => s.player.cells.size)
          .map((s) => ({
            id: s.player.id,
            name: s.name,
            mass: rankingMass(groupCenter(s.player).mass),
          }))
          .concat(this.bots.rankings())
          .sort((a, b) => b.mass - a.mass || a.id - b.id),
      }
      const old = this.lastStandings
      if (
        !old ||
        old.connected !== standings.connected ||
        old.bots !== standings.bots ||
        old.bounty?.owner !== bounty?.owner ||
        old.bounty?.until !== bounty?.until ||
        old.bounty?.x !== bounty?.x ||
        old.bounty?.y !== bounty?.y ||
        old.rows.length !== standings.rows.length ||
        standings.rows.some((r, i) => {
          const p = old.rows[i]!
          return p.id !== r.id || p.mass !== r.mass || p.name !== r.name || p.bot !== r.bot
        })
      ) {
        this.lastStandings = standings
        this.standingsRevision++
      }
      for (const seat of seats)
        if (seat.ready && this.writable(seat)) {
          if (seat.standingsRevision !== this.standingsRevision) {
            seat.link?.send('standings', standings)
            seat.standingsRevision = this.standingsRevision
          }
          if (seat.debug)
            seat.link?.send('bot-debug', this.bots.observations(seat.view.visibleOwners))
        }
    }
    override async onLeave(client: Client, consented: boolean) {
      const s = this.seats.get(client.sessionId)
      if (!s || s.link !== client) return
      const firstEvent = this.arena.events.length
      this.arena.cancelAbility(s.player)
      const effects = this.arena.events.slice(firstEvent)
      for (const peer of this.seats.values())
        if (peer !== s && peer.ready) peer.view.collect(this.arena, peer.player, effects)
      this.hunts.depart(s.player.id, this.arena.tick)
      s.held = 0
      s.link = null
      s.ready = false
      s.debug = false
      s.steering = idleInput.steering
      s.inputs.length = 0
      if (!consented && !s.expelled) {
        if (ops) ops.counts.reconnectWindows++
        try {
          const next = await this.allowReconnection(
            client,
            options.graceSeconds ?? net.graceSeconds,
          )
          if (s.expelled || (s.admission && this.banned.has(s.admission.account))) {
            next.leave(4003)
            throw new Error('Room admission unavailable.')
          }
          if (ops) ops.counts.reconnected++
          s.link = next
          s.earliestView = this.arena.tick
          s.view = new InterestView(options.graceSeconds)
          s.ack = s.received
          s.tokens = net.maxInputRate
          return
        } catch {
          if (ops) ops.counts.expired++
        }
      }
      this.finishLife(s)
      this.looks.delete(s.player.id)
      this.arena.removePlayer(s.player.id)
      this.seats.delete(client.sessionId)
      if (privateArena) this.refreshHost()
      if (this.hostId === client.sessionId) {
        this.hostId = this.seats.keys().next().value
        for (const peer of this.seats.values()) if (peer.ready) this.sendRoomInfo(peer)
      }
      this.publishStandings()
    }
  }
}
