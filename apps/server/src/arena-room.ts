import { randomInt } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { Room, type Client } from '@colyseus/core'
import { arenaConfig, networkConfig as net, simulationConfig } from '@mutant-io/game-config'
import {
  Arena,
  FixedStepClock,
  groupCenter,
  idleInput,
  ticksFor,
  type Player,
  type PlayerInput,
} from '@mutant-io/simulation'
import {
  ARENA_PROTOCOL,
  guestName,
  isInputFrame,
  validJoin,
  type InputFrame,
  type RoomStandings,
} from '@mutant-io/shared'
import { InterestView } from './room-snapshot.js'

export interface ArenaRoomOptions {
  capacity?: number
  graceSeconds?: number
  protectionSeconds?: number
  snapshotHz?: number
  createWorld?: () => Arena
  onTick?: (durationMs: number, world: Arena) => void
}
function publicWorld() {
  const arena = new Arena(randomInt(0x100000000))
  while (arena.foodCount < arena.foodTarget) arena.addFood()
  for (let i = 0; i < arenaConfig.hazardCount; i++) arena.addHazard(arena.randomPoint())
  return arena
}
interface Seat {
  player: Player
  name: string
  link: Client | null
  ready: boolean
  view: InterestView
  inputs: InputFrame[]
  received: number
  ack: number
  lastTick: number
  steering: PlayerInput['steering']
  tokens: number
  refill: number
}
export function arenaRoom(options: ArenaRoomOptions): new () => Room {
  return class PublicArena extends Room {
    private arena!: Arena
    private fixed = new FixedStepClock()
    private seats = new Map<string, Seat>()
    private commands = new Map<number, PlayerInput>()
    private standingsElapsed = 0
    static override async onAuth(_token: string, options: unknown) {
      return validJoin(options)
    }
    override onCreate() {
      this.arena = options.createWorld?.() ?? publicWorld()
      this.maxClients = options.capacity ?? net.capacity
      this.setPatchRate(null)
      this.onMessage('ready', (client, value: unknown) => {
        const s = this.seat(client)
        if (!s || s.ready || value !== ARENA_PROTOCOL) return
        s.ready = true
        client.send('frame', s.view.frame(this.arena, s.player, s.ack))
        this.publishStandings()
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
        if (this.arena.respawn(s.player.id, this.spawnCenter(), net.nearSpawnRange)) {
          this.protect(s)
          s.view.baseline = true
          this.spawnCue(s)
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
        for (const s of this.seats.values())
          if (s.ready && s.link) s.link.send('frame', s.view.frame(this.arena, s.player, s.ack))
        this.standingsElapsed += period
        if (this.standingsElapsed >= net.standingsMs) {
          this.standingsElapsed = 0
          this.publishStandings()
        }
      }, period)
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
      this.arena.step(this.commands)
      for (const s of this.seats.values()) if (s.ready) s.view.collect(s.player, this.arena.events)
      options.onTick?.(performance.now() - start, this.arena)
    }
    private spawnCenter() {
      for (const s of this.seats.values()) if (s.player.cells.size) return groupCenter(s.player)
      return { x: arenaConfig.size / 2, y: arenaConfig.size / 2 }
    }
    private protect(s: Seat) {
      s.player.protectedUntil =
        this.arena.tick + ticksFor(options.protectionSeconds ?? net.protectionSeconds)
      s.inputs.length = 0
      s.steering = idleInput.steering
      s.ack = s.received
    }
    private spawnCue(s: Seat) {
      const [cell] = s.player.cells
      if (!cell) return
      const cue = {
        kind: 'spawn' as const,
        owner: s.player.id,
        cellId: cell.id,
        x: cell.x,
        y: cell.y,
        fromX: cell.x,
        fromY: cell.y,
        radius: cell.radius,
      }
      for (const peer of this.seats.values()) peer.view.collect(peer.player, [cue])
    }
    override onJoin(client: Client, join: { nickname?: string }) {
      const point = this.arena.findSpawn(this.spawnCenter(), net.nearSpawnRange)
      if (!point) throw new Error('Arena has no clear spawn location.')
      const player = this.arena.addPlayer(point)
      const s: Seat = {
        player,
        name: guestName(join.nickname, player.id),
        link: client,
        ready: false,
        view: new InterestView(options.graceSeconds),
        inputs: [],
        received: 0,
        ack: 0,
        lastTick: this.arena.tick,
        steering: idleInput.steering,
        tokens: net.maxInputRate,
        refill: performance.now(),
      }
      this.seats.set(client.sessionId, s)
      this.protect(s)
      this.spawnCue(s)
    }
    private publishStandings() {
      const seats = [...this.seats.values()]
      const standings: RoomStandings = {
        connected: seats.filter((s) => s.link).length,
        rows: seats
          .filter((s) => s.player.cells.size)
          .map((s) => ({
            id: s.player.id,
            name: s.name,
            mass: Math.round(groupCenter(s.player).mass * 100) / 100,
          }))
          .sort((a, b) => b.mass - a.mass || a.id - b.id),
      }
      for (const s of seats) if (s.ready) s.link?.send('standings', standings)
    }
    override async onLeave(client: Client, consented: boolean) {
      const s = this.seats.get(client.sessionId)
      if (!s || s.link !== client) return
      s.link = null
      s.ready = false
      s.steering = idleInput.steering
      s.inputs.length = 0
      if (!consented) {
        try {
          const next = await this.allowReconnection(
            client,
            options.graceSeconds ?? net.graceSeconds,
          )
          s.link = next
          s.view = new InterestView(options.graceSeconds)
          s.ack = s.received
          s.tokens = net.maxInputRate
          return
        } catch {
          /* Grace expired or the room shut down. */
        }
      }
      this.arena.removePlayer(s.player.id)
      this.seats.delete(client.sessionId)
      this.publishStandings()
    }
  }
}
