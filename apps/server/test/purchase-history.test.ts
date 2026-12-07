import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { commercialOffers } from '@mutant-io/game-config'
import { testDatabase } from './database.js'
import { FakeStripe, fakePriceIds, fakeSecretKey, fakeWebhookSecret } from './fake-stripe.js'
import { createGameServer } from '../src/server.js'
import { PaymentStore } from '../src/payments/orders.js'
import { StripeProvider } from '../src/payments/stripe-provider.js'
import { subscribedEvents, webhookPath } from '../src/payments/provider.js'
import { disableUnreleasedOffers } from '../src/payments/schema.js'

const origin = 'https://playmutant.io'
const mapped = new Map(
  commercialOffers
    .filter((o) => o.enabledByDefault || o.id === 'room.customization')
    .map((o) => [o.id, fakePriceIds.get(o.id)!]),
)
interface HistoryEntry {
  id: string
  offer: string
  status: string
  fulfillment: string
  refund: string
  refundedMinor: number
  receipt: boolean
  amountMinor: number
  currency: string
  createdAt: string
}

/**
 * Stage 11.4: the account purchase history and receipts, over real HTTP with the Stripe SDK against
 * the local stand-in. Each player sees only their own orders, and a sandbox restricted to testers
 * is invisible to everyone else.
 */
