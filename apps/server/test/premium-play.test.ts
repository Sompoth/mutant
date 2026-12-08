import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { Arena } from '@mutant-io/simulation'
import { growthRules } from '@mutant-io/game-config'
import { testDatabase } from './database.js'
import { fulfillProduct } from '../src/progression/shop.js'
import { createGameServer } from '../src/server.js'
import { ArenaPeer } from './peer.js'

const day = 86_400_000

it('stacks scout passes, arms life boosts and spends one use per life', async () => {
  const db = await testDatabase()
  try {
    const account = await db.repo.authenticate(await db.repo.session())
    const at = new Date()
    const grant = (product: string, when = at) =>
      fulfillProduct(db.sql, { source: randomUUID(), account, product, at: when, reason: 'test' })
    let premium = (await db.repo.profile(account)).premium!
    expect(premium.scoutUntil).toBeNull()
    await grant('scout.1d')
    await grant('scout.7d')
    premium = (await db.repo.profile(account)).premium!
    // The week starts when the day ends.
    expect(Date.parse(premium.scoutUntil!) - at.getTime()).toBeCloseTo(8 * day, -4)
    // Arming needs an unused boost in the right slot.
    await expect(db.repo.armLifeBoost(account, 'start', 'boost.start-1000')).rejects.toThrow(
      'Buy this boost first.',
    )
    await grant('boost.start-1000')
    await grant('boost.growth-3x')
    await expect(db.repo.armLifeBoost(account, 'growth', 'boost.start-1000')).rejects.toThrow(
      'Unknown boost.',
    )
    await db.repo.armLifeBoost(account, 'start', 'boost.start-1000')
    const view = await db.repo.armLifeBoost(account, 'growth', 'boost.growth-3x')
    expect(view.armed).toEqual({ start: 'boost.start-1000', growth: 'boost.growth-3x' })
    expect(view.uses['boost.start-1000']).toBe(1)
    // Two lives begin at once: only one spends the single use of each boost.
    const [a, b] = await Promise.all([
      db.repo.useLifeBoosts(account),
      db.repo.useLifeBoosts(account),
    ])
    const used = [a, b].filter((r) => r.used.length)
    expect(used).toHaveLength(1)
    expect(used[0]).toMatchObject({
      used: expect.arrayContaining(['boost.start-1000', 'boost.growth-3x']),
      startMass: 1000,
      foodGrowth: 3,
    })
    // The slots disarm when their last use is spent.
    premium = (await db.repo.profile(account)).premium!
    expect(premium.boosts.armed).toEqual({ start: null, growth: null })
    expect(premium.boosts.uses['boost.start-1000']).toBe(0)
    // A life that could not begin gives its uses back.
    await db.repo.restoreLifeBoosts(account, used[0]!.uses)
    premium = (await db.repo.profile(account)).premium!
    expect(premium.boosts.uses['boost.start-1000']).toBe(1)
    await db.repo.useLifeBoosts(account)
    // A revoked grant no longer counts.
    const source = randomUUID()
    await fulfillProduct(db.sql, {
      source,
      account,
      product: 'boost.start-500',
      at,
      reason: 'test',
    })
    await db.sql`insert into entitlement_revocations(source,revoked_at,reason) values(${source},now(),'refund')`
    await expect(db.repo.armLifeBoost(account, 'start', 'boost.start-500')).rejects.toThrow(
      'Buy this boost first.',
    )
  } finally {
    await db.close()
  }
})

it('sends opponents’ cell limits to scouts only and starts an armed life boosted', async () => {
  const db = await testDatabase()
  const world = new Arena(264, 0)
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
    const scoutSecret = await db.repo.session(),
      scoutId = await db.repo.authenticate(scoutSecret)
    const grant = (product: string) =>
      fulfillProduct(db.sql, {
        source: randomUUID(),
        account: scoutId,
        product,
        at: new Date(),
        reason: 'test',
      })
    await grant('scout.1d')
    await grant('boost.start-500')
    await db.repo.armLifeBoost(scoutId, 'start', 'boost.start-500')
    const scout = await ArenaPeer.join(
      origin,
      'Scout',
      undefined,
      await db.repo.ticket(scoutId, scoutSecret),
    )
    peers.push(scout)
    const plainSecret = await db.repo.session()
    const plain = await ArenaPeer.join(
      origin,
      'Plain',
      scout.room.roomId,
      await db.repo.ticket(await db.repo.authenticate(plainSecret), plainSecret),
    )
    peers.push(plain)
    await vi.waitFor(() => expect(scout.frame && plain.frame).toBeTruthy())
    const scoutPlayer = world.players.get(scout.frame!.self.id)!
    expect(scoutPlayer.peakMass).toBe(500)
    expect((await db.repo.profile(scoutId)).premium!.boosts.uses['boost.start-500']).toBe(0)
    const place = (peer: ArenaPeer, x: number) => {
      const cell = [...world.players.get(peer.frame!.self.id)!.cells][0]!
      cell.x = x
      cell.y = 3000
      world.index.update(cell)
    }
    place(scout, 3000)
    place(plain, 3400)
    const plainId = plain.frame!.self.id
    await vi.waitFor(() => expect(scout.limits.get(plainId)).toBe(growthRules.baseCellMassLimit))
    expect(scout.scout).toBe(true)
    // The plain player sees the scout but never receives a limit.
    await vi.waitFor(() => expect(plain.visible(scoutPlayer.id)).toBe(true))
    expect(plain.scout).toBe(false)
    expect(plain.limits.size).toBe(0)
  } finally {
    await Promise.all(peers.map((p) => p.leave()))
    await game.multiplayer.gracefullyShutdown(false)
    await db.close()
  }
}, 20000)
