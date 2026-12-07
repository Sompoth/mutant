import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { cosmeticCatalog, cosmeticSlots, productRegistry, rarities } from '@mutant-io/game-config'
import type { ShopView } from '@mutant-io/shared'
import { Arena } from '@mutant-io/simulation'
import { testDatabase } from './database.js'
import { ArenaPeer } from './peer.js'
import { createGameServer } from '../src/server.js'
import { PostgresProgress } from '../src/progression/postgres.js'
import { ProgressionService } from '../src/progression/service.js'
import {
  adjustBalance,
  fulfillProduct,
  reconcilePurchases,
  refundPurchase,
} from '../src/progression/shop.js'
import { reconcile } from '../src/progression/schema.js'

const start = Date.parse('2026-03-02T12:00:00Z')
async function fixture() {
  let now = new Date(start)
  const db = await testDatabase(() => now)
  const guest = async () => db.repo.authenticate(await db.repo.session())
  const fund = (account: string, currency: 'coins' | 'crystals', amount: number) =>
    adjustBalance(db.sql, {
      source: randomUUID(),
      account,
      currency,
      amount,
      reason: 'test funding',
      at: now,
    })
  return {
    db,
    guest,
    fund,
    clock: () => now,
    set: (at: number) => {
      now = new Date(at)
    },
  }
}

it('offers at least 24 distinct purchasable designs in every category and rarity', () => {
  const shop = cosmeticCatalog.filter((c) => !c.source && c.price > 0)
  expect(shop.length).toBeGreaterThanOrEqual(24)
  expect(new Set(shop.map((c) => c.slot))).toEqual(new Set(cosmeticSlots))
  expect(new Set(shop.map((c) => c.rarity))).toEqual(new Set(rarities))
  // Drawn designs differ in their procedure, not only their colour.
  const drawn = shop.filter((c) => !['emote', 'badge', 'banner', 'victory'].includes(c.slot))
  const procedures = drawn.map((c) => c.pattern ?? c.slot + '/' + c.variant)
  expect(new Set(procedures).size).toBe(drawn.length)
  expect(shop.filter((c) => c.rarity === 'Mythic').every((c) => c.currency === 'crystals')).toBe(
    true,
  )
  for (const c of shop) expect(Number.isSafeInteger(c.price)).toBe(true)
  expect(new Set(productRegistry.map((p) => p.id)).size).toBe(productRegistry.length)
})

it('charges once under concurrency, refuses insufficient funds and stale prices, and never goes negative', async () => {
  const f = await fixture()
  try {
    const account = await f.guest()
    const shop = () => f.db.repo.shop(account)
    const view = await shop()
    expect(view.collections.map((c) => c.id)).toEqual(
      expect.arrayContaining(['field-expansion', 'bioluminescence']),
    )
    // No balance: refused with no purchase record or ledger entry.
    await expect(f.db.repo.buy(account, 'tiger-filament')).rejects.toThrow(/Insufficient coins/)
    await expect(f.db.repo.buy(account, 'abyssal-bloom')).rejects.toThrow(/Insufficient crystals/)
    expect(await f.db.sql`select 1 from cosmetic_purchases where account=${account}`).toHaveLength(
      0,
    )
    await f.fund(account, 'coins', 200)
    await f.fund(account, 'crystals', 130)
    await expect(
      f.db.repo.buy(account, 'tiger-filament', { price: 10, currency: 'coins' }),
    ).rejects.toThrow(/price changed/)
    // Eight simultaneous requests for one design charge once.
    await Promise.all(Array.from({ length: 8 }, () => f.db.repo.buy(account, 'tiger-filament')))
    // Racing designs that together exceed the balance: every accepted one is fully paid.
    const racing = ['quasar-heart', 'twin-nucleoli', 'helix-nucleus']
    const results = await Promise.allSettled(racing.map((id) => f.db.repo.buy(account, id)))
    const after = await shop()
    const owned = after.items.filter((i) => i.owned && racing.includes(i.id))
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(owned.length)
    expect(after.coins).toBe(200 - 88 - owned.reduce((s, i) => s + i.price, 0))
    expect(after.coins).toBeGreaterThanOrEqual(0)
    await f.db.repo.buy(account, 'abyssal-bloom', { price: 120, currency: 'crystals' })
    expect((await shop()).crystals).toBe(10)
    expect(
      await f.db
        .sql`select item from cosmetic_purchases where account=${account} and item='tiger-filament'`,
    ).toHaveLength(1)
    expect(await reconcile(f.db.sql)).toEqual([])
    expect(await reconcilePurchases(f.db.sql)).toEqual([])
    await expect(
      f.db.sql`update cosmetic_purchases set price=0 where account=${account}`,
    ).rejects.toThrow(/append only/)
    await expect(f.db.sql`update profiles set coins=-1 where id=${account}`).rejects.toThrow()
  } finally {
    await f.db.close()
  }
})

