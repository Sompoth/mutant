import { createHash, randomUUID } from 'node:crypto'
import Stripe from 'stripe'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  commercialCatalogProblems,
  commercialOffers,
  premiumPassOffer,
  productsById,
} from '@mutant-io/game-config'
import { commercialPolicyVersion } from '@mutant-io/shared'
import { dropPaymentSchema, testDatabase } from './database.js'
import { createGameServer } from '../src/server.js'
import { migrate, reconcile } from '../src/progression/schema.js'
import { adjustBalance } from '../src/progression/shop.js'
import { seasonAt } from '../src/progression/season-calendar.js'
import { readPaymentConfig } from '../src/payments/config.js'
import { PaymentStore } from '../src/payments/orders.js'
import { StripeProvider } from '../src/payments/stripe-provider.js'
import {
  subscribedEvents,
  webhookPath,
  type CheckoutOutcome,
  type CheckoutRequest,
  type CheckoutSnapshot,
  type PaymentProvider,
  type ProviderPrice,
} from '../src/payments/provider.js'

const webhookSecret = 'whsec_' + 'testsigningsecret0123456789'
const sandboxKey = 'sk_test_' + 'a'.repeat(24)
const priceIds = new Map(
  commercialOffers.map((o) => [o.id, 'price_' + o.id.replace(/[^a-z0-9]/g, '') + 'test']),
)

/** Real Stripe signature verification; checkout and price lookup are recorded instead of sent. */
class TestProvider implements PaymentProvider {
  readonly name = 'stripe' as const
  readonly mode = 'sandbox' as const
  readonly checkouts: CheckoutRequest[] = []
  /** Provider-side price overrides, to simulate a misconfigured dashboard price. */
  readonly prices = new Map<string, Partial<ProviderPrice>>()
  failCheckout = false
  private readonly stripe = new StripeProvider({
    mode: 'sandbox',
    secretKey: sandboxKey,
    webhookSecret,
  })
  readonly apiVersion = Stripe.API_VERSION
  async receiptUrl() {
    return null
  }
  async invoicePaymentIntent() {
    return null
  }
  async createPortalSession(): Promise<string> {
    throw Error('Not used by these tests.')
  }
  async updateSubscription(): Promise<never> {
    throw Error('Not used by these tests.')
  }
  async createRefund(): Promise<never> {
    throw Error('Not used by these tests.')
  }
  async listRefunds() {
    return []
  }
  async listDisputes() {
    return []
  }
  async paymentFee() {
    return null
  }
  async createCheckout(r: CheckoutRequest) {
    if (this.failCheckout) throw Error('network down')
    this.checkouts.push(r)
    const id = 'cs_test_' + this.checkouts.length
    const offer = commercialOffers.find((o) => o.id === r.offer)!
    return {
      id,
      url: 'https://checkout.stripe.com/c/pay/' + id,
      expiresAt: r.expiresAt,
      livemode: false,
      amountSubtotal: offer.amountMinor,
      currency: offer.currency,
    }
  }
  /** Stripe's record of each session, as the last signed event about it described it. */
  readonly sessions = new Map<string, Record<string, unknown>>()
  async retrieveCheckout(session: string): Promise<CheckoutSnapshot> {
    const s = this.sessions.get(session)
    if (!s) return { status: 'open', livemode: false, outcome: { ...unpaid, session } }
    const request = this.checkouts.find((_, i) => 'cs_test_' + (i + 1) === session)
    const paid = s.payment_status === 'paid'
    return {
      status: paid ? 'complete' : 'open',
      livemode: false,
      outcome: {
        session,
        order: (s.client_reference_id as string) ?? null,
        paid,
        amountSubtotal: (s.amount_subtotal as number) ?? null,
        currency: (s.currency as string) ?? null,
        customer: (s.customer as string) ?? null,
        paymentIntent: (s.payment_intent as string) ?? null,
        subscription: (s.subscription as string) ?? null,
        metadataOrder: null,
        lineItems: request ? [{ price: request.priceId, quantity: 1 }] : [],
      },
    }
  }
  async expireCheckout(session: string): Promise<CheckoutSnapshot> {
    return { status: 'expired', livemode: false, outcome: { ...unpaid, session } }
  }
  async webhookEndpoints() {
    return [
      {
        url: 'https://playmutant.test' + webhookPath,
        enabled: true,
        events: [...subscribedEvents],
        apiVersion: Stripe.API_VERSION,
      },
    ]
  }
  async retrievePrice(id: string): Promise<ProviderPrice> {
    const offer = commercialOffers.find((o) => priceIds.get(o.id) === id)!
    return {
      id,
      livemode: false,
      active: true,
      currency: offer.currency,
      unitAmount: offer.amountMinor,
      interval: offer.billing === 'monthly' ? 'month' : null,
      ...this.prices.get(id),
    }
  }
  parseWebhook(raw: Buffer, signature: string | undefined) {
    return this.stripe.parseWebhook(raw, signature)
  }
}

