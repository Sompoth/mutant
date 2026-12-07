import { expect, it, vi } from 'vitest'
import { seasonalEventTemplates } from '@mutant-io/game-config'
import { Arena } from '@mutant-io/simulation'
import { createGameServer } from '../src/server.js'
import { testDatabase } from './database.js'
import { ArenaPeer } from './peer.js'

it('applies the live event to public Endless rooms only and announces it to every client, including after reconnect', async () => {
  // Migration seeds the events from the next UTC day. Move the server clock into the first week.
  let now = new Date('2026-03-02T12:00:00Z')
  const db = await testDatabase(() => now)
  now = new Date(Date.parse('2026-03-03T00:00:00Z') + 2 * 3_600_000)
  const harvest = seasonalEventTemplates(new Date('2026-03-03T00:00:00Z')).find((e) =>
    e.id.startsWith('golden-harvest'),
  )!
  const worlds: { name: string; arena: Arena }[] = []
  const server = createGameServer({
    handleSignals: false,
    progression: db.service,
    arena: {
      populationTarget: 0,
      graceSeconds: 3,
      createWorld: (rules) => {
        const arena = new Arena(41, 0, rules.events, rules)
        worlds.push({ name: rules.name, arena })
        return arena
      },
    },
  })
  const peers: ArenaPeer[] = []
  try {
    await server.multiplayer.listen(0, '127.0.0.1')
    const address = server.httpServer.address()
    if (!address || typeof address === 'string') throw Error('Missing seasonal listener')
    const endpoint = 'ws://127.0.0.1:' + address.port
    const a = await ArenaPeer.join(endpoint, 'Alder')
    peers.push(a)
    const b = await ArenaPeer.join(endpoint, 'Birch', a.room.roomId)
    peers.push(b)
    const notice = {
      id: harvest.id,
      name: harvest.name,
      theme: 'harvest',
      announcement: harvest.announcement,
    }
    // Both independent clients receive the same server-owned notice.
    await vi.waitFor(() => expect(a.seasonEvents.at(-1)).toEqual(notice))
    await vi.waitFor(() => expect(b.seasonEvents.at(-1)).toEqual(notice))
    const endless = worlds[0]!.arena
    expect(endless.worldEvents.featured).toEqual(harvest.arena)

    // A reconnecting client receives it again without a second change to the room.
    await vi.waitFor(() => expect(b.frame).toBeDefined())
    await vi.waitFor(() => expect(a.standings.connected).toBe(2))
    const token = b.room.reconnectionToken
    await b.interrupt()
    // Reconnect only after the room has seen the drop and opened the reconnection window.
    await vi.waitFor(() => expect(a.standings.connected).toBe(1))
    const resumed = await ArenaPeer.reconnect(endpoint, token)
    peers.push(resumed)
    await vi.waitFor(() => expect(resumed.seasonEvents).toEqual([notice]))
    expect(a.seasonEvents).toHaveLength(1)

    // A private room keeps its own rules and never hears the public event.
    const host = await ArenaPeer.privateWithBots(endpoint, 'Cedar', 4)
    peers.push(host)
    await vi.waitFor(() => expect(host.frame).toBeDefined())
    const privateWorld = worlds.find((w) => w.arena !== endless)!.arena
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(host.seasonEvents).toEqual([])
    expect(privateWorld.worldEvents.featured).toBeNull()
  } finally {
    await Promise.all(peers.map((p) => p.leave().catch(() => 0)))
    await server.multiplayer.gracefullyShutdown(false)
    await db.close()
  }
}, 30_000)
