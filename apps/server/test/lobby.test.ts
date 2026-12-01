import { Client } from 'colyseus.js'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  ARENA_PROTOCOL,
  PRIVATE_ARENA,
  defaultPrivateSettings,
  type ArenaSignal,
  type PrivateRoomInfo,
  type DirectoryView,
} from '@mutant-io/shared'
import { Arena } from '@mutant-io/simulation'
import { createGameServer } from '../src/server.js'
import { ArenaPeer } from './peer.js'
describe('room directory and private admission', () => {
  const world = new Arena(51, 0)
  const { multiplayer, httpServer } = createGameServer({
    handleSignals: false,
    arena: { createWorld: () => world, populationTarget: 0, graceSeconds: 1 },
  })
  let origin: string
  const post = (route: string, body: unknown) =>
    fetch(origin + '/lobby/' + route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  const listing = () =>
    fetch(origin + '/lobby/rooms').then((r) => r.json() as Promise<DirectoryView>)
  beforeAll(async () => {
    await multiplayer.listen(0, '127.0.0.1')
    const address = httpServer.address()
    if (!address || typeof address === 'string') throw Error('Missing listener')
    origin = 'http://127.0.0.1:' + address.port
  })
  afterAll(() => multiplayer.gracefullyShutdown(false))
  it('reports actual public seats and removes expired rooms', async () => {
    const peer = await ArenaPeer.join(origin, 'Scout')
    try {
      await vi.waitFor(async () =>
        expect((await listing()).rooms).toContainEqual(
          expect.objectContaining({ id: peer.room.roomId, humans: 1, bots: 0, full: false }),
        ),
      )
    } finally {
      await peer.leave()
    }
    await vi.waitFor(async () => expect((await listing()).rooms).toHaveLength(0))
  })
  it('rejects unsupported settings and unknown invitations', async () => {
    for (const extra of [
      { host: true },
      { capacity: 1 },
      { capacity: 51 },
      { bots: 4 },
      { frequency: 'daily' },
      { password: 'x'.repeat(65) },
    ]) {
      expect((await post('rooms', { ...defaultPrivateSettings, ...extra })).status).toBe(400)
    }
    expect((await post('invite/ABC234', { password: '' })).status).toBe(404)
  })
  it('binds creation and one-use admissions to the room, filters and limits messages', async () => {
    const sdk = new Client(origin),
      join = { v: ARENA_PROTOCOL, nickname: 'Owner' }
    await expect(sdk.create(PRIVATE_ARENA, { ...join, host: true })).rejects.toThrow()
    const { ticket } = (await (
      await post('rooms', { ...defaultPrivateSettings, password: 'nebula', bots: false })
    ).json()) as { ticket: string }
    const owner = await sdk.create(PRIVATE_ARENA, { ...join, ticket })
    let info: PrivateRoomInfo | undefined
    const signals: ArenaSignal[] = []
    owner.onMessage('*', () => {})
    owner.onMessage('room-info', (value: PrivateRoomInfo) => {
      info = value
    })
    owner.send('ready', ARENA_PROTOCOL)
    try {
      await vi.waitFor(() => expect(info?.host).toBe(true))
      expect((await listing()).rooms).toHaveLength(0)
      await expect(sdk.joinById(owner.roomId, { ...join, ticket })).rejects.toThrow()
      await expect(
        sdk.joinById(owner.roomId, { ...join, host: true, code: info!.code }),
      ).rejects.toThrow()
      const path = 'invite/' + info!.code
      expect((await post(path, { password: 'wrong' })).status).toBe(403)
      const visitor = (await (await post(path, { password: 'nebula' })).json()) as {
        ticket: string
        roomId: string
      }
      const peer = await sdk.joinById(visitor.roomId, {
        ...join,
        nickname: 'Friend',
        ticket: visitor.ticket,
      })
      peer.onMessage('*', () => {})
      peer.onMessage('signal', (s: ArenaSignal) => signals.push(s))
      peer.send('ready', ARENA_PROTOCOL)
      try {
        await vi.waitFor(async () => expect((await listing()).humans).toBe(2))
        owner.send('signal', 'arbitrary text')
        owner.send('signal', 'wave')
        owner.send('signal', 'gg')
        await vi.waitFor(() => expect(signals.map((s) => s.signal)).toEqual(['wave']))
        const p = world.players.values().next().value!
        p.species = 'phantom'
        p.abilityUntil = world.tick + 200
        const before = world.tick
        await vi.waitFor(() => expect(world.tick).toBeGreaterThan(before + 95), { timeout: 6000 })
        owner.send('signal', 'gg')
        await vi.waitFor(() => expect(world.tick).toBeGreaterThan(before + 100))
        expect(signals.map((s) => s.signal)).toEqual(['wave'])
      } finally {
        await peer.leave()
      }
    } finally {
      await owner.leave()
    }
  }, 12000)
})