const unpaid: CheckoutOutcome = {
  session: '',
  order: null,
  paid: false,
  amountSubtotal: null,
  currency: null,
  customer: null,
  paymentIntent: null,
  subscription: null,
  metadataOrder: null,
  lineItems: null,
}

let sequence = 0
const unix = (d: Date) => Math.floor(d.getTime() / 1000)
function stripeEvent(type: string, object: Record<string, unknown>, at: Date, livemode = false) {
  return {
    id: 'evt_test_' + ++sequence + randomUUID().slice(0, 8),
    object: 'event',
    api_version: '2026-11-18.endive',
    type,
    created: unix(at),
    livemode,
    data: { object },
  }
}
const paidSession = (session: string, order: string, amount: number, extra = {}) => ({
  id: session,
  object: 'checkout.session',
  client_reference_id: order,
  payment_status: 'paid',
  amount_subtotal: amount,
  currency: 'usd',
  customer: 'cus_test_1',
  payment_intent: 'pi_' + session,
  subscription: null,
  ...extra,
})

describe('payments', () => {
  const now = new Date('2026-12-10T12:00:00Z')
  let db: Awaited<ReturnType<typeof testDatabase>>
  let provider: TestProvider
  let store: PaymentStore
  let game: ReturnType<typeof createGameServer>
  let base: string

  beforeAll(async () => {
    db = await testDatabase(() => now)
    provider = new TestProvider()
    store = new PaymentStore(db.sql, provider, priceIds, 'https://playmutant.test', () => now)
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
    await db.close()
  })

  /** A signed-in session of an account with a verified identity, as Google sign-in leaves it. */
  async function verifiedBuyer() {
    const secret = await db.repo.session()
    const account = await db.repo.authenticate(secret)
    await db.sql`insert into identities(account,email,google_sub) values(${account},${randomUUID() + '@example.test'},${randomUUID()})`
    await db.sql`update guest_sessions set authenticated_at=${now} where account=${account}`
    return { account, cookie: 'mutant_guest=' + secret }
  }
  const post = (cookie: string, body: unknown) =>
    fetch(base + '/payments/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mutant-Request': '1', cookie },
      body: JSON.stringify(body),
    })
  const deliver = (
    event: { data: { object: Record<string, unknown> } },
    secret = webhookSecret,
  ) => {
    // Stripe's own record follows what its signed events say.
    const object = event.data.object
    if (object.object === 'checkout.session' && secret === webhookSecret)
      provider.sessions.set(String(object.id), object)
    const payload = JSON.stringify(event)
    const header = Stripe.webhooks.generateTestHeaderString({ payload, secret })
    return fetch(base + '/payments/stripe/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': header },
      body: payload,
    })
  }
  const balance = async (account: string) =>
    (await db.sql`select coins,crystals from profiles where id=${account}`)[0]!
  async function openOrder(cookie: string, offer: string, season?: string) {
    const r = await post(cookie, season ? { offer, season } : { offer })
    expect(r.status).toBe(200)
    const body = (await r.json()) as { url: string; order: string }
    const [attempt] =
      await db.sql`select provider_session from payment_attempts where order_id=${body.order} and status='open'`
    return { ...body, session: String(attempt!.provider_session) }
  }

  it('defines every proposed offer in whole cents with the agreed defaults', () => {
    expect(commercialCatalogProblems()).toEqual([])
    const table = Object.fromEntries(
      commercialOffers.map((o) => [o.id, [o.amountMinor, o.billing, o.limit, o.enabledByDefault]]),
    )
    expect(table).toEqual({
      'bundle.starter': [199, 'one-time', 'account', true],
      'crystals.pack-500': [499, 'one-time', 'none', true],
      'crystals.pack-1200': [999, 'one-time', 'none', true],
      'crystals.pack-2600': [1999, 'one-time', 'none', true],
      'crystals.pack-7000': [4999, 'one-time', 'none', false],
      'battle-pass.premium': [999, 'per-season', 'season', true],
      'bundle.legendary': [1499, 'one-time', 'account', true],
      // Unreleased: switched off by migration 22.
      'room.customization': [299, 'one-time', 'account', false],
      'membership.vip': [499, 'monthly', 'account', false],
      // One custom clan logo upload per purchase.
      'clan.custom-logo': [299, 'one-time', 'none', true],
      // Endless advantages: stacking scout passes and single-use life boosts.
      'scout.1d': [99, 'one-time', 'none', true],
      'scout.7d': [299, 'one-time', 'none', true],
      'scout.30d': [799, 'one-time', 'none', true],
      'scout.90d': [1999, 'one-time', 'none', true],
      'boost.start-500': [99, 'one-time', 'none', true],
      'boost.start-1000': [199, 'one-time', 'none', true],
      'boost.start-2000': [399, 'one-time', 'none', true],
      'boost.growth-2x': [99, 'one-time', 'none', true],
      'boost.growth-3x': [199, 'one-time', 'none', true],
      'boost.growth-5x': [399, 'one-time', 'none', true],
    })
    expect(productsById.get('crystals.pack-500')!.grant.crystals).toBe(500)
    expect(productsById.get('crystals.pack-80')!.retired).toBe(true)
    // Floating-point amounts are refused by the integrity check.
    expect(
      commercialCatalogProblems([{ ...commercialOffers[0]!, amountMinor: 1.99 }]),
    ).toHaveLength(1)
  })

  it('keeps payments off by default and refuses mixed or incomplete configuration', () => {
    expect(readPaymentConfig({})).toBeNull()
    expect(readPaymentConfig({ PAYMENTS_ENABLED: 'false' })).toBeNull()
    const sandbox = {
      PAYMENTS_ENABLED: 'true',
      PUBLIC_ORIGIN: 'https://playmutant.io',
      STRIPE_SANDBOX_SECRET_KEY: sandboxKey,
      STRIPE_SANDBOX_WEBHOOK_SECRET: webhookSecret,
      STRIPE_SANDBOX_PRICE_IDS: JSON.stringify({ 'crystals.pack-500': 'price_abc12345678' }),
      // Live values are never read in sandbox mode.
      STRIPE_LIVE_SECRET_KEY: 'not-read',
    }
    const config = readPaymentConfig(sandbox)!
    expect(config.mode).toBe('sandbox')
    expect([...config.priceIds]).toEqual([['crystals.pack-500', 'price_abc12345678']])
    expect(() => readPaymentConfig({ ...sandbox, PAYMENTS_ENABLED: 'yes' })).toThrow(
      /true or false/,
    )
    // Pausing new purchases is separate from turning payments off.
    expect(config.checkoutEnabled).toBe(true)
    expect(
      readPaymentConfig({ ...sandbox, PAYMENT_CHECKOUT_ENABLED: 'false' })!.checkoutEnabled,
    ).toBe(false)
    expect(() => readPaymentConfig({ ...sandbox, PAYMENT_CHECKOUT_ENABLED: 'off' })).toThrow(
      /PAYMENT_CHECKOUT_ENABLED/,
    )
    expect(() =>
      readPaymentConfig({ ...sandbox, STRIPE_SANDBOX_SECRET_KEY: 'sk_live_' + 'a'.repeat(24) }),
    ).toThrow(/test-mode/)
    expect(() => readPaymentConfig({ ...sandbox, STRIPE_SANDBOX_WEBHOOK_SECRET: '' })).toThrow(
      /WEBHOOK_SECRET/,
    )
    expect(() =>
      readPaymentConfig({
        ...sandbox,
        STRIPE_SANDBOX_PRICE_IDS: '{"crystals.pack-9":"price_x12345678"}',
      }),
    ).toThrow(/unknown offer/)
    expect(() =>
      readPaymentConfig({
        ...sandbox,
        STRIPE_SANDBOX_PRICE_IDS: JSON.stringify({
          'crystals.pack-500': 'price_same12345',
          'crystals.pack-1200': 'price_same12345',
        }),
      }),
    ).toThrow(/two offers/)
    const live = {
      PAYMENTS_ENABLED: 'true',
      PAYMENT_MODE: 'live',
      PUBLIC_ORIGIN: 'https://playmutant.io',
      STRIPE_LIVE_SECRET_KEY: 'rk_live_' + 'b'.repeat(24),
      STRIPE_LIVE_WEBHOOK_SECRET: webhookSecret,
      COMMERCIAL_POLICIES_APPROVED: commercialPolicyVersion,
    }
    expect(() => readPaymentConfig(live)).toThrow(/NODE_ENV=production/)
    expect(readPaymentConfig({ ...live, NODE_ENV: 'production' })!.mode).toBe('live')
    // Live payments wait for the owner's approval of the current policy pages.
    const unapproved = { ...live, NODE_ENV: 'production', COMMERCIAL_POLICIES_APPROVED: '' }
    expect(() => readPaymentConfig(unapproved)).toThrow(/COMMERCIAL_POLICIES_APPROVED/)
    expect(() =>
      readPaymentConfig({ ...unapproved, COMMERCIAL_POLICIES_APPROVED: '2026-01-01' }),
    ).toThrow(/after the owner reviews/)
    expect(() => readPaymentConfig({ ...unapproved, COMMERCIAL_POLICIES_APPROVED: 'yes' })).toThrow(
      /policy version/,
    )
    // Sandbox runs on drafts, and says so.
    expect(config.policiesApproved).toBe(false)
    // Webhook forwarding through the Stripe CLI is for local sandbox staging only.
    expect(config.webhookForwarded).toBe(false)
    expect(
      readPaymentConfig({ ...sandbox, STRIPE_SANDBOX_WEBHOOK_FORWARDING: 'true' })!
        .webhookForwarded,
    ).toBe(true)
    expect(() =>
      readPaymentConfig({
        ...sandbox,
        STRIPE_SANDBOX_WEBHOOK_FORWARDING: 'true',
        NODE_ENV: 'production',
      }),
    ).toThrow(/local sandbox staging only/)
    expect(() =>
      readPaymentConfig({
        ...live,
        NODE_ENV: 'production',
        STRIPE_SANDBOX_WEBHOOK_FORWARDING: 'true',
      }),
    ).toThrow(/local sandbox staging only/)
    // Stripe Tax is a paid service: off unless the owner turns it on.
    expect(config.automaticTax).toBe(false)
    expect(readPaymentConfig({ ...sandbox, STRIPE_TAX_ENABLED: 'true' })!.automaticTax).toBe(true)
    expect(() => readPaymentConfig({ ...sandbox, STRIPE_TAX_ENABLED: 'on' })).toThrow(
      /STRIPE_TAX_ENABLED/,
    )
    expect(() =>
      readPaymentConfig({ ...live, NODE_ENV: 'production', PUBLIC_ORIGIN: 'http://playmutant.io' }),
    ).toThrow(/HTTPS/)
    expect(() =>
      readPaymentConfig({ ...live, NODE_ENV: 'production', STRIPE_LIVE_SECRET_KEY: sandboxKey }),
    ).toThrow(/live-mode/)
  })

  it('opens checkout only for verified, signed-in accounts and never accepts a client price', async () => {
    const guestSecret = await db.repo.session()
    const guest = 'mutant_guest=' + guestSecret
    expect((await post(guest, { offer: 'crystals.pack-500' })).status).toBe(401)
    const buyer = await verifiedBuyer()
    expect(
      await Promise.all([
        post(buyer.cookie, { offer: 'crystals.pack-500', amountMinor: 1 }),
        post(buyer.cookie, { offer: 'crystals.pack-500', quantity: 10 }),
        post(buyer.cookie, { offer: 'crystals.pack-500', crystals: 99999 }),
        post(buyer.cookie, { offer: 7 }),
      ]).then((r) => r.map((x) => x.status)),
    ).toEqual([400, 400, 400, 400])
    // Disabled by default.
    expect((await post(buyer.cookie, { offer: 'crystals.pack-7000' })).status).toBe(409)
    expect((await post(buyer.cookie, { offer: 'membership.vip' })).status).toBe(409)
    expect((await post(buyer.cookie, { offer: 'crystals.unknown' })).status).toBe(404)
    // Same-origin JSON only.
    const form = await fetch(base + '/payments/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', cookie: buyer.cookie },
      body: JSON.stringify({ offer: 'crystals.pack-500' }),
    })
    expect(form.status).toBe(403)

    const opened = await openOrder(buyer.cookie, 'crystals.pack-500')
    expect(opened.url).toMatch(/^https:\/\/checkout\.stripe\.com\//)
    const request = provider.checkouts.at(-1)!
    expect(request).toMatchObject({
      order: opened.order,
      account: buyer.account,
      offer: 'crystals.pack-500',
      priceId: priceIds.get('crystals.pack-500'),
      subscription: false,
      successUrl: `https://playmutant.test/?purchase=${opened.order}&result=success`,
    })
    const [order] = await db.sql`select * from payment_orders where id=${opened.order}`
    expect(order).toMatchObject({
      amount_minor: 499,
      currency: 'usd',
      status: 'open',
      mode: 'sandbox',
    })
  })

  it('refuses checkout when the provider price no longer matches the catalog', async () => {
    const buyer = await verifiedBuyer()
    const id = priceIds.get('crystals.pack-1200')!
    provider.prices.set(id, { unitAmount: 899 })
    expect((await post(buyer.cookie, { offer: 'crystals.pack-1200' })).status).toBe(409)
    provider.prices.set(id, { currency: 'eur' })
    expect((await post(buyer.cookie, { offer: 'crystals.pack-1200' })).status).toBe(409)
    provider.prices.set(id, { active: false })
    expect((await post(buyer.cookie, { offer: 'crystals.pack-1200' })).status).toBe(409)
    provider.prices.delete(id)
    expect((await post(buyer.cookie, { offer: 'crystals.pack-1200' })).status).toBe(200)
    expect(
      await db.sql`select 1 from payment_orders where account=${buyer.account} and status='open'`,
    ).toHaveLength(1)
  })

  it('records nothing when checkout cannot be created', async () => {
    const buyer = await verifiedBuyer()
    provider.failCheckout = true
    try {
      expect((await post(buyer.cookie, { offer: 'bundle.starter' })).status).toBe(503)
    } finally {
      provider.failCheckout = false
    }
    const [failed] =
      await db.sql`select status,exclusive_key from payment_orders where account=${buyer.account}`
    expect(failed).toMatchObject({ status: 'failed', exclusive_key: null })
    // The failed attempt does not block a retry.
    await openOrder(buyer.cookie, 'bundle.starter')
  })

  it('rejects forged, unsigned and wrong-mode webhooks without recording anything', async () => {
    const event = stripeEvent(
      'checkout.session.completed',
      paidSession('cs_x', randomUUID(), 499),
      now,
    )
    expect((await deliver(event, 'whsec_' + 'wrongsecret0123456789abcd')).status).toBe(400)
    const unsigned = await fetch(base + '/payments/stripe/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(event),
    })
    expect(unsigned.status).toBe(400)
    // A body altered after signing fails verification.
    const payload = JSON.stringify(event)
    const header = Stripe.webhooks.generateTestHeaderString({ payload, secret: webhookSecret })
    const tampered = await fetch(base + '/payments/stripe/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': header },
      body: payload.replace('"amount_subtotal":499', '"amount_subtotal":1'),
    })
    expect(tampered.status).toBe(400)
    const live = stripeEvent(
      'checkout.session.completed',
      paidSession('cs_y', randomUUID(), 499),
      now,
      true,
    )
    expect((await deliver(live)).status).toBe(400)
    expect(
      await db.sql`select 1 from payment_events where event in ${db.sql([event.id, live.id])}`,
    ).toHaveLength(0)
  })

  it('fulfills a paid order exactly once under redelivery and concurrent delivery', async () => {
    const buyer = await verifiedBuyer()
    const before = await balance(buyer.account)
    const opened = await openOrder(buyer.cookie, 'crystals.pack-500')
    const event = stripeEvent(
      'checkout.session.completed',
      paidSession(opened.session, opened.order, 499),
      now,
    )
    const statuses = await Promise.all(Array.from({ length: 6 }, () => deliver(event)))
    expect(statuses.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200])
    const outcomes = await Promise.all(
      statuses.map((r) => r.json() as Promise<{ outcome: string }>),
    )
    expect(outcomes.filter((o) => o.outcome === 'fulfilled')).toHaveLength(1)
    expect(outcomes.filter((o) => o.outcome === 'duplicate')).toHaveLength(5)
    // A different event for the same session (Stripe can send both) grants nothing more.
    const again = stripeEvent(
      'checkout.session.async_payment_succeeded',
      paidSession(opened.session, opened.order, 499),
      now,
    )
    expect(((await (await deliver(again)).json()) as { outcome: string }).outcome).toBe('ignored')
    const after = await balance(buyer.account)
    expect(after.crystals - before.crystals).toBe(500)
    expect(
      await db.sql`select 1 from purchase_fulfillments where order_id=${opened.order}`,
    ).toHaveLength(1)
    const [order] =
      await db.sql`select status,payment_intent from payment_orders where id=${opened.order}`
    expect(order).toMatchObject({ status: 'fulfilled', payment_intent: 'pi_' + opened.session })
    const status = await fetch(base + '/payments/orders/' + opened.order, {
      headers: { cookie: buyer.cookie },
    })
    expect(await status.json()).toMatchObject({ status: 'fulfilled', amountMinor: 499 })
    // Another account cannot read the order.
    const other = await verifiedBuyer()
    expect(
      (
        await fetch(base + '/payments/orders/' + opened.order, {
          headers: { cookie: other.cookie },
        })
      ).status,
    ).toBe(404)
    expect(await reconcile(db.sql)).toEqual([])
  })

  it('holds a payment whose amount differs from the order instead of fulfilling it', async () => {
    const buyer = await verifiedBuyer()
    const opened = await openOrder(buyer.cookie, 'crystals.pack-2600')
    await deliver(
      stripeEvent(
        'checkout.session.completed',
        paidSession(opened.session, opened.order, 100),
        now,
      ),
    )
    const [order] =
      await db.sql`select status,status_reason from payment_orders where id=${opened.order}`
    expect(order).toMatchObject({ status: 'review', status_reason: 'amount mismatch' })
    expect((await balance(buyer.account)).crystals).toBe(0)
    // A session from another order cannot complete this one.
    const stranger = await openOrder(buyer.cookie, 'crystals.pack-500')
    const crossed = stripeEvent(
      'checkout.session.completed',
      paidSession(stranger.session, opened.order, 1999),
      now,
    )
    expect(((await (await deliver(crossed)).json()) as { outcome: string }).outcome).toBe(
      'unknown-session',
    )
  })

  it('waits for delayed payment methods and expires abandoned checkouts', async () => {
    const buyer = await verifiedBuyer()
    const opened = await openOrder(buyer.cookie, 'bundle.starter')
    const pending = paidSession(opened.session, opened.order, 199, { payment_status: 'unpaid' })
    expect(
      (
        (await (await deliver(stripeEvent('checkout.session.completed', pending, now))).json()) as {
          outcome: string
        }
      ).outcome,
    ).toBe('awaiting-payment')
    expect(
      (await db.sql`select status from payment_orders where id=${opened.order}`)[0]!.status,
    ).toBe('open')
    await deliver(stripeEvent('checkout.session.async_payment_failed', pending, now))
    expect(
      (await db.sql`select status from payment_orders where id=${opened.order}`)[0]!.status,
    ).toBe('failed')
    const retry = await openOrder(buyer.cookie, 'bundle.starter')
    // While open, the same page is offered again rather than a second payment.
    const reopened = (await (await post(buyer.cookie, { offer: 'bundle.starter' })).json()) as {
      order: string
    }
    expect(reopened.order).toBe(retry.order)
    await deliver(
      stripeEvent(
        'checkout.session.expired',
        paidSession(retry.session, retry.order, 199, { payment_status: 'unpaid' }),
        now,
      ),
    )
    expect(
      (await db.sql`select status from payment_orders where id=${retry.order}`)[0]!.status,
    ).toBe('expired')
    expect((await balance(buyer.account)).crystals).toBe(0)
  })

  it('sells a limited offer once per account and the premium pass once per season', async () => {
    const buyer = await verifiedBuyer()
    const bundle = await openOrder(buyer.cookie, 'bundle.legendary')
    await deliver(
      stripeEvent(
        'checkout.session.completed',
        paidSession(bundle.session, bundle.order, 1499),
        now,
      ),
    )
    // Every account also starts with the Field Scout badge.
    const owned =
      await db.sql`select item from inventory where account=${buyer.account} and item<>'field-scout' order by item`
    expect(owned.map((r) => r.item)).toEqual(['founder-helix', 'quasar-heart', 'void-collapse'])
    expect((await post(buyer.cookie, { offer: 'bundle.legendary' })).status).toBe(409)

    const season = await seasonAt(db.sql, now)
    expect(season).not.toBeNull()
    const pass = await openOrder(buyer.cookie, premiumPassOffer)
    const [order] =
      await db.sql`select season,entitlement_product from payment_orders where id=${pass.order}`
    expect(order).toMatchObject({
      season: season!.id,
      entitlement_product: 'battle-pass.' + season!.id,
    })
    await deliver(
      stripeEvent('checkout.session.completed', paidSession(pass.session, pass.order, 999), now),
    )
    const view = await db.repo.battlePass(buyer.account, season!.id)
    expect(view.premium).toBe(true)
    expect((await post(buyer.cookie, { offer: premiumPassOffer })).status).toBe(409)
    expect(
      (await post(buyer.cookie, { offer: premiumPassOffer, season: 'no-such-season' })).status,
    ).toBe(409)
  })

  it('revokes access on a full refund or a lost dispute and records partial refunds', async () => {
    const buyer = await verifiedBuyer()
    const bundle = await openOrder(buyer.cookie, 'bundle.legendary')
    await deliver(
      stripeEvent(
        'checkout.session.completed',
        paidSession(bundle.session, bundle.order, 1499),
        now,
      ),
    )
    const refund = (id: string, amount: number, status = 'succeeded') => ({
      id,
      object: 'refund',
      amount,
      currency: 'usd',
      payment_intent: 'pi_' + bundle.session,
      status,
      reason: 'requested_by_customer',
    })
    await deliver(stripeEvent('refund.created', refund('re_1', 100), now))
    expect(
      (await db.sql`select status from payment_orders where id=${bundle.order}`)[0]!.status,
    ).toBe('fulfilled')
    await deliver(stripeEvent('refund.created', refund('re_2', 1399, 'pending'), now))
    expect(
      (await db.sql`select status from payment_orders where id=${bundle.order}`)[0]!.status,
    ).toBe('fulfilled')
    await deliver(stripeEvent('refund.updated', refund('re_2', 1399), now))
    expect(
      (await db.sql`select status from payment_orders where id=${bundle.order}`)[0]!.status,
    ).toBe('refunded')
    const [entitlement] =
      await db.sql`select revoked_at from commercial_entitlements where order_id=${bundle.order}`
    expect(entitlement!.revoked_at).not.toBeNull()

    const pack = await openOrder(buyer.cookie, 'crystals.pack-500')
    await deliver(
      stripeEvent('checkout.session.completed', paidSession(pack.session, pack.order, 499), now),
    )
    const dispute = (status: string) => ({
      id: 'dp_1',
      object: 'dispute',
      amount: 499,
      currency: 'usd',
      payment_intent: 'pi_' + pack.session,
      status,
      reason: 'fraudulent',
    })
    await deliver(stripeEvent('charge.dispute.created', dispute('needs_response'), now))
    expect(
      (await db.sql`select status from payment_orders where id=${pack.order}`)[0]!.status,
    ).toBe('disputed')
    await deliver(stripeEvent('charge.dispute.closed', dispute('lost'), now))
    expect(
      (await db.sql`select status from payment_orders where id=${pack.order}`)[0]!.status,
    ).toBe('charged-back')
    expect(
      await db.sql`select 1 from payment_disputes where dispute='dp_1' and status='lost'`,
    ).toHaveLength(1)
    expect(await reconcile(db.sql)).toEqual([])
  })

  it('grants subscription access per paid period and retries an invoice that arrives first', async () => {
    await db.sql`update commercial_products set enabled=true where id='membership.vip'`
    try {
      const buyer = await verifiedBuyer()
      const vip = await openOrder(buyer.cookie, 'membership.vip')
      expect(provider.checkouts.at(-1)!.subscription).toBe(true)
      const periodEnd = new Date(now.getTime() + 30 * 86_400_000)
      const invoice = stripeEvent(
        'invoice.paid',
        {
          id: 'in_1',
          object: 'invoice',
          customer: 'cus_test_1',
          amount_paid: 499,
          currency: 'usd',
          parent: { subscription_details: { subscription: 'sub_1' } },
          lines: { data: [{ period: { start: unix(now), end: unix(periodEnd) } }] },
        },
        now,
      )
      // Before Checkout completion is recorded, the invoice is kept in the inbox for a retry.
      const queued = await deliver(invoice)
      expect(queued.status).toBe(200)
      expect(((await queued.json()) as { outcome: string }).outcome).toBe('queued')
      expect(
        await db.sql`select state,attempts from payment_events where event=${invoice.id}`,
      ).toEqual([{ state: 'pending', attempts: 1 }])
      await deliver(
        stripeEvent(
          'checkout.session.completed',
          paidSession(vip.session, vip.order, 499, { subscription: 'sub_1', payment_intent: null }),
          now,
        ),
      )
      // Stripe's own redelivery before the retry is due changes nothing; the inbox applies it.
      expect(((await (await deliver(invoice)).json()) as { outcome: string }).outcome).toBe(
        'duplicate',
      )
      expect(await store.drainInbox({ dueBy: new Date(now.getTime() + 3_600_000) })).toMatchObject({
        applied: 1,
        failed: 0,
      })
      expect(
        (await db.sql`select outcome from payment_events where event=${invoice.id}`)[0]!.outcome,
      ).toBe('fulfilled')
      const [grant] =
        await db.sql`select ends_at from commercial_entitlements where order_id=${vip.order}`
      expect(new Date(grant!.ends_at).getTime()).toBe(Math.floor(periodEnd.getTime() / 1000) * 1000)
      // The paid invoice alone records the membership: Stripe may send no subscription update
      // after a Checkout subscription starts. A renewing membership blocks account deletion.
      expect(
        await db.sql`select status,cancel_at_period_end from payment_subscriptions where subscription='sub_1'`,
      ).toEqual([{ status: 'active', cancel_at_period_end: false }])
      await db.sql`update guest_sessions set authenticated_at=now() where account=${buyer.account}`
      const close = () =>
        fetch(base + '/social/auth/delete', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Mutant-Request': '1',
            cookie: buyer.cookie,
          },
          body: JSON.stringify({ confirmation: 'DELETE' }),
        })
      const refused = await close()
      expect(refused.status).toBe(409)
      expect(await refused.text()).toMatch(/Cancel your VIP membership/)
      expect(
        await db.sql`select closed_at from profiles where id=${buyer.account} and closed_at is null`,
      ).toHaveLength(1)
      // A change made through the game is stamped with the server's clock, in milliseconds; Stripe's
      // events carry whole seconds. A deletion in the same second must still end the membership.
      await db.sql`update payment_subscriptions set updated_at=${new Date(now.getTime() + 900)} where subscription='sub_1'`
      await deliver(
        stripeEvent(
          'customer.subscription.deleted',
          {
            id: 'sub_1',
            object: 'subscription',
            customer: 'cus_test_1',
            status: 'canceled',
            cancel_at_period_end: false,
            metadata: { order: vip.order },
            items: { data: [{ current_period_end: unix(periodEnd) }] },
          },
          now,
        ),
      )
      expect(
        (await db.sql`select status from payment_subscriptions where subscription='sub_1'`)[0]!
          .status,
      ).toBe('canceled')
      // Stripe can deliver an older update in the same second, after the deletion. Cancellation is
      // final: the stale update must not bring the membership back.
      await deliver(
        stripeEvent(
          'customer.subscription.updated',
          {
            id: 'sub_1',
            object: 'subscription',
            customer: 'cus_test_1',
            status: 'active',
            cancel_at_period_end: true,
            metadata: { order: vip.order },
            items: { data: [{ current_period_end: unix(periodEnd) }] },
          },
          now,
        ),
      )
      expect(
        (await db.sql`select status from payment_subscriptions where subscription='sub_1'`)[0]!
          .status,
      ).toBe('canceled')
      // The paid month still runs, so a second subscription is refused until it ends.
      expect((await post(buyer.cookie, { offer: 'membership.vip' })).status).toBe(409)
      const later = new Date(periodEnd.getTime() + 86_400_000)
      const rejoin = new PaymentStore(
        db.sql,
        provider,
        priceIds,
        'https://playmutant.test',
        () => later,
      )
      expect((await rejoin.checkout(buyer.account, 'membership.vip', null)).order).not.toBe(
        vip.order,
      )
    } finally {
      await db.sql`update commercial_products set enabled=false where id='membership.vip'`
    }
  })
})

