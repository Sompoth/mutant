import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { commercialOffers } from '@mutant-io/game-config'
import type {
  FinanceDashboard,
  FinanceOrderEvidence,
  FinanceRefundPreview,
} from '@mutant-io/shared'
import { testDatabase } from './database.js'
import { FakeStripe, fakePriceIds, fakeSecretKey, fakeWebhookSecret } from './fake-stripe.js'
import { createGameServer } from '../src/server.js'
import { PaymentStore } from '../src/payments/orders.js'
import { PaymentOperations } from '../src/payments/operations.js'
import { StripeProvider } from '../src/payments/stripe-provider.js'
import { subscribedEvents, webhookPath } from '../src/payments/provider.js'
import { reconcileReversals } from '../src/payments/reversal.js'
import { changeBalance } from '../src/progression/ledger.js'
import { reconcile } from '../src/progression/schema.js'

const origin = 'https://playmutant.io'
const mapped = new Map(commercialOffers.map((o) => [o.id, fakePriceIds.get(o.id)!]))

/**
 * Stage 11.6: refunds, disputes and payment administration through real HTTP, the real Stripe SDK
 * and adapter against the local Stripe stand-in, signed webhooks and an isolated PostgreSQL schema.
 * No real Stripe account is involved.
 */
describe('payment operations', () => {
  let clock = new Date('2026-12-10T12:00:00Z')
  const now = () => clock
  let db: Awaited<ReturnType<typeof testDatabase>>
  let fake: FakeStripe
  let provider: StripeProvider
  let store: PaymentStore
  let game: ReturnType<typeof createGameServer>
  let base: string
  // Read by reference: admins and owners are added as each case creates them.
  const admins = new Set<string>()
  const owners = new Set<string>()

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
    game = createGameServer({
      handleSignals: false,
      progression: db.service,
      payments: store,
      adminEmails: admins,
      paymentOwners: owners,
    })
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
    clock = new Date(clock.getTime() + 86_400_000)
  })

  /** A verified account. `signedInAt` is real time: reauthentication is checked against it. */
  async function account(email = randomUUID() + '@example.test', signedInAt = new Date()) {
    const secret = await db.repo.session()
    const id = await db.repo.authenticate(secret)
    await db.sql`insert into identities(account,email,google_sub) values(${id},${email},${randomUUID()})`
    await db.sql`update guest_sessions set authenticated_at=${signedInAt} where account=${id}`
    return { account: id, email, cookie: 'mutant_guest=' + secret }
  }
  async function owner(signedInAt = new Date()) {
    const email = 'owner-' + randomUUID() + '@example.test'
    admins.add(email)
    const who = await account(email, signedInAt)
    owners.add(who.account)
    return who
  }
  async function admin() {
    const email = 'admin-' + randomUUID() + '@example.test'
    admins.add(email)
    return account(email)
  }
  const headers = (cookie: string) => ({
    'Content-Type': 'application/json',
    'X-Mutant-Request': '1',
    cookie,
  })
  const post = (cookie: string, path: string, body: unknown) =>
    fetch(base + path, { method: 'POST', headers: headers(cookie), body: JSON.stringify(body) })
  const get = (cookie: string, path: string) => fetch(base + path, { headers: { cookie } })
  async function ok<T>(r: Promise<Response>): Promise<T> {
    const res = await r
    expect(res.status, await res.clone().text()).toBe(200)
    return (await res.json()) as T
  }
  async function deliver(type: string, object: object) {
    const { payload, signature } = fake.event(type, object, clock)
    const r = await fetch(base + '/payments/stripe/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': signature },
      body: payload,
    })
    expect(r.status, payload).toBe(200)
    return ((await r.json()) as { outcome: string }).outcome
  }
  /** Opens checkout, pays it on the stand-in and delivers the signed completion. */
  async function buy(cookie: string, offer: string) {
    const r = await post(cookie, '/payments/checkout', { offer, requestId: randomUUID() })
    expect(r.status, await r.clone().text()).toBe(200)
    const { order } = (await r.json()) as { order: string }
    const session = [...fake.sessions.values()].find((s) => s.client_reference_id === order)!
    const paid = fake.pay(session.id, clock)
    expect(await deliver('checkout.session.completed', paid)).toBe('fulfilled')
    return { order, paymentIntent: paid.payment_intent! }
  }
  const wallet = async (id: string) => {
    const [w] = await db.sql`select coins,crystals from profiles where id=${id}`
    return { coins: Number(w!.coins), crystals: Number(w!.crystals) }
  }
  const owned = async (id: string) =>
    (await db.sql`select item from inventory where account=${id}`).map((r) => String(r.item))
  const earn = (id: string, crystals: number) =>
    db.sql.begin((tx) => changeBalance(tx, id, 'crystals', crystals, 'battle-pass', randomUUID()))
  /** A crystal cosmetic bought in the shop, recorded as `buyCosmetic` records it. */
  async function spend(id: string, maxPrice: number) {
    const [item] = await db.sql`select id,price from cosmetic_catalog where currency='crystals'
      and price<=${maxPrice} and id not in (select item from inventory where account=${id})
      order by price desc limit 1`
    const purchase = randomUUID()
    await db.sql.begin(async (tx) => {
      await tx`insert into cosmetic_purchases(id,account,item,currency,price,collection,ledger_source,purchased_at)
        values(${purchase},${id},${item!.id},'crystals',${item!.price},'test',${purchase},${clock})`
      await changeBalance(tx, id, 'crystals', -Number(item!.price), 'cosmetic-purchase', purchase)
      await tx`insert into inventory(account,item) values(${id},${item!.id})`
    })
    return { item: String(item!.id), price: Number(item!.price) }
  }
  const preview = (cookie: string, body: Record<string, unknown>) =>
    post(cookie, '/admin/finance/refund/preview', {
      policy: 'accidental-purchase',
      reason: 'Bought by mistake',
      amountMinor: null,
      ...body,
    })
  async function refund(cookie: string, body: Record<string, unknown>) {
    const p = await ok<FinanceRefundPreview>(preview(cookie, body))
    const done = await ok<{ status: string; refund: string }>(
      post(cookie, '/admin/finance/refund/confirm', {
        request: p.request,
        confirmation: p.confirmation,
      }),
    )
    return { ...p, ...done }
  }
  async function audit(cookie: string) {
    return (await ok<{ action: string; target: string | null }[]>(get(cookie, '/admin/audit'))).map(
      (a) => a.action,
    )
  }

  it('refuses payment tools to players, other admins, stale sign-ins and unconfirmed refunds', async () => {
    const buyer = await account()
    const { order, paymentIntent } = await buy(buyer.cookie, 'crystals.pack-500')
    const helper = await admin()
    const boss = await owner()
    const stale = await owner(new Date(Date.now() - 20 * 60_000))

    // Players and admins who are not payment owners see the same 404 as a missing route.
    for (const who of [buyer, helper]) {
      expect((await get(who.cookie, '/admin/finance/dashboard')).status).toBe(404)
      expect((await get(who.cookie, '/admin/finance/order?id=' + order)).status).toBe(404)
      expect((await get(who.cookie, '/admin/orders')).status).toBe(404)
      expect((await preview(who.cookie, { order, paymentIntent })).status).toBe(404)
    }
    expect(
      (await ok<{ paymentOwner: boolean }>(get(helper.cookie, '/admin/me'))).paymentOwner,
    ).toBe(false)
    // An owner whose sign-in is older than 15 minutes can read but not act.
    await ok(get(stale.cookie, '/admin/finance/order?id=' + order))
    const old = await preview(stale.cookie, { order, paymentIntent })
    expect(old.status).toBe(401)
    expect(((await old.json()) as { error: string }).error).toBe(
      'Sign in again to confirm this action.',
    )

    // A refund is never sent without the exact confirmation, and only by the owner who asked.
    const p = await ok<FinanceRefundPreview>(preview(boss.cookie, { order, paymentIntent }))
    expect(p).toMatchObject({ amountMinor: 499, fullRefund: true, confirmation: 'REFUND 4.99 USD' })
    expect(p.impact).toEqual([
      expect.objectContaining({
        product: 'crystals.pack-500',
        crystalsOwed: 500,
        crystalsAvailable: 500,
      }),
    ])
    const confirm = (cookie: string, confirmation: string) =>
      post(cookie, '/admin/finance/refund/confirm', { request: p.request, confirmation })
    expect((await confirm(boss.cookie, 'REFUND 4.99')).status).toBe(400)
    const other = await owner()
    expect((await confirm(other.cookie, p.confirmation)).status).toBe(403)
    expect((await confirm(helper.cookie, p.confirmation)).status).toBe(404)
    expect(fake.refunds.size).toBe(0)
    expect(await wallet(buyer.account)).toMatchObject({ crystals: 500 })
    // Out-of-policy reasons and amounts are refused before anything is recorded.
    expect((await preview(boss.cookie, { order, paymentIntent, policy: 'because' })).status).toBe(
      400,
    )
    expect((await preview(boss.cookie, { order, paymentIntent, amountMinor: 500 })).status).toBe(
      409,
    )
    expect(await audit(boss.cookie)).toEqual(
      expect.arrayContaining(['finance.refund-preview', 'finance.refund-refused']),
    )
  })

  it('refunds in full once, reversing only what the purchase gave, through duplicate events', async () => {
    const buyer = await account()
    const boss = await owner()
    await earn(buyer.account, 25)
    const { order, paymentIntent } = await buy(buyer.cookie, 'bundle.starter')
    const before = await owned(buyer.account)
    expect(before).toEqual(expect.arrayContaining(['reef-lattice', 'ember-core', 'bubble-wake']))
    expect((await wallet(buyer.account)).crystals).toBe(85)

    const done = await refund(boss.cookie, { order, paymentIntent })
    expect(done).toMatchObject({ amountMinor: 199, fullRefund: true, status: 'succeeded' })
    // One Stripe refund, keyed by the request so a retry can never refund twice.
    expect(fake.refunds.size).toBe(1)
    const sent = fake.creates.at(-1)!
    expect(sent.idempotencyKey).toBe('refund-' + done.request)
    expect(sent.params['metadata[request]']).toBe(done.request)
    expect(JSON.stringify(sent.params)).not.toContain(buyer.email)

    // The purchase is reversed at once; the 25 earned crystals and earlier designs stay.
    const [o] = await db.sql`select status from payment_orders where id=${order}`
    expect(o!.status).toBe('refunded')
    expect((await wallet(buyer.account)).crystals).toBe(25)
    expect(await owned(buyer.account)).not.toEqual(expect.arrayContaining(['reef-lattice']))

    // Stripe's own refund events then arrive, twice. Nothing changes again.
    const r = fake.refunds.get(done.refund)!
    await deliver('refund.created', r)
    await deliver('refund.updated', r)
    await deliver('refund.updated', r)
    expect((await wallet(buyer.account)).crystals).toBe(25)
    expect(await db.sql`select 1 from economy_reversals where order_id=${order}`).toHaveLength(1)
    expect(
      await db.sql`select 1 from currency_ledger where account=${buyer.account} and reason='refund-reversal'`,
    ).toHaveLength(1)
    // History is kept: the grant, its fulfillment ledger entry and the refund all remain.
    expect(
      await db.sql`select 1 from currency_ledger where account=${buyer.account} and reason='product-fulfillment'`,
    ).toHaveLength(1)
    const evidence = await ok<FinanceOrderEvidence>(
      get(boss.cookie, '/admin/finance/order?id=' + order),
    )
    expect(evidence.refundable[0]!.remainingMinor).toBe(0)
    expect(evidence.grants[0]!.reversal).toMatchObject({
      cause: 'refund',
      crystalsOwed: 60,
      crystalsReversed: 60,
    })
    expect(evidence.refundRequests[0]).toMatchObject({
      status: 'succeeded',
      policy: 'accidental-purchase',
    })
    // Nothing further is refundable.
    expect((await preview(boss.cookie, { order, paymentIntent })).status).toBe(409)
    expect(await reconcile(db.sql)).toEqual([])
    expect(await reconcileReversals(db.sql)).toEqual([])
    expect(await audit(boss.cookie)).toEqual(expect.arrayContaining(['finance.refund']))
  })

  it('takes nothing back for a partial refund, then reverses the rest when refunded in full', async () => {
    const buyer = await account()
    const boss = await owner()
    const { order, paymentIntent } = await buy(buyer.cookie, 'crystals.pack-500')
    const part = await refund(boss.cookie, { order, paymentIntent, amountMinor: 100 })
    expect(part).toMatchObject({ fullRefund: false, confirmation: 'REFUND 1.00 USD' })
    expect(part.impact).toEqual([])
    expect((await wallet(buyer.account)).crystals).toBe(500)
    const [o] = await db.sql`select status from payment_orders where id=${order}`
    expect(o!.status).toBe('fulfilled')

    const rest = await refund(boss.cookie, { order, paymentIntent })
    expect(rest).toMatchObject({ amountMinor: 399, fullRefund: true })
    expect((await wallet(buyer.account)).crystals).toBe(0)
    expect((await preview(boss.cookie, { order, paymentIntent, amountMinor: 1 })).status).toBe(409)
  })

  it('never goes negative when crystals were spent, and opens a review case for the rest', async () => {
    const buyer = await account()
    const boss = await owner()
    await earn(buyer.account, 30)
    const { order, paymentIntent } = await buy(buyer.cookie, 'crystals.pack-500')
    const spent = await spend(buyer.account, 500)
    expect(spent.price).toBeGreaterThan(0)
    const p = await ok<FinanceRefundPreview>(preview(boss.cookie, { order, paymentIntent }))
    expect(p.impact[0]).toMatchObject({ crystalsOwed: 500, crystalsAvailable: 500 - spent.price })
    await ok(
      post(boss.cookie, '/admin/finance/refund/confirm', {
        request: p.request,
        confirmation: p.confirmation,
      }),
    )

    // Only the unspent purchased crystals are taken; the 30 earned crystals stay.
    expect((await wallet(buyer.account)).crystals).toBe(30)
    const cases = await ok<{ id: string; kind: string; amount: number; order: string }[]>(
      get(boss.cookie, '/admin/finance/cases'),
    )
    const c = cases.find((x) => x.order === order)!
    expect(c).toMatchObject({ kind: 'spent-crystals', amount: spent.price })
    expect(await reconcileReversals(db.sql)).toEqual([])

    // Recovery refunds the cosmetic bought with them and takes back only what that returned.
    const resolved = await ok<{ status: string; recovered: number }>(
      post(boss.cookie, '/admin/finance/case/resolve', {
        case: c.id,
        resolution: 'recovered',
        note: 'Refunded the cosmetic bought with refunded crystals',
      }),
    )
    expect(resolved).toMatchObject({ status: 'resolved', recovered: spent.price })
    expect((await wallet(buyer.account)).crystals).toBe(30)
    expect(await owned(buyer.account)).not.toContain(spent.item)
    expect(await reconcile(db.sql)).toEqual([])
    // A resolved case cannot be resolved again; resolutions are audited.
    expect(
      (
        await post(boss.cookie, '/admin/finance/case/resolve', {
          case: c.id,
          resolution: 'no-action',
          note: 'x',
        })
      ).status,
    ).toBe(409)
    expect(await audit(boss.cookie)).toEqual(expect.arrayContaining(['finance.case-recovered']))
  })

  it('records disputes for review, restricts purchases only temporarily, and reverses a lost one', async () => {
    const buyer = await account()
    const boss = await owner()
    const { order, paymentIntent } = await buy(buyer.cookie, 'bundle.legendary')
    const dispute = fake.openDispute(paymentIntent)
    expect(await deliver('charge.dispute.created', dispute)).toBe('disputed')
    // Stripe may send the same state again in another event: one case, one record.
    expect(await deliver('charge.dispute.updated', dispute)).toBe('disputed')

    const evidence = await ok<FinanceOrderEvidence>(
      get(boss.cookie, '/admin/finance/order?id=' + order),
    )
    expect(evidence.status).toBe('disputed')
    expect(evidence.cases).toEqual([expect.objectContaining({ kind: 'dispute', status: 'open' })])
    expect(evidence.grants[0]).toMatchObject({ product: 'bundle.legendary', revokedAt: null })
    expect(evidence.accountActivity).toMatchObject({ verified: true, otherOrders: 0 })
    expect(evidence.receipt).toBe(true)
    // Evidence never carries card numbers or credentials.
    const text = JSON.stringify(evidence)
    expect(text).not.toMatch(/\b\d{13,19}\b/)
    expect(text).not.toMatch(/sk_(test|live)_|whsec_/)
    // A dispute alone does not restrict or ban the player.
    expect(
      await db.sql`select 1 from purchase_restrictions where account=${buyer.account}`,
    ).toHaveLength(0)
    expect(
      await db.sql`select 1 from social_players where account=${buyer.account} and restricted`,
    ).toHaveLength(0)

    // An owner may restrict new purchases, for at most 90 days. Play is unaffected.
    const tooLong = await post(boss.cookie, '/admin/finance/restrict', {
      account: buyer.account,
      days: 365,
      reason: 'Open dispute',
    })
    expect(tooLong.status).toBe(400)
    const { id } = await ok<{ id: string }>(
      post(boss.cookie, '/admin/finance/restrict', {
        account: buyer.account,
        days: 7,
        reason: 'Open dispute',
      }),
    )
    const blocked = await post(buyer.cookie, '/payments/checkout', {
      offer: 'crystals.pack-500',
      requestId: randomUUID(),
    })
    expect(blocked.status).toBe(403)

    // The bank decides for the cardholder: access and the designs are taken back.
    expect(await deliver('charge.dispute.closed', fake.closeDispute(dispute.id, 'lost'))).toBe(
      'charged-back',
    )
    expect(await owned(buyer.account)).not.toContain('abyssal-bloom')
    const [rev] = await db.sql`select cause from economy_reversals where order_id=${order}`
    expect(rev!.cause).toBe('chargeback')

    await ok(post(boss.cookie, '/admin/finance/lift', { restriction: id }))
    expect(
      (
        await post(buyer.cookie, '/payments/checkout', {
          offer: 'crystals.pack-500',
          requestId: randomUUID(),
        })
      ).status,
    ).toBe(200)
    expect(await audit(boss.cookie)).toEqual(
      expect.arrayContaining(['finance.restrict', 'finance.lift']),
    )
  })

  it('recovers after a restart: missed refunds, unsent refunds and undelivered purchases', async () => {
    const buyer = await account()
    const boss = await owner()
    // A refund made in the Stripe Dashboard whose webhook never arrived.
    const missed = await buy(buyer.cookie, 'crystals.pack-500')
    await provider.createRefund({
      paymentIntent: missed.paymentIntent,
      amount: 499,
      idempotencyKey: 'dashboard-' + randomUUID(),
      metadata: { order: missed.order, request: 'dashboard' },
    })
    // A portal refund that Stripe did not accept.
    const unsent = await buy(buyer.cookie, 'crystals.pack-1200')
    fake.failRefunds = true
    const p = await ok<FinanceRefundPreview>(preview(boss.cookie, unsent))
    const failed = await post(boss.cookie, '/admin/finance/refund/confirm', {
      request: p.request,
      confirmation: p.confirmation,
    })
    expect(failed.status).toBe(503)
    fake.failRefunds = false
    expect(fake.refunds.size).toBeGreaterThan(0)
    const undelivered = await post(buyer.cookie, '/payments/checkout', {
      offer: 'crystals.pack-500',
      requestId: randomUUID(),
    })
    const { order: pendingOrder } = (await undelivered.json()) as { order: string }
    const session = [...fake.sessions.values()].find((s) => s.client_reference_id === pendingOrder)!
    // A payment whose completion webhook was lost.
    fake.pay(session.id, clock)

    // A new process: fresh store and operations over the same database.
    const restarted = new PaymentStore(db.sql, provider, mapped, origin, now)
    const ops = new PaymentOperations(db.sql, restarted, now)
    const crystals = (await wallet(buyer.account)).crystals
    const synced = await restarted.syncPayment(missed.order)
    expect(synced.applied).toBe(1)
    expect((await wallet(buyer.account)).crystals).toBe(crystals - 500)
    expect((await restarted.syncPayment(missed.order)).applied).toBe(0)

    const retried = await ops.retryRefund(boss.account, p.request)
    expect(retried.status).toBe('succeeded')
    await expect(ops.retryRefund(boss.account, p.request)).rejects.toThrow()
    expect(fake.creates.filter((c) => c.idempotencyKey === 'refund-' + p.request)).toHaveLength(2)
    expect([...fake.refunds.values()].filter((r) => r.metadata.request === p.request)).toHaveLength(
      1,
    )

    // The paid checkout whose webhook was lost is found and delivered by a sync.
    const before = (await wallet(buyer.account)).crystals
    const pending = await restarted.syncPayment(pendingOrder)
    expect(pending.checkout).toBe('complete')
    expect((await wallet(buyer.account)).crystals).toBe(before + 500)
    // A delivered order is never delivered twice.
    await expect(restarted.retryFulfillment(pendingOrder)).rejects.toThrow('not delivered')
    expect(await reconcile(db.sql)).toEqual([])
    expect(await reconcileReversals(db.sql)).toEqual([])
  })

  it('reports only recorded figures, filtered by dates and product, with verified fees', async () => {
    clock = new Date('2027-06-01T12:00:00Z')
    const buyer = await account()
    const boss = await owner()
    const a = await buy(buyer.cookie, 'crystals.pack-500')
    await buy(buyer.cookie, 'crystals.pack-1200')
    await refund(boss.cookie, { ...a, amountMinor: 200 })
    await post(buyer.cookie, '/payments/checkout', {
      offer: 'crystals.pack-2600',
      requestId: randomUUID(),
    })
    const range = '/admin/finance/dashboard?from=2027-06-01&to=2027-06-30'
    let d = await ok<FinanceDashboard>(get(boss.cookie, range))
    expect(d.payments).toEqual({ count: 2, gross: [{ currency: 'usd', amountMinor: 1498 }] })
    expect(d.orders).toMatchObject({ pending: 1, failed: 0, fulfilled: 2, unfulfilled: 0 })
    expect(d.refunds).toMatchObject({ succeeded: 1, pending: 0, failed: 0 })
    expect(d.refunds.amount).toEqual([{ currency: 'usd', amountMinor: 200 }])
    // Fees are never estimated: until Stripe reports them, net is marked incomplete.
    expect(d.fees).toMatchObject({ verifiedPayments: 0, unverifiedPayments: 2 })
    expect(d.net.feesComplete).toBe(false)

    fake.unsettled.add(a.paymentIntent)
    const first = await ok<{ verified: number; unavailable: number }>(
      post(boss.cookie, '/admin/finance/fees', {}),
    )
    expect(first.unavailable).toBeGreaterThanOrEqual(1)
    fake.unsettled.delete(a.paymentIntent)
    await ok(post(boss.cookie, '/admin/finance/fees', {}))
    d = await ok<FinanceDashboard>(get(boss.cookie, range))
    const fees = Math.round(499 * 0.029) + 30 + Math.round(999 * 0.029) + 30
    expect(d.fees).toMatchObject({ verifiedPayments: 2, unverifiedPayments: 0 })
    expect(d.fees.amount).toEqual([{ currency: 'usd', amountMinor: fees }])
    expect(d.net).toEqual({
      amount: [{ currency: 'usd', amountMinor: 1498 - 200 - fees }],
      feesComplete: true,
    })
    expect(d.products.map((p) => [p.product, p.sales])).toEqual([
      ['crystals.pack-1200', 1],
      ['crystals.pack-500', 1],
    ])

    const only = await ok<FinanceDashboard>(get(boss.cookie, range + '&product=crystals.pack-500'))
    expect(only.payments.count).toBe(1)
    const empty = await ok<FinanceDashboard>(
      get(boss.cookie, '/admin/finance/dashboard?from=2027-05-01&to=2027-05-31'),
    )
    expect(empty.payments).toEqual({ count: 0, gross: [] })

    // Search by provider ID or email finds the order.
    for (const term of [a.paymentIntent, buyer.email, a.order])
      expect(
        (
          await ok<{ id: string }[]>(
            get(boss.cookie, '/admin/finance/search?q=' + encodeURIComponent(term)),
          )
        ).map((o) => o.id),
      ).toContain(a.order)
  })
})