it('validates ownership, keeps equipment across restarts and keeps owned designs after a listing ends', async () => {
  const f = await fixture()
  try {
    const account = await f.guest()
    await f.fund(account, 'coins', 300)
    await expect(f.db.repo.equip(account, 'plasma-ribbon', false)).rejects.toThrow(/Own this/)
    await f.db.repo.buy(account, 'plasma-ribbon')
    await f.db.repo.buy(account, 'ember-core')
    await f.db.repo.equip(account, 'plasma-ribbon', false)
    expect(await f.db.repo.equip(account, 'ember-core', false)).toEqual({
      trail: 'plasma-ribbon',
      nucleus: 'ember-core',
    })
    const restarted = new PostgresProgress(f.db.sql, f.clock)
    expect((await restarted.profile(account)).equipped).toEqual({
      trail: 'plasma-ribbon',
      nucleus: 'ember-core',
    })
    // After the Bioluminescence listing ends its designs leave the storefront.
    const limited = (await f.db.repo.shop(account)).collections.find(
      (c) => c.id === 'bioluminescence',
    )!
    f.set(Date.parse(limited.endsAt!) + 1000)
    await expect(f.db.repo.buy(account, 'void-collapse')).rejects.toThrow(/outside/)
    const later = await f.db.repo.shop(account)
    expect(later.collections.some((c) => c.id === 'bioluminescence')).toBe(false)
    expect(later.items.find((i) => i.id === 'void-collapse')).toBeUndefined()
    expect(later.items.find((i) => i.id === 'plasma-ribbon')).toMatchObject({
      owned: true,
      equipped: true,
      listedIn: [],
    })
    await f.db.repo.equip(account, 'plasma-ribbon', true)
    await f.db.repo.equip(account, 'plasma-ribbon', false)
    expect((await f.db.repo.profile(account)).owned).toContain('plasma-ribbon')
  } finally {
    await f.db.close()
  }
})

