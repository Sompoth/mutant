import { expect, it, vi } from 'vitest'
import { bountyRules, fieldRewards } from '@mutant-io/game-config'
import { Arena } from '@mutant-io/simulation'
import { testDatabase } from './database.js'
import { ArenaPeer } from './peer.js'
import { createGameServer } from '../src/server.js'

it('publishes a coarse bounty to three guests and settles a real final defeat once', async () => {
  const db = await testDatabase(),
    arena = new Arena(7, 0)
  const game = createGameServer({
    handleSignals: false,
    progression: db.service,
    arena: {
      createWorld: () => arena,
      populationTarget: 0,
      protectionSeconds: 0,
      bounty: { ...bountyRules, minimumLifeSeconds: 0, minimumFood: 0 },
    },
  })
  const peers: ArenaPeer[] = [],
    accounts: string[] = []
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const address = game.httpServer.address()
    if (!address || typeof address === 'string') throw Error('No listener')
    for (let i = 0; i < 3; i++) {
      const key = await db.repo.session(),
        id = await db.repo.authenticate(key)
      accounts.push(id)
      peers.push(
        await ArenaPeer.join(
          'ws://127.0.0.1:' + address.port,
          'Guest ' + i,
          peers[0]?.room.roomId,
          await db.repo.ticket(id, key),
        ),
      )
    }
    await vi.waitFor(() => expect(peers.every((p) => p.frame)).toBe(true))
    const target = arena.players.get(peers[0]!.frame!.self.id)!,
      hunter = arena.players.get(peers[1]!.frame!.self.id)!
    arena.setPlayerMass(target.id, 350)
    await vi.waitFor(
      () => expect(peers.every((p) => p.standings.bounty?.owner === target.id)).toBe(true),
      { timeout: 3500 },
    )
    expect(Object.keys(peers[2]!.standings.bounty!).sort()).toEqual([
      'owner',
      'survivalFood',
      'until',
      'x',
      'y',
    ])
    arena.setPlayerMass(hunter.id, 700)
    const c = [...hunter.cells][0]!,
      t = [...target.cells][0]!
    c.x = t.x
    c.y = t.y
    arena.index.update(c)
    await vi.waitFor(() => expect(target.cells.size).toBe(0))
    await vi.waitFor(() => expect(peers[1]!.notices).toContain('Bounty target defeated'))
    await peers[1]!.leave()
    await vi.waitFor(async () =>
      expect((await db.repo.profile(accounts[1]!)).coins).toBeGreaterThanOrEqual(
        fieldRewards['bounty-hunt'].coins,
      ),
    )
    expect(await db.sql`select role from field_grants`).toEqual([{ role: 'bounty-hunt' }])
  } finally {
    await Promise.all(peers.map((p) => p.leave()))
    await game.multiplayer.gracefullyShutdown(false)
    await db.close()
  }
}, 15000)
