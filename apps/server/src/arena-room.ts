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
  idleInput,
  isPhased,
  ticksFor,
  type Player,
  type PlayerInput,
} from '@mutant-io/simulation'
import {
  ARENA_PROTOCOL,
  guestName,
  isInputFrame,
  validJoin,
  isSignal,
  type EventFrequency,
  encodeArenaFrame,
  type CellRowCache,
  type InputFrame,
  type RoomStandings,
} from '@mutant-io/shared'
import { LobbyDirectory } from './lobby.js'
import { InterestView } from './room-snapshot.js'
import { BotPopulation, shieldSpawn } from './bots/population.js'

export interface ArenaRoomOptions {
  capacity?: number
  maxRooms?: number
  operations?: Operations
  populationTarget?: number
  botDifficulty?: BotDifficulty
  botDiagnostics?: boolean
  eventTools?: boolean
  graceSeconds?: number
  protectionSeconds?: number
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
  steering: PlayerInput['steering']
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
    private eventCredits = new EventCredits()
    private looks = new Map<number, Appearance>()
    private unsubscribe: (() => void) | undefined
    private fixed = new FixedStepClock()
    private seats = new Map<string, Seat>()
    private commands = new Map<number, PlayerInput>()
    private standingsElapsed = 0
    private privateRules?: ReturnType<LobbyDirectory['claimCreation']>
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
      }
      this.arena = options.createWorld?.() ?? publicWorld(undefined, this.privateRules?.frequency)
      this.maxClients = this.privateRules?.capacity ?? options.capacity ?? net.capacity
      this.bots = new BotPopulation(
        this.arena,
        this.privateRules?.bots === false
          ? 0
          : Math.min(this.maxClients, options.populationTarget ?? botConfig.targetPopulation),
        options.botDifficulty ?? botConfig.defaultDifficulty,
        options.protectionSeconds,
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
      )
      // Register the allocation before the first await so concurrent creations share one room limit.
      if (privateArena) await this.setPrivate(true)
      this.unsubscribe = progression?.subscribe((account, appearance) => {
        for (const s of this.seats.values())
          if (s.admission?.account === account) {
            if (appearance) s.admission.appearance = appearance
            else {
              this.finishLife(s)
              delete s.admission
              delete s.life
              s.progress = privateArena ? 'practice' : 'unavailable'
            }
            this.looks.set(s.player.id, appearance ?? {})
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
          if (peer.ready && (peer === s || peer.view.visibleOwners.has(s.player.id)))
            peer.link?.send('signal', message)
      })
      this.onMessage('ready', (client, value: unknown) => {
        const s = this.seat(client)
        if (!s || s.ready || value !== ARENA_PROTOCOL) return
        s.ready = true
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
        const s = this.seat(client)
        if (
          !s?.ready ||
          !isInputFrame(value) ||
          value.seq <= s.received ||
          s.inputs.length >= net.maxInputQueue
        )
          return
        s.received = value.seq
        s.inputs.push(value)
      })
      this.onMessage('ping', (client, nonce: unknown) => {
        if (
          this.seat(client)?.ready &&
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
      this.setSimulationInterval(
        (elapsed) => this.fixed.advance(elapsed, () => this.step()),
        1000 / simulationConfig.ticksPerSecond,
      )
      const period = 1000 / (options.snapshotHz ?? net.snapshotHz)
      this.clock.setInterval(() => {
        const start = options.onSnapshotBatch || ops ? performance.now() : 0
        const cellRows: CellRowCache = new WeakMap()
        for (const s of this.seats.values()) if (s.ready && s.link) this.sendFrame(s, cellRows)
        this.standingsElapsed += period
        if (this.standingsElapsed >= net.standingsMs) {
          this.standingsElapsed = 0
          this.publishStandings()
        }
        if (ops || options.onSnapshotBatch) {
          const duration = performance.now() - start
          ops?.snapshots.record(duration)
          options.onSnapshotBatch?.(duration)
        }
      }, period)
    }
    private sendFrame(seat: Seat, cellRows?: CellRowCache) {
      const frame = seat.view.frame(this.arena, seat.player, seat.ack)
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
      seat.link?.send('frame', encodeArenaFrame(frame, cellRows))
    }
    private sendRoomInfo(s: Seat) {
      if (this.privateRules && s.link)
        s.link.send('room-info', {
          code: this.privateRules.code,
          name: this.privateRules.name,
          host: this.hostId === s.link.sessionId,
        })
    }
    override onDispose() {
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
        const input = s.inputs.shift()
        if (input) {
          s.ack = input.seq
          s.steering = input.steering
          s.lastTick = this.arena.tick
          this.commands.set(s.player.id, input)
        } else if (s.link && this.arena.tick - s.lastTick < ticksFor(net.inputTimeoutSeconds))
          this.commands.set(s.player.id, { steering: s.steering })
      }
      if (this.seats.size) {
        const born = this.bots.control(
          [...this.seats.values()].map((s) => s.player),
          this.commands,
        )
        if (born) this.spawnCue(born)
      }
      this.arena.step(this.commands)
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
          s.view.collect(this.arena, s.player, this.arena.events)
          const failure = this.arena.actionFailures.get(s.player.id)
          if (failure) s.link?.send('notice', failure)
        }
      }
      const duration = performance.now() - start
      ops?.ticks.record(duration)
      options.onTick?.(duration, this.arena)
    }
    private beginLife(s: Seat) {
      if (!s.admission || privateArena) return
      s.life = new ArenaLife(s.admission.account, this.eventCredits)
      s.progress = 'tracking'
    }
    private finishLife(s: Seat) {
      const life = s.life,
        receipt = life?.finish(s.player)
      if (!receipt || !progression) return
      s.progress = 'pending'
      progression.outbox.enqueue(receipt, () => {
        if (s.life === life) s.progress = 'saved'
      })
    }
    private spawnCenter() {
      for (const s of this.seats.values()) if (s.player.cells.size) return groupCenter(s.player)
      return { x: arenaConfig.size / 2, y: arenaConfig.size / 2 }
    }
    private protect(s: Seat) {
      shieldSpawn(this.arena, s.player, options.protectionSeconds ?? net.protectionSeconds)
      s.inputs.length = 0
      s.steering = idleInput.steering
      s.ack = s.received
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
      const grant = privateArena ? lobby.admit(join.ticket, this.roomId) : undefined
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
        steering: idleInput.steering,
        tokens: net.maxInputRate,
        refill: performance.now(),
      }
      if (grant?.host) this.hostId = client.sessionId
      this.seats.set(client.sessionId, s)
      if (ops) ops.counts.joins++
      if (admission) this.looks.set(player.id, admission.appearance)
      this.beginLife(s)
      this.protect(s)
      this.spawnCue(s.player)
    }
    private publishStandings() {
      const seats = [...this.seats.values()]
      const standings: RoomStandings = {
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
      for (const seat of seats)
        if (seat.ready) {
          seat.link?.send('standings', standings)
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
      s.link = null
      s.ready = false
      s.debug = false
      s.steering = idleInput.steering
      s.inputs.length = 0
      if (!consented) {
        if (ops) ops.counts.reconnectWindows++
        try {
          const next = await this.allowReconnection(
            client,
            options.graceSeconds ?? net.graceSeconds,
          )
          if (ops) ops.counts.reconnected++
          s.link = next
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
      if (this.hostId === client.sessionId) {
        this.hostId = this.seats.keys().next().value
        for (const peer of this.seats.values()) if (peer.ready) this.sendRoomInfo(peer)
      }
      this.publishStandings()
    }
  }
}