it('records refunds, adjustments and product fulfillment exactly once with ledger entries', async () => {
  const f = await fixture()
  try {
    const account = await f.guest()
    await f.fund(account, 'coins', 50)
    await f.db.repo.buy(account, 'reef-lattice')
    await f.db.repo.equip(account, 'reef-lattice', false)
    const [purchase] = await f.db
      .sql`select id from cosmetic_purchases where account=${account} and item='reef-lattice'`
    const refund = { purchase: purchase!.id as string, reason: 'support ticket 41', at: f.clock() }
    expect(await refundPurchase(f.db.sql, refund)).toBe(true)
    expect(await refundPurchase(f.db.sql, refund)).toBe(false)
    const after = await f.db.repo.profile(account)
    expect(after.coins).toBe(50)
    expect(after.owned).not.toContain('reef-lattice')
    expect(after.equipped.skin).toBeUndefined()
    // A debit below zero is refused and leaves no record.
    await expect(
      adjustBalance(f.db.sql, {
        source: randomUUID(),
        account,
        currency: 'coins',
        amount: -51,
        reason: 'over-debit',
        at: f.clock(),
      }),
    ).rejects.toThrow(/negative/)
    // Buying again after a refund is a new, separately charged purchase.
    await f.db.repo.buy(account, 'reef-lattice')
    expect((await f.db.repo.profile(account)).coins).toBe(6)

    const event = randomUUID()
    const bundle = {
      source: event,
      account,
      product: 'bundle.starter',
      at: f.clock(),
      reason: 'simulated',
    }
    expect(await fulfillProduct(f.db.sql, bundle)).toBe(true)
    expect(await fulfillProduct(f.db.sql, bundle)).toBe(false)
    await expect(fulfillProduct(f.db.sql, { ...bundle, source: randomUUID() })).rejects.toThrow(
      /once per account/,
    )
    const bundled = await f.db.repo.profile(account)
    // Reef Lattice was already owned, so its listed price is credited instead.
    expect(bundled.crystals).toBe(60)
    expect(bundled.coins).toBe(6 + 44)
    expect(bundled.owned).toEqual(expect.arrayContaining(['ember-core', 'bubble-wake']))
    await fulfillProduct(f.db.sql, {
      source: randomUUID(),
      account,
      product: 'crystals.pack-80',
      at: f.clock(),
      reason: 'simulated',
    })
    expect((await f.db.repo.profile(account)).crystals).toBe(140)
    await expect(
      fulfillProduct(f.db.sql, { ...bundle, source: randomUUID(), product: 'crystals.unknown' }),
    ).rejects.toThrow(/Unknown product/)
    expect(await reconcile(f.db.sql)).toEqual([])
    expect(await reconcilePurchases(f.db.sql)).toEqual([])
    const reasons = await f.db
      .sql`select reason,count(*)::int n from currency_ledger where account=${account} group by reason order by reason`
    expect(reasons.map((r) => r.reason)).toEqual([
      'cosmetic-purchase',
      'product-duplicate',
      'product-fulfillment',
      'purchase-refund',
      'support-adjustment',
    ])
  } finally {
    await f.db.close()
  }
})

it('rejects client currency changes over HTTP and exposes labelled simulations only in development', async () => {
  const f = await fixture()
  const directory = await mkdtemp(join(tmpdir(), 'mutant-shop-'))
  const dev = new ProgressionService(f.db.repo, directory, false, { developmentGrants: true })
  const servers = [f.db.service, dev].map((service) =>
    createServer((req, res) => void service.handle(req, res)),
  )
  try {
    const bases: string[] = []
    for (const http of servers) {
      await new Promise<void>((r) => http.listen(0, '127.0.0.1', r))
      const a = http.address()
      if (!a || typeof a === 'string') throw Error('Missing listener')
      bases.push('http://127.0.0.1:' + a.port + '/account/')
    }
    const secret = await f.db.repo.session(),
      account = await f.db.repo.authenticate(secret),
      cookie = 'mutant_guest=' + secret
    const post = (base: string, path: string, data: Record<string, unknown>) =>
      fetch(base + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Mutant-Request': '1', cookie },
        body: JSON.stringify(data),
      }).then((r) => r.status)
    const [plain, development] = bases as [string, string]
    expect((await fetch(plain + 'shop')).status).toBe(401)
    const view = (await (await fetch(plain + 'shop', { headers: { cookie } })).json()) as ShopView
    expect(view.developmentPurchases).toBe(false)
    expect(view.products.every((p) => p.checkout === 'unavailable')).toBe(true)
    expect(
      await Promise.all([
        post(plain, 'buy', { item: 'ember-core', coins: '999' }),
        post(plain, 'buy', { item: 'ember-core', price: '0', currency: 'coins' }),
        post(plain, 'buy', { item: 'ember-core', price: 0, currency: 'coins' }),
        post(plain, 'adjust', { currency: 'coins', amount: '500' }),
        post(plain, 'development-crystals', {}),
        post(plain, 'dev/simulate-purchase', { product: 'crystals.pack-80' }),
      ]),
    ).toEqual([400, 400, 409, 404, 404, 404])
    expect((await f.db.repo.profile(account)).coins).toBe(0)
    expect(await post(development, 'dev/simulate-purchase', { product: 'crystals.pack-80' })).toBe(
      200,
    )
    expect(await post(development, 'dev/simulate-purchase', { product: 'nothing' })).toBe(404)
    expect((await f.db.repo.profile(account)).crystals).toBe(80)
    const [grant] = await f.db
      .sql`select reason from entitlement_grants where account=${account} and product='crystals.pack-80'`
    expect(grant!.reason).toBe('development simulation')
  } finally {
    for (const http of servers)
      if (http.listening) await new Promise<void>((r) => http.close(() => r()))
    await dev.outbox.close()
    await rm(directory, { recursive: true, force: true })
    await f.db.close()
  }
})