describe('payments disabled', () => {
  it('lists proposed prices as unavailable and answers 404 to checkout and webhooks', async () => {
    const db = await testDatabase()
    const game = createGameServer({ handleSignals: false, progression: db.service })
    await new Promise<void>((r) => game.httpServer.listen(0, '127.0.0.1', r))
    try {
      const a = game.httpServer.address()
      if (!a || typeof a === 'string') throw Error('No listener')
      const base = 'http://127.0.0.1:' + a.port
      const catalog = (await (await fetch(base + '/payments/catalog')).json()) as {
        enabled: boolean
        offers: { id: string; amountMinor: number; purchasable: boolean }[]
      }
      expect(catalog.enabled).toBe(false)
      // Every released offer, listed as unavailable. Unreleased offers are not listed at all.
      expect(catalog.offers).toHaveLength(19)
      expect(catalog.offers.map((o: { id: string }) => o.id)).not.toContain('room.customization')
      expect(catalog.offers.every((o) => !o.purchasable && Number.isInteger(o.amountMinor))).toBe(
        true,
      )
      const checkout = await fetch(base + '/payments/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Mutant-Request': '1' },
        body: '{"offer":"crystals.pack-500"}',
      })
      expect(checkout.status).toBe(404)
      expect(
        (await fetch(base + '/payments/stripe/webhook', { method: 'POST', body: '{}' })).status,
      ).toBe(404)
    } finally {
      await new Promise<void>((r) => game.httpServer.close(() => r()))
      await db.close()
    }
  })
})

