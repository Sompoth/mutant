import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import Stripe from 'stripe'
import { commercialOffers, productsById, premiumPassOffer } from '@mutant-io/game-config'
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
import { StripeProvider } from '../src/payments/stripe-provider.js'
import { startPaymentJobs } from '../src/payments/jobs.js'
import { subscribedEvents, webhookPath } from '../src/payments/provider.js'
import { reconcile, reconcilePassClaims } from '../src/progression/schema.js'
import { PostgresProgress } from '../src/progression/postgres.js'
import { seasonAt } from '../src/progression/season-calendar.js'
import { awardXp } from '../src/progression/season-progress.js'
import { reconcilePurchases } from '../src/progression/shop.js'

const origin = 'https://playmutant.io'
const mapped = new Map(
  commercialOffers.filter((o) => o.enabledByDefault).map((o) => [o.id, fakePriceIds.get(o.id)!]),
)

/**
 * Stage 11.3: the webhook inbox and fulfillment. Real HTTP, the real Stripe SDK against the local
 * Stripe stand-in, signed events, an isolated PostgreSQL schema and, for the crash case, a second
 * process that is killed in the middle of a fulfillment transaction.
 */
describe('purchase fulfillment', () => {
  let clock = new Date('2026-12-10T12:00:00Z')
  const now = () => clock
  const advance = (ms: number) => (clock = new Date(clock.getTime() + ms))
  let db: Awaited<ReturnType<typeof testDatabase>>
  let fake: FakeStripe
  let provider: StripeProvider
  let store: PaymentStore
  let game: ReturnType<typeof createGameServer>
  let base: string

  beforeAll(async () => {
    db = await testDatabase(now)
    fake = await new FakeStripe().listen()
    fake.registerWebhook(origin + webhookPath, subscribedEvents)
    provider = new StripeProvider(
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
    // Fault injection for storage failures and the crash case, inside this test schema only.
    await db.sql.unsafe(`
      create table fault_injection(kind text primary key);
      create function inject_fault() returns trigger language plpgsql as $$
      begin
        if exists(select 1 from fault_injection where kind='fail') then
          raise exception 'injected storage failure';
        end if;
        if exists(select 1 from fault_injection where kind='hang') then
          perform pg_sleep(60);
        end if;
        return new;
      end $$;
      create trigger inject_fault before insert on purchase_fulfillments
        for each row execute function inject_fault();`)
  })
  afterAll(async () => {
    await new Promise<void>((r) => game.httpServer.close(() => r()))
    await fake.close()
    await db.close()
  })
  beforeEach(async () => {
    fake.failRetrievals = false
    await db.sql`delete from fault_injection`
    advance(20 * 60_000)
  })

  async function verifiedBuyer() {
    const secret = await db.repo.session()
    const account = await db.repo.authenticate(secret)
    await db.sql`insert into identities(account,email,google_sub) values(${account},${randomUUID() + '@example.test'},${randomUUID()})`
    await db.sql`update guest_sessions set authenticated_at=${clock} where account=${account}`
    return { account, cookie: 'mutant_guest=' + secret }
  }
  async function open(cookie: string, offer: string) {
    const r = await fetch(base + '/payments/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mutant-Request': '1', cookie },
      body: JSON.stringify({ offer, requestId: randomUUID() }),
    })
    expect(r.status, await r.clone().text()).toBe(200)
    const { order } = (await r.json()) as { order: string }
    const session = [...fake.sessions.values()].find((s) => s.client_reference_id === order)!
    return { order, session }
  }
  /** Signs and delivers one Stripe event; returns the HTTP status and outcome. */
  async function deliver(
    type: string,
    object: object,
    options: { target?: string; signed?: (p: string) => string; id?: string } = {},
  ) {
    const { payload, signature } = fake.event(type, object, clock, options.id)
    const r = await fetch((options.target ?? base) + '/payments/stripe/webhook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Stripe-Signature': options.signed ? options.signed(payload) : signature,
      },
      body: payload,
    })
    const body = (await r.json().catch(() => ({}))) as { outcome?: string }
    return { status: r.status, outcome: body.outcome, id: JSON.parse(payload).id as string }
  }
  const crystals = async (account: string) =>
    Number((await db.sql`select crystals from profiles where id=${account}`)[0]!.crystals)
  const orderStatus = async (order: string) =>
    (await db.sql`select status,status_reason from payment_orders where id=${order}`)[0]!
  const grants = async (order: string) =>
    Number(
      (await db.sql`select count(*)::int n from purchase_fulfillments where order_id=${order}`)[0]!
        .n,
    )
  const inbox = async (event: string) =>
    (
      await db.sql`select state,attempts,outcome,last_error from payment_events where event=${event}`
    )[0]
  async function ledgerClean() {
    expect(await reconcile(db.sql)).toEqual([])
    expect(await reconcilePurchases(db.sql)).toEqual([])
    expect(await reconcilePassClaims(db.sql)).toEqual([])
  }

  it('delivers every product through the economy ledger, and it survives logout and restart', async () => {
    const buyer = await verifiedBuyer()
    const season = (await seasonAt(db.sql, clock))!
    // Pass XP earned before buying premium: four tiers.
    await db.sql.begin((tx) =>
      awardXp(tx, buyer.account, season, 'test-xp', randomUUID(), clock, 520),
    )
    const before = await db.repo.battlePass(buyer.account, season.id)
    expect(before.premium).toBe(false)
    expect(before.tiers.slice(0, 4).map((t) => t.premium.state)).toEqual(
      Array(4).fill('premium-required'),
    )
    const offers = [
      'crystals.pack-500',
      'bundle.starter',
      'bundle.legendary',
      premiumPassOffer,
      'room.customization',
    ]
    for (const offer of offers) {
      const { order, session } = await open(buyer.cookie, offer)
      const r = await deliver('checkout.session.completed', fake.pay(session.id))
      expect(r, offer).toMatchObject({ status: 200, outcome: 'fulfilled' })
      expect(await grants(order)).toBe(1)
    }
    const starter = productsById.get('bundle.starter')!.grant
    const legendary = productsById.get('bundle.legendary')!.grant
    expect(await crystals(buyer.account)).toBe(500 + (starter.crystals ?? 0))
    // Logout ends the browser session only. A restarted server reads the same records.
    await db.sql`delete from guest_sessions where account=${buyer.account}`
    const restarted = new PostgresProgress(db.sql, now)
    const items = (await db.sql`select item from inventory where account=${buyer.account}`).map(
      (r) => String(r.item),
    )
    for (const item of [...(starter.items ?? []), ...(legendary.items ?? [])])
      expect(items).toContain(item)
    const entitlements = (
      await db.sql`select product from entitlement_grants where account=${buyer.account}`
    ).map((r) => String(r.product))
    expect(entitlements).toEqual(
      expect.arrayContaining(['room.customization', 'battle-pass.' + season.id]),
    )
    // Premium unlocks the premium rewards of tiers already earned.
    const after = await restarted.battlePass(buyer.account, season.id)
    expect(after.premium).toBe(true)
    expect(after.tiers.slice(0, 4).map((t) => t.premium.state)).toEqual(Array(4).fill('eligible'))
    expect(after.tiers[4]!.premium.state).toBe('locked')
    await ledgerClean()
  })

  it('verifies the payment with Stripe before granting and never grants a mismatch', async () => {
    const buyer = await verifiedBuyer()
    // The event claims payment, but Stripe's own record says the session is still unpaid.
    const unpaid = await open(buyer.cookie, 'crystals.pack-500')
    const claim = { ...unpaid.session, status: 'complete', payment_status: 'paid' }
    expect((await deliver('checkout.session.completed', claim)).outcome).toBe('awaiting-payment')
    expect(await orderStatus(unpaid.order)).toMatchObject({ status: 'open' })
    // An unpaid completion (a delayed method) grants nothing.
    const pending = await open(buyer.cookie, 'crystals.pack-1200')
    const unpaidCompletion = { ...pending.session, status: 'complete' }
    expect((await deliver('checkout.session.completed', unpaidCompletion)).outcome).toBe(
      'awaiting-payment',
    )
    // Expired and failed sessions close the order without a grant.
    const expired = await open(buyer.cookie, 'crystals.pack-2600')
    expect(
      (await deliver('checkout.session.expired', fake.lapse(expired.session.id))).outcome,
    ).toBe('expired')
    const failed = await open(buyer.cookie, 'bundle.legendary')
    expect((await deliver('checkout.session.async_payment_failed', failed.session)).outcome).toBe(
      'payment-failed',
    )
    // Stripe's record shows two units: held for review, not granted.
    const doubled = await open(buyer.cookie, 'bundle.starter')
    fake.lineItems.set(doubled.session.id, [{ price: mapped.get('bundle.starter')!, quantity: 2 }])
    expect(
      (await deliver('checkout.session.completed', fake.pay(doubled.session.id))).outcome,
    ).toBe('line-item-mismatch')
    expect(await orderStatus(doubled.order)).toMatchObject({
      status: 'review',
      status_reason: 'line item mismatch',
    })
    // Stripe's record shows another product's price.
    const swapped = await open(buyer.cookie, 'room.customization')
    fake.lineItems.set(swapped.session.id, [
      { price: mapped.get('crystals.pack-500')!, quantity: 1 },
    ])
    expect(
      (await deliver('checkout.session.completed', fake.pay(swapped.session.id))).outcome,
    ).toBe('line-item-mismatch')
    // Metadata naming another order.
    const crossed = await open(buyer.cookie, premiumPassOffer)
    const paid = fake.pay(crossed.session.id)
    paid.metadata = { ...paid.metadata, order: randomUUID() }
    expect((await deliver('checkout.session.completed', paid)).outcome).toBe('line-item-mismatch')
    for (const o of [unpaid, pending, expired, failed, doubled, swapped, crossed])
      expect(await grants(o.order)).toBe(0)
    expect(await crystals(buyer.account)).toBe(0)
  })

  it('rejects forged, altered, stale and unsigned events without storing them', async () => {
    const buyer = await verifiedBuyer()
    const { order, session } = await open(buyer.cookie, 'crystals.pack-500')
    const paid = fake.pay(session.id)
    const wrongSecret = (payload: string) =>
      Stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_' + 'x'.repeat(24) })
    const stale = (payload: string) =>
      Stripe.webhooks.generateTestHeaderString({
        payload,
        secret: fakeWebhookSecret,
        timestamp: Math.floor(Date.now() / 1000) - 3600,
      })
    const attempts = [
      await deliver('checkout.session.completed', paid, { signed: wrongSecret }),
      await deliver('checkout.session.completed', paid, { signed: stale }),
      await deliver('checkout.session.completed', paid, { signed: () => 't=1,v1=00' }),
    ]
    expect(attempts.map((a) => a.status)).toEqual([400, 400, 400])
    // A body altered after signing.
    const { payload, signature } = fake.event('checkout.session.completed', paid, clock)
    const altered = await fetch(base + '/payments/stripe/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': signature },
      body: payload.replace('"amount_subtotal":499', '"amount_subtotal":1'),
    })
    expect(altered.status).toBe(400)
    const unsigned = await fetch(base + '/payments/stripe/webhook', {
      method: 'POST',
      body: payload,
    })
    expect(unsigned.status).toBe(400)
    const ids = [...attempts.map((a) => a.id), JSON.parse(payload).id as string]
    expect(await db.sql`select 1 from payment_events where event in ${db.sql(ids)}`).toHaveLength(0)
    expect(await grants(order)).toBe(0)
    // Only the webhook skips the browser-origin check, and only because its signature decides.
    const crossSite = { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' }
    const signedCrossSite = await fetch(base + '/payments/stripe/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': signature, ...crossSite },
      body: payload,
    })
    expect(((await signedCrossSite.json()) as { outcome: string }).outcome).toBe('fulfilled')
    const checkoutCrossSite = await fetch(base + '/payments/checkout', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Mutant-Request': '1',
        cookie: buyer.cookie,
        ...crossSite,
      },
      body: JSON.stringify({ offer: 'crystals.pack-500' }),
    })
    expect(checkoutCrossSite.status).toBe(403)
  })

  it('fulfils once under duplicate, concurrent and competing deliveries', async () => {
    const buyer = await verifiedBuyer()
    const { order, session } = await open(buyer.cookie, 'crystals.pack-2600')
    const paid = fake.pay(session.id)
    const id = 'evt_fake_dup_' + randomUUID().slice(0, 8)
    // The same event eight times at once, a different event for the same payment, a status read
    // and a reconciliation run, all concurrently.
    const results = await Promise.all([
      ...Array.from({ length: 8 }, () => deliver('checkout.session.completed', paid, { id })),
      deliver('checkout.session.async_payment_succeeded', paid),
      fetch(base + '/payments/orders/' + order, { headers: { cookie: buyer.cookie } }),
      store.reconcileOrders({ olderThanMs: 0, trigger: 'test' }),
    ])
    const deliveries = results.slice(0, 9) as { status: number; outcome?: string }[]
    expect(deliveries.every((d) => d.status === 200)).toBe(true)
    expect(deliveries.slice(0, 8).filter((d) => d.outcome === 'duplicate')).toHaveLength(7)
    // Redelivery later, as Stripe does when a response is lost.
    expect((await deliver('checkout.session.completed', paid, { id })).outcome).toBe('duplicate')
    expect(await grants(order)).toBe(1)
    expect(await crystals(buyer.account)).toBe(2600)
    expect(await orderStatus(order)).toMatchObject({ status: 'fulfilled' })
    await ledgerClean()
  })

  it('fulfils a delayed payment once it is confirmed', async () => {
    const buyer = await verifiedBuyer()
    const { order, session } = await open(buyer.cookie, 'bundle.legendary')
    // Checkout completes while the payment is still processing.
    const processing = { ...session, status: 'complete' as const }
    fake.sessions.set(session.id, processing as FakeSession)
    expect((await deliver('checkout.session.completed', processing)).outcome).toBe(
      'awaiting-payment',
    )
    expect(await grants(order)).toBe(0)
    advance(60 * 60_000)
    processing.payment_status = 'paid'
    processing.payment_intent = 'pi_delayed' + randomUUID().slice(0, 6)
    expect((await deliver('checkout.session.async_payment_succeeded', processing)).outcome).toBe(
      'fulfilled',
    )
    expect(await grants(order)).toBe(1)
  })

  it('applies events that arrive out of order', async () => {
    const buyer = await verifiedBuyer()
    const { order, session } = await open(buyer.cookie, 'crystals.pack-500')
    const paid = fake.pay(session.id)
    // The refund arrives before the payment it reverses: kept in the inbox, not dropped.
    const refund = {
      id: 're_' + randomUUID().slice(0, 8),
      object: 'refund',
      amount: 499,
      currency: 'usd',
      payment_intent: paid.payment_intent,
      status: 'succeeded',
      reason: 'requested_by_customer',
    }
    const early = await deliver('refund.created', refund)
    expect(early).toMatchObject({ status: 200, outcome: 'queued' })
    expect(await inbox(early.id)).toMatchObject({ state: 'pending', attempts: 1 })
    expect((await deliver('checkout.session.completed', paid)).outcome).toBe('fulfilled')
    // A late expiry for a completed session changes nothing.
    expect(
      (await deliver('checkout.session.expired', { ...paid, status: 'expired' })).outcome,
    ).toBe('ignored')
    advance(60_000)
    expect(await store.drainInbox()).toMatchObject({ applied: 1, failed: 0 })
    expect(await inbox(early.id)).toMatchObject({ state: 'applied', outcome: 'refunded' })
    expect(await orderStatus(order)).toMatchObject({ status: 'refunded' })
    expect(await grants(order)).toBe(1)
    await ledgerClean()
  })

  it('keeps an event through a failed transaction and a Stripe outage, then applies it once', async () => {
    const buyer = await verifiedBuyer()
    const { order, session } = await open(buyer.cookie, 'crystals.pack-1200')
    const paid = fake.pay(session.id)
    await db.sql`insert into fault_injection values ('fail')`
    const first = await deliver('checkout.session.completed', paid)
    expect(first).toMatchObject({ status: 200, outcome: 'queued' })
    const held = await inbox(first.id)
    expect(held).toMatchObject({ state: 'pending', attempts: 1 })
    expect(held!.last_error).toMatch(/injected storage failure/)
    // The whole transaction rolled back: no grant, no ledger entry, order still open.
    expect(await grants(order)).toBe(0)
    expect(await crystals(buyer.account)).toBe(0)
    expect(await orderStatus(order)).toMatchObject({ status: 'open' })
    // Stripe redelivers before the retry is due: nothing more happens.
    expect((await deliver('checkout.session.completed', paid, { id: first.id })).outcome).toBe(
      'duplicate',
    )
    // The storage recovers, but Stripe cannot be reached to confirm: the retry waits again.
    await db.sql`delete from fault_injection`
    fake.failRetrievals = true
    advance(60_000)
    expect(await store.drainInbox()).toMatchObject({ applied: 0, failed: 1 })
    expect(await inbox(first.id)).toMatchObject({ state: 'pending', attempts: 2 })
    fake.failRetrievals = false
    advance(60_000)
    expect(await store.drainInbox()).toMatchObject({ applied: 1, failed: 0 })
    expect(await inbox(first.id)).toMatchObject({ state: 'applied', outcome: 'fulfilled' })
    expect(await grants(order)).toBe(1)
    expect(await crystals(buyer.account)).toBe(1200)
    await ledgerClean()
  })

  it('recovers an event whose server process was killed mid-fulfillment', async () => {
    const buyer = await verifiedBuyer()
    const { order, session } = await open(buyer.cookie, 'crystals.pack-2600')
    const paid = fake.pay(session.id)
    await db.sql`insert into fault_injection values ('hang')`
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', 'apps/server/test/payment-crash-child.ts'],
      {
        env: {
          ...process.env,
          CRASH_DATABASE_URL: db.url,
          CRASH_SCHEMA: db.schema,
          CRASH_STRIPE_PORT: String(fake.port),
          CRASH_PRICE_IDS: JSON.stringify(Object.fromEntries(mapped)),
          CRASH_ORIGIN: origin,
        },
        stdio: ['ignore', 'pipe', 'inherit'],
      },
    )
    const exited = once(child, 'exit')
    try {
      const port = await new Promise<number>((resolve, reject) => {
        child.stdout!.on('data', (chunk: Buffer) => {
          const m = /ready (\d+)/.exec(chunk.toString())
          if (m) resolve(Number(m[1]))
        })
        child.once('exit', () => reject(Error('Child exited before it was ready')))
      })
      const id = 'evt_fake_crash_' + randomUUID().slice(0, 8)
      const inFlight = deliver('checkout.session.completed', paid, {
        target: 'http://127.0.0.1:' + port,
        id,
      }).catch((error: unknown) => error)
      // Wait until the child is inside the fulfillment transaction.
      let backends: { pid: number }[] = []
      for (let i = 0; i < 100 && !backends.length; i++) {
        backends = await db.sql<{ pid: number }[]>`select pid from pg_stat_activity
          where wait_event='PgSleep' and query ilike '%purchase_fulfillments%'`
        if (!backends.length) await new Promise((r) => setTimeout(r, 100))
      }
      expect(backends).toHaveLength(1)
      // The event was committed to the inbox before processing began.
      expect(await inbox(id)).toMatchObject({ state: 'pending' })
      child.kill('SIGKILL')
      await exited
      expect(await inFlight).toBeInstanceOf(Error)
      // The database ends the dead client's session, rolling back its transaction.
      for (const b of backends) await db.sql`select pg_terminate_backend(${b.pid})`
      await db.sql`delete from fault_injection`
      expect(await grants(order)).toBe(0)
      expect(await crystals(buyer.account)).toBe(0)
      expect(await orderStatus(order)).toMatchObject({ status: 'open' })
      // A restarted server's start-up recovery applies it exactly once.
      advance(60_000)
      const restarted = new PaymentStore(db.sql, provider, mapped, origin, now)
      const stop = startPaymentJobs(restarted, { reconcileAgeMs: 0 })
      try {
        for (let i = 0; i < 100 && (await grants(order)) === 0; i++)
          await new Promise((r) => setTimeout(r, 50))
      } finally {
        stop()
      }
      expect(await inbox(id)).toMatchObject({ state: 'applied', outcome: 'fulfilled' })
      expect((await deliver('checkout.session.completed', paid, { id })).outcome).toBe('duplicate')
      expect(await grants(order)).toBe(1)
      expect(await crystals(buyer.account)).toBe(2600)
      await ledgerClean()
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL')
      await db.sql`delete from fault_injection`
    }
  })

  it('fulfils a player who paid and closed the browser when every webhook was lost', async () => {
    const buyer = await verifiedBuyer()
    const { order, session } = await open(buyer.cookie, 'bundle.starter')
    fake.pay(session.id)
    // No webhook, no status read. Too recent for the scheduled run: left alone.
    const early = await store.reconcileOrders({ trigger: 'test' })
    expect(early.orders.some((o) => o.order === order)).toBe(false)
    expect(await grants(order)).toBe(0)
    advance(20 * 60_000)
    // A dry run reports Stripe's view without changing anything.
    const preview = await store.reconcileOrders({ apply: false, trigger: 'test' })
    expect(preview.orders.find((o) => o.order === order)).toMatchObject({
      provider: 'complete',
      paid: true,
      status: 'open',
    })
    expect(await grants(order)).toBe(0)
    const run = await store.reconcileOrders({ trigger: 'test' })
    expect(run.orders.find((o) => o.order === order)).toMatchObject({ status: 'fulfilled' })
    expect(await grants(order)).toBe(1)
    // The late webhook, when it finally arrives, is a no-op.
    expect(
      (await deliver('checkout.session.completed', fake.sessions.get(session.id)!)).outcome,
    ).toBe('ignored')
    expect(await grants(order)).toBe(1)
    // An abandoned session is closed and its product freed.
    const left = await open(buyer.cookie, 'bundle.legendary')
    fake.lapse(left.session.id)
    advance(20 * 60_000)
    await store.reconcileOrders({ trigger: 'test' })
    expect(await orderStatus(left.order)).toMatchObject({ status: 'expired' })
    // A checkout whose creation never finished (the server died before Stripe answered).
    const stranded = randomUUID()
    await db.sql`insert into payment_orders(id,account,product,entitlement_product,provider,mode,amount_minor,currency,status,exclusive_key,created_at,updated_at)
      values(${stranded},${buyer.account},'room.customization','room.customization','stripe','sandbox',299,'usd','open',${buyer.account + '/room.customization'},${clock},${clock})`
    await db.sql`insert into payment_attempts(id,order_id,status,created_at,expires_at,updated_at)
      values(${randomUUID()},${stranded},'creating',${clock},${new Date(clock.getTime() + 3_600_000)},${clock})`
    advance(5 * 60_000)
    expect((await store.reconcileOrders({ trigger: 'test' })).abandoned).toBe(1)
    expect(await orderStatus(stranded)).toMatchObject({
      status: 'failed',
      status_reason: 'checkout never opened',
    })
    const [logged] =
      await db.sql`select trigger,summary from payment_reconciliations order by finished_at desc limit 1`
    expect(logged).toMatchObject({
      trigger: 'test',
      summary: expect.objectContaining({ abandoned: 1 }),
    })
  })

  it('keeps fulfilling and refunding existing orders while new purchases are paused', async () => {
    const buyer = await verifiedBuyer()
    const { order, session } = await open(buyer.cookie, 'crystals.pack-500')
    const paused = new PaymentStore(db.sql, provider, mapped, origin, now, {
      checkoutEnabled: false,
    })
    await paused.verifySetup()
    await expect(paused.checkout(buyer.account, 'crystals.pack-1200', null)).rejects.toMatchObject({
      status: 503,
    })
    expect((await paused.catalog()).some((o) => o.purchasable)).toBe(false)
    // The operator also withdrew the product itself.
    await db.sql`update commercial_products set enabled=false where id='crystals.pack-500'`
    try {
      const paid = fake.pay(session.id)
      // Verified and normalized exactly as the webhook route does.
      const signed = fake.event('checkout.session.completed', paid, clock)
      const parsed = await provider.parseWebhook(Buffer.from(signed.payload), signed.signature)
      expect(await paused.apply(parsed)).toBe('fulfilled')
      const refund = fake.event(
        'refund.created',
        {
          id: 're_paused',
          object: 'refund',
          amount: 499,
          currency: 'usd',
          payment_intent: paid.payment_intent,
          status: 'succeeded',
          reason: null,
        },
        clock,
      )
      expect(
        await paused.apply(
          await provider.parseWebhook(Buffer.from(refund.payload), refund.signature),
        ),
      ).toBe('refunded')
      expect(await orderStatus(order)).toMatchObject({ status: 'refunded' })
    } finally {
      await db.sql`update commercial_products set enabled=true where id='crystals.pack-500'`
    }
  })
})
