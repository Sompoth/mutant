import { expect, it, vi } from 'vitest'
import { createGameServer } from '../src/server.js'
import { testDatabase } from './database.js'
import { ArenaPeer } from './peer.js'

it('records one gameplay session across a reconnect, a second one after rejoining, and nothing for bots', async () => {
  const db = await testDatabase()
  const server = createGameServer({
    handleSignals: false,
    progression: db.service,
    arena: { populationTarget: 6, graceSeconds: 3, protectionSeconds: 0 },
  })
  const peers: ArenaPeer[] = []
  const guest = async () => {
    const secret = await db.repo.session()
    return { secret, account: await db.repo.authenticate(secret) }
  }
  const named = (account: string, name: string) =>
    db.sql`select name, mode, value from analytics_events where account=${account} and name=${name}`
  try {
    await server.multiplayer.listen(0, '127.0.0.1')
    const address = server.httpServer.address()
    if (!address || typeof address === 'string') throw Error('Missing analytics room listener')
    const endpoint = 'ws://127.0.0.1:' + address.port
    const a = await guest(),
      b = await guest()
    // The observer hosts a private room that fills with AI. Bots share the simulation but have
    // no account.
    const observer = await ArenaPeer.privateWithBots(
      endpoint,
      'Birch',
      6,
      await db.repo.ticket(b.account, b.secret),
    )
    peers.push(observer)
    const first = await observer.invite(
      endpoint,
      'Alder',
      await db.repo.ticket(a.account, a.secret),
    )
    peers.push(first)
    await vi.waitFor(() => expect(observer.standings.connected).toBe(2))
    await vi.waitFor(() => expect(observer.standings.bots).toBeGreaterThan(0), { timeout: 5000 })

    // A dropped socket that returns inside the grace window continues the same session.
    const token = first.room.reconnectionToken
    await first.interrupt()
    await vi.waitFor(() => expect(observer.standings.connected).toBe(1))
    const resumed = await ArenaPeer.reconnect(endpoint, token)
    peers.push(resumed)
    await vi.waitFor(() => expect(observer.standings.connected).toBe(2))
    await db.repo.analytics.flush()
    expect(await named(a.account, 'session_completed')).toHaveLength(0)

    // Leaving for good ends it. Joining again starts a second session.
    await resumed.leave()
    await vi.waitFor(() => expect(observer.standings.connected).toBe(1))
    const again = await observer.invite(
      endpoint,
      'Alder',
      await db.repo.ticket(a.account, a.secret),
    )
    peers.push(again)
    await vi.waitFor(() => expect(observer.standings.connected).toBe(2))
    await again.leave()
    await vi.waitFor(() => expect(observer.standings.connected).toBe(1))
    await vi.waitFor(async () => {
      await db.repo.analytics.flush()
      expect(await named(a.account, 'session_completed')).toHaveLength(2)
    })
    const sessions = await named(a.account, 'session_completed')
    for (const s of sessions) {
      expect(s.mode).toEqual(expect.any(String))
      expect(s.value).toBeGreaterThanOrEqual(0)
    }
    expect(await named(a.account, 'game_joined')).toHaveLength(2)
    expect(await named(a.account, 'first_game_joined')).toHaveLength(1)
    // The observer is still playing, so its session is open.
    expect(await named(b.account, 'session_completed')).toHaveLength(0)

    // Every stored event belongs to one of the two human accounts.
    const owners = await db.sql`select distinct account from analytics_events`
    expect(owners.map((o) => o.account).sort()).toEqual([a.account, b.account].sort())
  } finally {
    await Promise.all(peers.map((p) => p.leave().catch(() => 0)))
    await server.multiplayer.gracefullyShutdown(false)
    await db.close()
  }
}, 30_000)
