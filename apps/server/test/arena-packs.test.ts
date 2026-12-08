import { expect, it, vi } from 'vitest'
import { Arena } from '@mutant-io/simulation'
import { ARENA_PROTOCOL } from '@mutant-io/shared'
import { packCrystalPrices, speciesRules } from '@mutant-io/game-config'
import { testDatabase } from './database.js'
import { reconcile } from '../src/progression/schema.js'
import { changeBalance } from '../src/progression/ledger.js'
import { createGameServer } from '../src/server.js'
import { ArenaPeer } from './peer.js'

it('spends a free credit before crystals and refuses without enough crystals', async () => {
  const db = await testDatabase()
  try {
    const account = await db.repo.authenticate(await db.repo.session())
    await expect(db.repo.buyArenaPack(account, 'dust')).rejects.toThrow('Insufficient crystals.')
    await expect(db.repo.buyArenaPack(account, 'nope')).rejects.toThrow('Unknown pack.')
    await db.sql.begin((tx) => changeBalance(tx, account, 'crystals', 30, 'test-grant', 'seed'))
    await db.sql`insert into arena_pack_credits(account,pack,credits) values(${account},'dust',1)`
    const free = await db.repo.buyArenaPack(account, 'dust')
    expect(free.paidWith).toBe('credit')
    expect(free.wallet).toEqual({ crystals: 30, credits: {} })
    const paid = await db.repo.buyArenaPack(account, 'dust')
    expect(paid.paidWith).toBe('crystals')
    expect(paid.wallet.crystals).toBe(30 - packCrystalPrices.dust)
    // Concurrent purchases never overdraw.
    const results = await Promise.allSettled(
      [1, 2, 3].map(() => db.repo.buyArenaPack(account, 'titan')),
    )
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    // A pack the arena could not grant returns as a credit.
    await db.repo.returnArenaPack(account, paid.id)
    expect((await db.repo.profile(account)).packCredits).toEqual({ dust: 1 })
    expect(await reconcile(db.sql)).toEqual([])
  } finally {
    await db.close()
  }
})

it('charges crystals over the room and grants the pack to the living owner', async () => {
  const db = await testDatabase()
  const world = new Arena(265, 0)
  const game = createGameServer({
    handleSignals: false,
    progression: db.service,
    arena: { populationTarget: 0, protectionSeconds: 0, createWorld: () => world },
  })
  const peers: ArenaPeer[] = []
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const addr = game.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error()
    const origin = 'http://127.0.0.1:' + addr.port
    const secret = await db.repo.session(),
      account = await db.repo.authenticate(secret)
    await db.sql.begin((tx) => changeBalance(tx, account, 'crystals', 12, 'test-grant', 'seed'))
    const peer = await ArenaPeer.join(
      origin,
      'Buyer',
      undefined,
      await db.repo.ticket(account, secret),
    )
    peers.push(peer)
    await vi.waitFor(() => expect(peer.frame).toBeTruthy())
    const player = world.players.get(peer.frame!.self.id)!
    // Rapid Dash unlocks at its peak mass; locked tiers are refused before charging.
    peer.room.send('buy-pack', { v: ARENA_PROTOCOL, pack: 'predator' })
    await vi.waitFor(() => expect(peer.notices.at(-1)).toMatch(/^Unlocks at/))
    world.setPlayerMass(player.id, speciesRules.predator.unlockMass + 10)
    peer.room.send('buy-pack', { v: ARENA_PROTOCOL, pack: 'predator' })
    await vi.waitFor(() =>
      expect(peer.frame!.self.charges.predator).toBe(speciesRules.predator.ability.charges),
    )
    expect((await db.repo.profile(account)).crystals).toBe(12 - packCrystalPrices.predator)
    // Not enough crystals left for another.
    peer.room.send('buy-pack', { v: ARENA_PROTOCOL, pack: 'predator' })
    await vi.waitFor(() => expect(peer.notices.at(-1)).toBe('Insufficient crystals.'))
    expect(await reconcile(db.sql)).toEqual([])
  } finally {
    await Promise.all(peers.map((p) => p.leave()))
    await game.multiplayer.gracefullyShutdown(false)
    await db.close()
  }
}, 20000)
