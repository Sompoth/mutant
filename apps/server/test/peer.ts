import type { Appearance } from '@mutant-io/game-config'
import type { ClanMark, SaveStatus, SeasonEventNotice } from '@mutant-io/shared'
import { Client, type Room } from 'colyseus.js'
import {
  ARENA_PROTOCOL,
  PRIVATE_ARENA,
  defaultPrivateSettings,
  decodeArenaFrame,
  packControls,
  type ArenaWireFrame,
  ARENA_ROOM,
  type ArenaSnapshot,
  type RoomStandings,
  type MatchState,
  type TeamView,
  type TeamUpdate,
  mergeTeamView,
  type TeamCall,
  type PrivateRoomInfo,
} from '@mutant-io/shared'
import { type ArenaEvent, type Entity, type PlayerInput } from '@mutant-io/simulation'

/** Independent SDK subscriber used by transport integration tests and the headless workload. */
export class ArenaPeer {
  readonly bodies = new Map<number, Entity>()
  readonly events: ArenaEvent[] = []
  readonly looks = new Map<number, Appearance>()
  readonly clans = new Map<number, ClanMark | undefined>()
  /** Cell mass limits the host sent to this owner as a scout. */
  readonly limits = new Map<number, number>()
  scout = false
  team: TeamView | undefined
  readonly calls: TeamCall[] = []
  match: MatchState | undefined
  progress: SaveStatus | undefined
  readonly notices: string[] = []
  frame: ArenaSnapshot | undefined
  standings: RoomStandings = { connected: 0, rows: [] }
  frames = 0
  private readonly visibleOwners = new Set<number>()
  private seq = 0
  privateInfo: PrivateRoomInfo | undefined
  /** Every seasonal notice this connection received, in order. */
  readonly seasonEvents: (SeasonEventNotice | null)[] = []
  constructor(readonly room: Room) {
    room.onMessage('season-event', (notice: SeasonEventNotice | null) => {
      this.seasonEvents.push(notice)
    })
    room.onMessage('team-view', (state: TeamUpdate) => {
      this.team = mergeTeamView(this.team, state)
    })
    room.onMessage('team-call', (call: TeamCall) => {
      this.calls.push(call)
    })
    room.onMessage('match-state', (state: MatchState) => {
      this.match = state
    })
    room.onMessage('room-info', (value: PrivateRoomInfo) => {
      this.privateInfo = value
    })
    room.onMessage('frame', (wire: ArenaWireFrame) => {
      if (wire.v !== ARENA_PROTOCOL) return
      const frame = decodeArenaFrame(wire, this.frame)
      if (frame.baseline) {
        this.bodies.clear()
        this.looks.clear()
        this.clans.clear()
        this.limits.clear()
        this.scout = frame.scout === true
        this.seq = frame.ack
      }
      for (const [id, limit] of frame.limits ?? []) this.limits.set(id, limit)
      for (const id of frame.removed) this.bodies.delete(id)
      this.visibleOwners.clear()
      for (const body of frame.bodies) {
        this.bodies.set(body.id, body)
      }
      for (const [id, x, y] of frame.movedFood ?? []) {
        const food = this.bodies.get(id)
        if (food?.kind === 'food') this.bodies.set(id, { ...food, x, y, movedAt: frame.tick })
      }
      if (frame.appearances || this.looks.size) {
        for (const body of this.bodies.values())
          if (body.kind === 'cell') this.visibleOwners.add(body.owner)
        for (const look of frame.appearances ?? []) {
          this.looks.set(look.id, look.equipped)
          this.clans.set(look.id, look.clan)
        }
        for (const id of this.looks.keys())
          if (!this.visibleOwners.has(id)) {
            this.looks.delete(id)
            this.clans.delete(id)
          }
      }
      if (frame.progress) this.progress = frame.progress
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
  static async join(endpoint: string, nickname: string, roomId?: string, credential?: string) {
    const client = new Client(endpoint),
      options = { v: ARENA_PROTOCOL, nickname, ...(credential ? { credential } : {}) }
    return new ArenaPeer(
      roomId
        ? await client.joinById(roomId, options)
        : await client.joinOrCreate(ARENA_ROOM, options),
    )
  }
  static async privateWithBots(
    endpoint: string,
    nickname: string,
    capacity: number,
    credential?: string,
  ) {
    const res = await fetch(endpoint.replace(/^ws/, 'http') + '/lobby/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...defaultPrivateSettings, capacity, bots: true }),
    })
    if (!res.ok) throw Error('Private bot fixture reservation failed: ' + res.status)
    const { ticket } = (await res.json()) as { ticket: string }
    return new ArenaPeer(
      await new Client(endpoint).create(PRIVATE_ARENA, {
        v: ARENA_PROTOCOL,
        nickname,
        ticket,
        credential,
      }),
    )
  }
  async invite(endpoint: string, nickname: string, credential?: string) {
    if (!this.privateInfo?.code) throw Error('The host has not received its private invitation')
    const response = await fetch(
      endpoint.replace(/^ws/, 'http') + '/lobby/invite/' + this.privateInfo.code,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: '' }),
      },
    )
    if (!response.ok) throw Error('Private bot fixture invitation failed: ' + response.status)
    const { roomId, ticket } = (await response.json()) as { roomId: string; ticket: string }
    return new ArenaPeer(
      await new Client(endpoint).joinById(roomId, {
        v: ARENA_PROTOCOL,
        nickname,
        ticket,
        credential,
      }),
    )
  }
  static async reconnect(endpoint: string, token: string) {
    return new ArenaPeer(await new Client(endpoint).reconnect(token))
  }
  input(input: PlayerInput) {
    const frame = { v: ARENA_PROTOCOL, seq: ++this.seq, ...input }
    if (this.match?.maxRounds && this.match.maxRounds > 1)
      this.room.send('duel-controls', [this.match.round, packControls([frame])])
    else if (this.match?.mode === 'team-wars')
      this.room.send('wave-controls', [this.frame!.self.bornAt, packControls([frame])])
    else this.room.send('input', frame)
    return this.seq
  }
  visible(owner: number) {
    for (const body of this.bodies.values())
      if (body.kind === 'cell' && body.owner === owner) return true
    return false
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