describe('purchase history', () => {
  let clock = new Date('2026-12-10T12:00:00Z')
  const now = () => clock
  const advance = (ms: number) => (clock = new Date(clock.getTime() + ms))
  let db: Awaited<ReturnType<typeof testDatabase>>
  let fake: FakeStripe
  let store: PaymentStore
  const servers: ReturnType<typeof createGameServer>[] = []

  async function serve(options: Partial<Parameters<typeof createGameServer>[0]> = {}) {
    const game = createGameServer({
      handleSignals: false,
      progression: db.service,
      payments: store,
      ...options,
    })
    servers.push(game)
    await new Promise<void>((r) => game.httpServer.listen(0, '127.0.0.1', r))
    const a = game.httpServer.address()
    if (!a || typeof a === 'string') throw Error('No listener')
    return 'http://127.0.0.1:' + a.port
  }
  beforeAll(async () => {
    db = await testDatabase(now)
    fake = await new FakeStripe().listen()
    fake.registerWebhook(origin + webhookPath, subscribedEvents)
    const provider = new StripeProvider(
      { mode: 'sandbox', secretKey: fakeSecretKey, webhookSecret: fakeWebhookSecret },
      fake.client(),
    )
    store = new PaymentStore(db.sql, provider, mapped, origin, now)
    await store.syncPriceMappings()
    expect(await store.verifySetup()).toEqual([])
  })
  afterAll(async () => {
    for (const g of servers) await new Promise<void>((r) => g.httpServer.close(() => r()))
    await fake.close()
    await db.close()
  })

  async function verifiedBuyer(email = randomUUID() + '@example.test') {
    const secret = await db.repo.session()
    const account = await db.repo.authenticate(secret)
    await db.sql`insert into identities(account,email,google_sub) values(${account},${email},${randomUUID()})`
    await db.sql`update guest_sessions set authenticated_at=${clock} where account=${account}`
    return { account, cookie: 'mutant_guest=' + secret }
  }
  const post = (base: string, path: string, cookie: string, body: unknown) =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mutant-Request': '1', cookie },
      body: JSON.stringify(body),
    })
  async function buy(base: string, cookie: string, offer: string) {
    const r = await post(base, '/payments/checkout', cookie, {
      offer,
      quantity: 1,
      requestId: randomUUID(),
    })
    expect(r.status, await r.clone().text()).toBe(200)
    const { order } = (await r.json()) as { order: string }
    advance(1000)
    return {
      order,
      session: [...fake.sessions.values()].find((s) => s.client_reference_id === order)!,
    }
  }
  async function deliver(base: string, type: string, object: object) {
    const { payload, signature } = fake.event(type, object, clock)
    const r = await fetch(base + webhookPath.replace('/arena-net', ''), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': signature },
      body: payload,
    })
    expect(r.status).toBe(200)
  }
  async function history(base: string, cookie?: string) {
    const r = await fetch(base + '/payments/orders', { headers: cookie ? { cookie } : {} })
    return { status: r.status, body: (await r.json()) as { orders: HistoryEntry[] } }
  }

  it('lists only the signed-in account’s own orders with payment, delivery and refund states', async () => {
    const base = await serve()
    const alice = await verifiedBuyer()
    const bob = await verifiedBuyer()

    // Alice: a paid pack, later refunded; a paid starter bundle; a cancelled checkout.
    const pack = await buy(base, alice.cookie, 'crystals.pack-500')
    fake.pay(pack.session.id)
    await deliver(base, 'checkout.session.completed', pack.session)
    const starter = await buy(base, alice.cookie, 'bundle.starter')
    fake.pay(starter.session.id)
    await deliver(base, 'checkout.session.completed', starter.session)
    const dropped = await buy(base, alice.cookie, 'crystals.pack-1200')
    const cancelled = await post(
      base,
      '/payments/orders/' + dropped.order + '/cancel',
      alice.cookie,
      {},
    )
    expect(cancelled.status).toBe(200)
    advance(1000)
    await deliver(base, 'refund.created', {
      id: 're_history',
      object: 'refund',
      amount: 499,
      currency: 'usd',
      payment_intent: pack.session.payment_intent,
      status: 'succeeded',
      reason: 'requested_by_customer',
    })
    // Bob: one paid pack.
    const bobs = await buy(base, bob.cookie, 'crystals.pack-500')
    fake.pay(bobs.session.id)
    await deliver(base, 'checkout.session.completed', bobs.session)

    const mine = await history(base, alice.cookie)
    expect(mine.status).toBe(200)
    expect(mine.body.orders.map((o) => o.id)).toEqual([dropped.order, starter.order, pack.order])
    const [c, s, p] = mine.body.orders
    expect(c).toMatchObject({
      status: 'expired',
      cancelled: true,
      fulfillment: 'none',
      receipt: false,
    })
    expect(s).toMatchObject({
      offer: 'bundle.starter',
      status: 'fulfilled',
      fulfillment: 'delivered',
      refund: 'none',
      receipt: true,
      amountMinor: 199,
      currency: 'usd',
    })
    expect(p).toMatchObject({
      status: 'refunded',
      fulfillment: 'revoked',
      refund: 'full',
      refundedMinor: 499,
      receipt: true,
    })
    // Bob sees his own order only.
    const his = await history(base, bob.cookie)
    expect(his.body.orders.map((o) => o.id)).toEqual([bobs.order])

    // Receipts come from Stripe's receipt origin, and only for the owner of the order.
    const receipt = await fetch(base + '/payments/orders/' + starter.order + '/receipt', {
      headers: { cookie: alice.cookie },
    })
    expect(receipt.status).toBe(200)
    expect(((await receipt.json()) as { url: string }).url).toMatch(
      /^https:\/\/pay\.stripe\.com\/receipts\//,
    )
    const foreign = await fetch(base + '/payments/orders/' + starter.order + '/receipt', {
      headers: { cookie: bob.cookie },
    })
    expect(foreign.status).toBe(404)
    const unpaid = await fetch(base + '/payments/orders/' + dropped.order + '/receipt', {
      headers: { cookie: alice.cookie },
    })
    expect(((await unpaid.json()) as { url: string | null }).url).toBeNull()

    // Guests and unverified sessions have no history.
    expect((await history(base)).status).toBe(401)
    const guest = await db.repo.session()
    await db.repo.authenticate(guest)
    expect((await history(base, 'mutant_guest=' + guest)).status).toBe(401)
    // A malformed cursor is refused.
    const bad = await fetch(base + '/payments/orders?before=yesterday', {
      headers: { cookie: alice.cookie },
    })
    expect(bad.status).toBe(400)
  })

  it('never lists or sells an unreleased offer, even when enabled with a mapped price', async () => {
    const base = await serve()
    const buyer = await verifiedBuyer()
    // An operator enabling it by mistake changes nothing: the catalog declares it unreleased.
    await db.sql`update commercial_products set enabled=true where id='room.customization'`
    try {
      const catalog = (await (
        await fetch(base + '/payments/catalog', { headers: { cookie: buyer.cookie } })
      ).json()) as { offers: { id: string }[] }
      expect(catalog.offers.map((o) => o.id)).not.toContain('room.customization')
      expect(catalog.offers.map((o) => o.id)).toContain('membership.vip')
      const r = await post(base, '/payments/checkout', buyer.cookie, {
        offer: 'room.customization',
        quantity: 1,
        requestId: randomUUID(),
      })
      expect(r.status).toBe(409)
      expect(fake.creates.some((c) => c.params.metadata_offer === 'room.customization')).toBe(false)
    } finally {
      await db.sql`update commercial_products set enabled=false where id='room.customization'`
    }
    // Migration 22 switches it off in a database seeded while it was enabled, with a recorded change.
    await db.sql`update commercial_products set enabled=true where id='room.customization'`
    await db.sql.begin((tx) => disableUnreleasedOffers(tx, new Date()))
    const [product] =
      await db.sql`select enabled from commercial_products where id='room.customization'`
    expect(product!.enabled).toBe(false)
    const [change] = await db.sql`select reason,enabled from commercial_product_changes
      where product='room.customization' order by id desc limit 1`
    expect(change).toMatchObject({ reason: 'not yet released', enabled: false })
  })

  it('hides a testers-only sandbox from ordinary players and shows it to admins', async () => {
    const adminEmail = randomUUID() + '@example.test'
    const base = await serve({
      paymentAudience: 'testers',
      adminEmails: new Set([adminEmail]),
      supportEmail: 'help@example.test',
    })
    const player = await verifiedBuyer()
    const tester = await verifiedBuyer(adminEmail)
    const catalog = async (cookie: string) =>
      (await (await fetch(base + '/payments/catalog', { headers: { cookie } })).json()) as {
        enabled: boolean
        mode: string | null
        signedIn: boolean
        supportEmail: string | null
        offers: { purchasable: boolean }[]
      }
    const ordinary = await catalog(player.cookie)
    expect(ordinary).toMatchObject({ enabled: false, mode: null, signedIn: true })
    expect(ordinary.offers.every((o) => !o.purchasable)).toBe(true)
    expect(ordinary.supportEmail).toBe('help@example.test')
    const refused = await post(base, '/payments/checkout', player.cookie, {
      offer: 'crystals.pack-500',
      quantity: 1,
      requestId: randomUUID(),
    })
    expect(refused.status).toBe(404)
    expect((await history(base, player.cookie)).status).toBe(404)

    const admin = await catalog(tester.cookie)
    expect(admin).toMatchObject({ enabled: true, mode: 'sandbox' })
    expect(admin.offers.some((o) => o.purchasable)).toBe(true)
    const bought = await buy(base, tester.cookie, 'crystals.pack-500')
    expect((await history(base, tester.cookie)).body.orders[0]!.id).toBe(bought.order)
    // Another player's order cannot be read even by guessing its ID.
    const peek = await fetch(base + '/payments/orders/' + bought.order, {
      headers: { cookie: player.cookie },
    })
    expect(peek.status).toBe(404)
  })
})
