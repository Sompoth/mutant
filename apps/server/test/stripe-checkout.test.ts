import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { commercialOffers, premiumPassOffer } from '@mutant-io/game-config'
import { testDatabase } from './database.js'
import {
  FakeStripe,
  fakePriceIds,
  fakeSecretKey,
  fakeWebhookSecret,
  type FakeSession,
} from './fake-stripe.js'
import { createGameServer } from '../src/server.js'
import { PaymentStore } from '../src/payments/orders.js'
import { PaymentOperations } from '../src/payments/operations.js'
import { StripeProvider } from '../src/payments/stripe-provider.js'
import { subscribedEvents, webhookPath } from '../src/payments/provider.js'
import { reconcile } from '../src/progression/schema.js'
import { seasonAt } from '../src/progression/season-calendar.js'

const origin = 'https://playmutant.io'
/** Only offers that are enabled by default are mapped, as an operator would configure. */
const mapped = new Map(
  commercialOffers.filter((o) => o.enabledByDefault).map((o) => [o.id, fakePriceIds.get(o.id)!]),
)

/**
 * Stage 11.2: hosted Checkout through the real Stripe SDK and adapter, against a local stand-in for
 * the Stripe API, the real HTTP server and an isolated PostgreSQL schema.
 */
describe('Stripe Checkout', () => {
  let clock = new Date('2026-12-10T12:00:00Z')
  const now = () => clock
  const advance = (ms: number) => (clock = new Date(clock.getTime() + ms))
  let db: Awaited<ReturnType<typeof testDatabase>>
  let fake: FakeStripe
  let store: PaymentStore
  let game: ReturnType<typeof createGameServer>
  let base: string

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
    game = createGameServer({ handleSignals: false, progression: db.service, payments: store })
    await new Promise<void>((r) => game.httpServer.listen(0, '127.0.0.1', r))
    const a = game.httpServer.address()
    if (!a || typeof a === 'string') throw Error('No listener')
    base = 'http://127.0.0.1:' + a.port
  })
  afterAll(async () => {
    await new Promise<void>((r) => game.httpServer.close(() => r()))
    await fake.close()
    await db.close()
  })
  beforeEach(() => {
    fake.createDelayMs = 0
    fake.failCreates = false
    fake.tamperAmount = null
    // Each case starts past the status throttle and the price cache.
    advance(15 * 60_000)
  })

  async function verifiedBuyer() {
    const secret = await db.repo.session()
    const account = await db.repo.authenticate(secret)
    await db.sql`insert into identities(account,email,google_sub) values(${account},${randomUUID() + '@example.test'},${randomUUID()})`
    await db.sql`update guest_sessions set authenticated_at=${clock} where account=${account}`
    return { account, cookie: 'mutant_guest=' + secret }
  }
  const headers = (cookie?: string) => ({
    'Content-Type': 'application/json',
    'X-Mutant-Request': '1',
    ...(cookie ? { cookie } : {}),
  })
  const checkout = (cookie: string | undefined, body: unknown) =>
    fetch(base + '/payments/checkout', {
      method: 'POST',
      headers: headers(cookie),
      body: JSON.stringify(body),
    })
  const status = (cookie: string | undefined, order: string) =>
    fetch(base + '/payments/orders/' + order, { headers: cookie ? { cookie } : {} })
  const cancel = (cookie: string, order: string) =>
    fetch(base + '/payments/orders/' + order + '/cancel', {
      method: 'POST',
      headers: headers(cookie),
      body: '{}',
    })
  async function open(cookie: string, offer: string, extra: Record<string, unknown> = {}) {
    const r = await checkout(cookie, { offer, quantity: 1, requestId: randomUUID(), ...extra })
    expect(r.status, await r.clone().text()).toBe(200)
    const body = (await r.json()) as { order: string; url: string; expiresAt: string }
    const session = [...fake.sessions.values()].find((s) => s.client_reference_id === body.order)!
    return { ...body, session }
  }
  async function view(cookie: string, order: string) {
    advance(5_000)
    const r = await status(cookie, order)
    expect(r.status).toBe(200)
    return (await r.json()) as { status: string; cancelled: boolean; name: string }
  }
  const crystals = async (account: string) =>
    Number((await db.sql`select crystals from profiles where id=${account}`)[0]!.crystals)
  const deliver = async (type: string, session: FakeSession) => {
    const { payload, signature } = fake.event(type, session)
    const r = await fetch(base + '/payments/stripe/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': signature },
      body: payload,
    })
    expect(r.status).toBe(200)
    return ((await r.json()) as { outcome: string }).outcome
  }

  it('creates a hosted card and wallet session from server records only', async () => {
    const buyer = await verifiedBuyer()
    const requestId = randomUUID()
    const r = await checkout(buyer.cookie, { offer: 'crystals.pack-500', quantity: 1, requestId })
    expect(r.status).toBe(200)
    const body = (await r.json()) as { order: string; url: string }
    expect(body.url).toMatch(/^https:\/\/checkout\.stripe\.com\/c\/pay\/cs_test_/)
    const sent = fake.creates.at(-1)!
    const attempt = (
      await db.sql`select id from payment_attempts where order_id=${body.order} and status='open'`
    )[0]!
    expect(sent.idempotencyKey).toBe('checkout-' + attempt.id)
    expect(sent.params).toMatchObject({
      mode: 'payment',
      'line_items[0][price]': mapped.get('crystals.pack-500'),
      'line_items[0][quantity]': '1',
      'allowed_payment_method_types[0]': 'card',
      'allowed_payment_method_types[1]': 'link',
      client_reference_id: body.order,
      customer_creation: 'always',
      allow_promotion_codes: 'false',
      success_url: `${origin}/?purchase=${body.order}&result=success`,
      cancel_url: `${origin}/?purchase=${body.order}&result=cancel`,
      expires_at: String(Math.floor(clock.getTime() / 1000) + 3600),
    })
    // No delayed methods, no legacy restriction parameter, no price data and no personal data.
    const keys = Object.keys(sent.params)
    expect(keys.filter((k) => k.startsWith('allowed_payment_method_types'))).toHaveLength(2)
    expect(
      keys.filter((k) => /^payment_method_types|price_data|customer_email|unit_amount/.test(k)),
    ).toEqual([])
    expect(
      Object.fromEntries(Object.entries(sent.params).filter(([k]) => k.startsWith('metadata['))),
    ).toEqual({
      'metadata[order]': body.order,
      'metadata[offer]': 'crystals.pack-500',
      'metadata[account]': buyer.account,
    })
    const [order] = await db.sql`select * from payment_orders where id=${body.order}`
    expect(order).toMatchObject({
      status: 'open',
      amount_minor: 499,
      currency: 'usd',
      mode: 'sandbox',
      request_key: requestId,
    })
  })

  it('grants only after the server confirms payment with Stripe, exactly once', async () => {
    const buyer = await verifiedBuyer()
    const before = await crystals(buyer.account)
    const { order, session } = await open(buyer.cookie, 'crystals.pack-1200')
    // Visiting the success address before paying grants nothing.
    expect((await view(buyer.cookie, order)).status).toBe('open')
    expect(await crystals(buyer.account)).toBe(before)
    fake.pay(session.id)
    // The status screen reads the session server-side and fulfils it before the webhook arrives.
    expect(await view(buyer.cookie, order)).toMatchObject({
      status: 'fulfilled',
      name: '1,200 Crystals',
    })
    expect(await crystals(buyer.account)).toBe(before + 1200)
    // The webhook for the same payment, delivered twice, changes nothing more.
    const paid = fake.sessions.get(session.id)!
    expect(await deliver('checkout.session.completed', paid)).toBe('ignored')
    expect(await deliver('checkout.session.completed', paid)).toBe('ignored')
    expect((await view(buyer.cookie, order)).status).toBe('fulfilled')
    expect(await crystals(buyer.account)).toBe(before + 1200)
    expect(await reconcile(db.sql)).toEqual([])
  })

  it('fulfils from the webhook alone when the player never returns', async () => {
    const buyer = await verifiedBuyer()
    const { order, session } = await open(buyer.cookie, 'bundle.starter')
    expect(await deliver('checkout.session.completed', fake.pay(session.id))).toBe('fulfilled')
    expect((await view(buyer.cookie, order)).status).toBe('fulfilled')
    expect((await checkout(buyer.cookie, { offer: 'bundle.starter' })).status).toBe(409)
  })

  it('adds Stripe Tax only when enabled, books revenue before tax and refunds the charged total', async () => {
    // Untaxed checkout (the default) asks Stripe for no tax or billing address.
    const plain = await verifiedBuyer()
    const untaxed = await open(plain.cookie, 'crystals.pack-500')
    const sent = fake.creates.at(-1)!.params
    expect(sent['automatic_tax[enabled]']).toBeUndefined()
    expect(sent.billing_address_collection).toBeUndefined()
    expect(untaxed.session.amount_total).toBe(untaxed.session.amount_subtotal)

    const taxed = new StripeProvider(
      {
        mode: 'sandbox',
        secretKey: fakeSecretKey,
        webhookSecret: fakeWebhookSecret,
        automaticTax: true,
      },
      fake.client(),
    )
    const taxStore = new PaymentStore(db.sql, taxed, mapped, origin, now)
    // Stripe Tax cannot price a Price that does not say whether tax is included.
    const problems = await taxStore.verifySetup()
    expect(problems).toContain(
      'crystals.pack-500: price has no tax behavior, which Stripe Tax requires',
    )
    const ids = [...mapped.values()]
    for (const id of ids) fake.prices.get(id)!.tax_behavior = 'exclusive'
    try {
      advance(15 * 60_000)
      expect(await taxStore.verifySetup()).toEqual([])
      const buyer = await verifiedBuyer()
      const { order } = await taxStore.checkout(buyer.account, 'crystals.pack-500', null)
      const params = fake.creates.at(-1)!.params
      expect(params['automatic_tax[enabled]']).toBe('true')
      expect(params.billing_address_collection).toBe('required')
      const session = [...fake.sessions.values()].find((s) => s.client_reference_id === order)!
      expect(session.amount_subtotal).toBe(499)
      expect(session.amount_total).toBe(549)
      expect(await deliver('checkout.session.completed', fake.pay(session.id))).toBe('fulfilled')
      // Revenue is the catalog price; the charged total, tax included, bounds any refund.
      expect(
        await db.sql`select amount_minor,amount_total_minor from payment_orders where id=${order}`,
      ).toEqual([{ amount_minor: 499, amount_total_minor: 549 }])
      const [{ payment_intent }] =
        (await db.sql`select payment_intent from payment_orders where id=${order}`) as unknown as [
          { payment_intent: string },
        ]
      const preview = await new PaymentOperations(db.sql, taxStore, now).previewRefund(
        plain.account,
        {
          order,
          paymentIntent: payment_intent,
          amountMinor: null,
          policy: 'accidental-purchase',
          reason: 'Tax test',
        },
      )
      expect(preview.amountMinor).toBe(549)
    } finally {
      for (const id of ids) fake.prices.get(id)!.tax_behavior = 'unspecified'
      advance(15 * 60_000)
    }
  })

  it('refuses unknown, disabled, retired and malformed products', async () => {
    const buyer = await verifiedBuyer()
    const codes = async (bodies: unknown[]) =>
      Promise.all(bodies.map((b) => checkout(buyer.cookie, b).then((r) => r.status)))
    expect(
      await codes([
        { offer: 'crystals.unknown' },
        // Retired in Stage 11.1: no longer a commercial offer.
        { offer: 'crystals.pack-80' },
        { offer: 'membership.cosmetic-30' },
      ]),
    ).toEqual([404, 404, 404])
    // Defined but disabled by default, and so unmapped here.
    expect(await codes([{ offer: 'crystals.pack-7000' }, { offer: 'membership.vip' }])).toEqual([
      409, 409,
    ])
    expect(
      await codes([
        { offer: 7 },
        { offer: '../catalog' },
        { offer: 'crystals.pack-500', requestId: 'not-a-uuid' },
        { offer: 'crystals.pack-500', season: 'Bad Season!' },
      ]),
    ).toEqual([400, 400, 400, 400])
    const created = fake.creates.length
    expect(await codes([{ offer: 'crystals.unknown' }])).toEqual([404])
    expect(fake.creates.length).toBe(created)
  })

  it('refuses guests, unverified sessions and closed accounts', async () => {
    const body = { offer: 'crystals.pack-500' }
    expect((await checkout(undefined, body)).status).toBe(401)
    const guest = 'mutant_guest=' + (await db.repo.session())
    expect((await checkout(guest, body)).status).toBe(401)
    // Signed in once, but the account has no verified identity.
    const secret = await db.repo.session()
    const unverified = await db.repo.authenticate(secret)
    await db.sql`update guest_sessions set authenticated_at=${clock} where account=${unverified}`
    expect((await checkout('mutant_guest=' + secret, body)).status).toBe(401)
    // An identity whose session never completed sign-in.
    const half = await verifiedBuyer()
    await db.sql`update guest_sessions set authenticated_at=null where account=${half.account}`
    expect((await checkout(half.cookie, body)).status).toBe(401)
    const closed = await verifiedBuyer()
    await db.sql`update profiles set closed_at=${clock} where id=${closed.account}`
    expect((await checkout(closed.cookie, body)).status).toBe(401)
    // A forged cookie.
    expect((await checkout('mutant_guest=' + 'x'.repeat(43), body)).status).toBe(401)
    // Status pages are private to the order's owner.
    const owner = await verifiedBuyer()
    const other = await verifiedBuyer()
    const { order } = await open(owner.cookie, 'crystals.pack-500')
    expect((await status(other.cookie, order)).status).toBe(404)
    expect((await cancel(other.cookie, order)).status).toBe(404)
    expect((await status(guest, order)).status).toBe(401)
    expect((await status(undefined, order)).status).toBe(401)
    expect((await status(owner.cookie, order)).status).toBe(200)
  })

  it('ignores client prices and refuses a Stripe price or session that differs from the catalog', async () => {
    const buyer = await verifiedBuyer()
    const tampered = [
      { offer: 'crystals.pack-500', amountMinor: 1 },
      { offer: 'crystals.pack-500', price: 'price_cheap12345' },
      { offer: 'crystals.pack-500', currency: 'jpy' },
      { offer: 'crystals.pack-500', quantity: 10 },
      { offer: 'crystals.pack-500', quantity: 0 },
      { offer: 'crystals.pack-500', quantity: '1' },
      { offer: 'crystals.pack-500', crystals: 99999 },
    ]
    for (const body of tampered) expect((await checkout(buyer.cookie, body)).status).toBe(400)
    // The Stripe price was edited in the Dashboard: the catalog amount no longer matches.
    const id = mapped.get('crystals.pack-2600')!
    const price = fake.prices.get(id)!
    price.unit_amount = 1
    try {
      expect((await checkout(buyer.cookie, { offer: 'crystals.pack-2600' })).status).toBe(409)
    } finally {
      price.unit_amount = 1999
    }
    advance(15 * 60_000)
    // Stripe answered with a session for another amount. It is expired and nothing is sold.
    fake.tamperAmount = 1
    const r = await checkout(buyer.cookie, { offer: 'crystals.pack-2600' })
    expect(r.status).toBe(503)
    const [failed] = await db.sql`select id,status from payment_orders
      where account=${buyer.account} and product='crystals.pack-2600'`
    expect(failed!.status).toBe('failed')
    const bad = [...fake.sessions.values()].find((s) => s.client_reference_id === failed!.id)
    expect(bad?.status).toBe('expired')
  })

  it('returns the same checkout for repeated clicks and concurrent identical requests', async () => {
    const buyer = await verifiedBuyer()
    const requestId = randomUUID()
    const body = { offer: 'crystals.pack-500', quantity: 1, requestId }
    const created = fake.creates.length
    const first = (await (await checkout(buyer.cookie, body)).json()) as { order: string }
    const again = (await (await checkout(buyer.cookie, body)).json()) as { order: string }
    expect(again).toEqual(first)
    fake.createDelayMs = 250
    const key = randomUUID()
    const burst = await Promise.all(
      Array.from({ length: 6 }, () =>
        checkout(buyer.cookie, { ...body, requestId: key }).then(async (r) => ({
          status: r.status,
          body: (await r.json()) as { order: string; url: string },
        })),
      ),
    )
    expect(burst.map((b) => b.status)).toEqual([200, 200, 200, 200, 200, 200])
    expect(new Set(burst.map((b) => b.body.order)).size).toBe(1)
    expect(new Set(burst.map((b) => b.body.url)).size).toBe(1)
    expect(fake.creates.length).toBe(created + 2)
  })

  it('prevents simultaneous purchases of a once-per-account product', async () => {
    const buyer = await verifiedBuyer()
    fake.createDelayMs = 250
    const created = fake.creates.length
    // Different confirmations from different tabs at once.
    const burst = await Promise.all(
      Array.from({ length: 5 }, () =>
        checkout(buyer.cookie, { offer: 'bundle.starter', requestId: randomUUID() }).then(
          async (r) => ({ status: r.status, body: (await r.json()) as { order: string } }),
        ),
      ),
    )
    expect(burst.map((b) => b.status)).toEqual([200, 200, 200, 200, 200])
    expect(new Set(burst.map((b) => b.body.order)).size).toBe(1)
    expect(fake.creates.length).toBe(created + 1)
    const live = await db.sql`select status from payment_orders
      where account=${buyer.account} and product='bundle.starter' and status='open'`
    expect(live).toHaveLength(1)
    // After it is paid, the starter bundle cannot be bought again.
    fake.createDelayMs = 0
    const session = [...fake.sessions.values()].find(
      (s) => s.client_reference_id === burst[0]!.body.order,
    )!
    expect(await deliver('checkout.session.completed', fake.pay(session.id))).toBe('fulfilled')
    const repeat = await checkout(buyer.cookie, { offer: 'bundle.starter' })
    expect(repeat.status).toBe(409)
    expect(((await repeat.json()) as { error: string }).error).toBe('You already own this.')
    // The signed-in catalog marks it as owned; an anonymous catalog does not know the buyer.
    type Listed = { offers: { id: string; owned: boolean; purchasable: boolean }[] }
    const mine = (await (
      await fetch(base + '/payments/catalog', { headers: { cookie: buyer.cookie } })
    ).json()) as Listed
    expect(mine.offers.find((o) => o.id === 'bundle.starter')).toMatchObject({ owned: true })
    expect(mine.offers.find((o) => o.id === 'crystals.pack-500')).toMatchObject({
      owned: false,
      purchasable: true,
    })
    const anonymous = (await (await fetch(base + '/payments/catalog')).json()) as Listed
    expect(anonymous.offers.every((o) => !o.owned)).toBe(true)
  })

  it('limits concurrent unpaid crystal checkouts', async () => {
    const buyer = await verifiedBuyer()
    fake.createDelayMs = 100
    const burst = await Promise.all(
      Array.from({ length: 5 }, () =>
        checkout(buyer.cookie, { offer: 'crystals.pack-500', requestId: randomUUID() }).then(
          (r) => r.status,
        ),
      ),
    )
    expect(burst.sort()).toEqual([200, 200, 200, 429, 429])
  })

  it('sells the premium pass only for an eligible season and once per season', async () => {
    const buyer = await verifiedBuyer()
    const season = (await seasonAt(db.sql, clock))!
    expect(
      (await checkout(buyer.cookie, { offer: premiumPassOffer, season: 'no-such-season' })).status,
    ).toBe(409)
    const { order, session } = await open(buyer.cookie, premiumPassOffer, { season: season.id })
    const [row] =
      await db.sql`select season,entitlement_product from payment_orders where id=${order}`
    expect(row).toMatchObject({
      season: season.id,
      entitlement_product: 'battle-pass.' + season.id,
    })
    fake.pay(session.id)
    expect((await view(buyer.cookie, order)).status).toBe('fulfilled')
    expect((await checkout(buyer.cookie, { offer: premiumPassOffer })).status).toBe(409)
  })

  it('expires the Stripe session when the player cancels, and frees the product', async () => {
    const buyer = await verifiedBuyer()
    const { order, session } = await open(buyer.cookie, 'bundle.legendary')
    const r = await cancel(buyer.cookie, order)
    expect(r.status).toBe(200)
    expect(await r.json()).toMatchObject({ status: 'expired', cancelled: true })
    expect(fake.sessions.get(session.id)!.status).toBe('expired')
    expect(() => fake.pay(session.id)).toThrow(/not open/)
    // Cancelling again is harmless, and a new checkout can start.
    expect(((await (await cancel(buyer.cookie, order)).json()) as { status: string }).status).toBe(
      'expired',
    )
    const next = await open(buyer.cookie, 'bundle.legendary')
    expect(next.order).not.toBe(order)
    // Stripe's own expiry webhook for the cancelled session is recorded and ignored.
    expect(await deliver('checkout.session.expired', fake.sessions.get(session.id)!)).toBe(
      'ignored',
    )
  })

  it('fulfils instead of cancelling when the payment completed first', async () => {
    const buyer = await verifiedBuyer()
    const before = await crystals(buyer.account)
    const { order, session } = await open(buyer.cookie, 'crystals.pack-500')
    fake.pay(session.id)
    const r = await cancel(buyer.cookie, order)
    expect(((await r.json()) as { status: string }).status).toBe('fulfilled')
    expect(await crystals(buyer.account)).toBe(before + 500)
  })

  it('reports an expired session as expired and lets the player start again', async () => {
    const buyer = await verifiedBuyer()
    const { order, session } = await open(buyer.cookie, 'bundle.starter')
    fake.lapse(session.id)
    advance(61 * 60_000)
    expect(await view(buyer.cookie, order)).toMatchObject({ status: 'expired', cancelled: false })
    expect(await deliver('checkout.session.expired', fake.sessions.get(session.id)!)).toBe(
      'ignored',
    )
    const again = await open(buyer.cookie, 'bundle.starter')
    expect(again.order).not.toBe(order)
  })

  it('records a failed order and takes no payment when Stripe is unavailable', async () => {
    const buyer = await verifiedBuyer()
    fake.failCreates = true
    const r = await checkout(buyer.cookie, { offer: 'bundle.legendary' })
    expect(r.status).toBe(503)
    expect(((await r.json()) as { error: string }).error).toMatch(/No payment was taken/)
    const [order] =
      await db.sql`select status,exclusive_key from payment_orders where account=${buyer.account}`
    expect(order).toMatchObject({ status: 'failed', exclusive_key: null })
  })

  it('stays closed until the Stripe account matches this mode, its prices and its webhook', async () => {
    const provider = new StripeProvider(
      { mode: 'sandbox', secretKey: fakeSecretKey, webhookSecret: fakeWebhookSecret },
      fake.client(),
    )
    const other = new PaymentStore(db.sql, provider, mapped, 'https://staging.playmutant.io', now)
    expect(await other.verifySetup()).toEqual([
      'no enabled webhook endpoint for https://staging.playmutant.io' + webhookPath,
    ])
    expect((await other.catalog()).every((o) => !o.purchasable)).toBe(true)
    const buyer = await verifiedBuyer()
    await expect(other.checkout(buyer.account, 'crystals.pack-500', null)).rejects.toMatchObject({
      status: 503,
    })
    // An endpoint that misses events or renders another API version is not enough.
    fake.registerWebhook(
      'https://staging.playmutant.io' + webhookPath,
      ['checkout.session.completed'],
      '2025-01-27.acacia',
    )
    const problems = await other.verifySetup()
    expect(problems[0]).toMatch(/lacks checkout\.session\.async_payment_succeeded/)
    expect(problems[1]).toMatch(/API version 2025-01-27\.acacia is not 2026-11-18\.endive/)
    fake.webhookEndpoints.pop()
    // A live-mode price in a sandbox deployment makes that offer unavailable.
    const id = mapped.get('crystals.pack-500')!
    fake.prices.get(id)!.livemode = true
    try {
      expect(await store.verifySetup()).toEqual([
        'crystals.pack-500: price belongs to the other mode',
      ])
      expect((await store.catalog()).find((o) => o.id === 'crystals.pack-500')!.purchasable).toBe(
        false,
      )
      expect((await checkout(buyer.cookie, { offer: 'crystals.pack-500' })).status).toBe(409)
    } finally {
      fake.prices.get(id)!.livemode = false
      expect(await store.verifySetup()).toEqual([])
    }
    // Live keys never reach this stand-in, and a live key is refused by configuration anyway.
    await expect(
      fake.client('sk_live_' + 'x'.repeat(24)).prices.retrieve(id),
    ).rejects.toBeInstanceOf(Error)
  })
})
