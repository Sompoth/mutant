import { Client, type Room } from 'colyseus.js'
import {
  ARENA_PROTOCOL,
  ARENA_ROOM,
  type ArenaSnapshot,
  type RoomStandings,
} from '@mutant-io/shared'
import { type ArenaEvent, type Entity, type PlayerInput } from '@mutant-io/simulation'

/** Independent SDK subscriber used by transport integration tests and the headless workload. */
export class ArenaPeer {
  readonly bodies = new Map<number, Entity>()
  readonly events: ArenaEvent[] = []
  readonly notices: string[] = []
  frame: ArenaSnapshot | undefined
  standings: RoomStandings = { connected: 0, rows: [] }
  frames = 0
  private seq = 0
  private constructor(readonly room: Room) {
    room.onMessage('frame', (frame: ArenaSnapshot) => {
      if (frame.baseline) {
        this.bodies.clear()
        this.seq = frame.ack
      }
      for (const id of frame.removed) this.bodies.delete(id)
      for (const body of frame.bodies) this.bodies.set(body.id, body)
      for (const [id, x, y] of frame.movedFood ?? []) {
        const food = this.bodies.get(id)
        if (food?.kind === 'food') this.bodies.set(id, { ...food, x, y, movedAt: frame.tick })
      }
      this.events.push(...frame.events)
      if (this.events.length > 128) this.events.splice(0, this.events.length - 128)
      this.frames++
      this.frame = frame
    })
    room.onMessage('notice', (message: string) => this.notices.push(message))
    room.onMessage('standings', (value: RoomStandings) => {
      this.standings = value
    })
    room.send('ready', ARENA_PROTOCOL)
  }
  static async join(endpoint: string, nickname: string, roomId?: string) {
    const client = new Client(endpoint),
      options = { v: ARENA_PROTOCOL, nickname }
    return new ArenaPeer(
      roomId
        ? await client.joinById(roomId, options)
        : await client.joinOrCreate(ARENA_ROOM, options),
    )
  }
  static async reconnect(endpoint: string, token: string) {
    return new ArenaPeer(await new Client(endpoint).reconnect(token))
  }
  input(input: PlayerInput) {
    this.room.send('input', { v: ARENA_PROTOCOL, seq: ++this.seq, ...input })
    return this.seq
  }
  respawn() {
    this.room.send('respawn', ARENA_PROTOCOL)
  }
  interrupt() {
    const closed = new Promise<void>((resolve) => this.room.onLeave.once(() => resolve()))
    this.room.connection.close(4001)
    return closed
  }
  leave() {
    return this.room.connection.isOpen ? this.room.leave() : Promise.resolve(0)
  }
}