it('migrates a version 17 database to the latest without changing balances, inventory or ratings', async () => {
  const db = await testDatabase()
  try {
    await dropPaymentSchema(db.sql)
    const account = await db.repo.authenticate(await db.repo.session())
    await adjustBalance(db.sql, {
      source: randomUUID(),
      account,
      currency: 'crystals',
      amount: 75,
      reason: 'fixture',
      at: new Date(),
    })
    await db.sql`insert into inventory(account,item) values(${account},'ember-core')`
    await db.sql`update profiles set duel_rating=1234 where id=${account}`
    const fingerprint = async () => {
      const rows = await db.sql`select
        (select string_agg(id||':'||coins||':'||crystals||':'||coalesce(duel_rating,0),',' order by id) from profiles) p,
        (select string_agg(account||':'||item,',' order by account,item) from inventory) i,
        (select count(*) from currency_ledger) l,
        (select count(*) from entitlement_grants) g`
      return createHash('sha256').update(JSON.stringify(rows[0])).digest('hex')
    }
    const before = await fingerprint()
    await migrate(db.sql)
    await migrate(db.sql)
    expect(await fingerprint()).toBe(before)
    expect((await db.sql`select max(version)::int v from schema_versions`)[0]!.v).toBe(30)
    expect(await db.sql`select id from commercial_products`).toHaveLength(20)
    expect(await db.sql`select 1 from commercial_product_changes`).toHaveLength(20)
    expect(await reconcile(db.sql)).toEqual([])
  } finally {
    await db.close()
  }
})