it('synchronizes a purchased nucleus to another client without changing the organism', async () => {
  const db = await testDatabase(),
    arena = new Arena(433, 0)
  const game = createGameServer({
    handleSignals: false,
    progression: db.service,
    arena: { createWorld: () => arena, populationTarget: 0, protectionSeconds: 0 },
  })
  await game.multiplayer.listen(0, '127.0.0.1')
  const address = game.httpServer.address()
  if (!address || typeof address === 'string') throw Error('No listener')
  const http = 'http://127.0.0.1:' + address.port,
    ws = 'ws://127.0.0.1:' + address.port
  const peers: ArenaPeer[] = []
  try {
    const key = await db.repo.session(),
      account = await db.repo.authenticate(key)
    const otherKey = await db.repo.session(),
      other = await db.repo.authenticate(otherKey)
    await adjustBalance(db.sql, {
      source: randomUUID(),
      account,
      currency: 'coins',
      amount: 200,
      reason: 'test funding',
      at: new Date(),
    })
    const action = (path: string, item: string) =>
      fetch(http + '/account/' + path, {
        method: 'POST',
        headers: {
          cookie: 'mutant_guest=' + key,
          'Content-Type': 'application/json',
          'X-Mutant-Request': '1',
        },
        body: JSON.stringify({ item }),
      }).then((r) => r.status)
    const owner = await ArenaPeer.join(ws, 'Owner', undefined, await db.repo.ticket(account, key))
    peers.push(owner)
    const visitor = await ArenaPeer.join(
      ws,
      'Visitor',
      owner.room.roomId,
      await db.repo.ticket(other, otherKey),
    )
    peers.push(visitor)
    const id = owner.frame!.self.id,
      player = arena.players.get(id)!
    await vi.waitFor(() => expect(visitor.frame).toBeDefined())
    const cell = [...player.cells][0]!
    // Mass decays slowly while the room runs, so it is compared with a small tolerance below.
    const physical = () => ({
      cells: player.cells.size,
      protectedUntil: player.protectedUntil,
      splitAt: player.splitAt,
    })
    const mass = cell.mass
    const before = physical()
    expect(await action('equip', 'quasar-heart')).toBe(403)
    expect(await action('buy', 'quasar-heart')).toBe(200)
    expect(await action('buy', 'tiger-filament')).toBe(409)
    expect(await action('buy', 'ember-core')).toBe(200)
    expect(await action('equip', 'quasar-heart')).toBe(200)
    expect(await action('equip', 'ember-core')).toBe(200)
    // One nucleus at a time: the second replaces the first for every observer.
    await vi.waitFor(() => expect(visitor.looks.get(id)).toEqual({ nucleus: 'ember-core' }))
    // Appearance never reaches the simulation: no rule state changes and none records the design.
    expect(physical()).toEqual(before)
    expect(cell.mass).toBeLessThanOrEqual(mass)
    expect(cell.mass).toBeGreaterThan(mass * 0.98)
    expect(
      JSON.stringify([...arena.players.values()].map((p) => ({ ...p, cells: [] }))),
    ).not.toMatch(/ember-core|quasar-heart/)
    expect((await db.repo.profile(account)).coins).toBe(200 - 150 - 14)
  } finally {
    await Promise.all(peers.map((p) => p.leave()))
    await game.multiplayer.gracefullyShutdown(false)
    await db.close()
  }
}, 15000)
