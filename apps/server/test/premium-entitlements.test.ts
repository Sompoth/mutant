import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  battlePassDefaults,
  commercialOffers,
  genesisSeason,
  membershipExclusives,
  membershipRewards,
  membershipRules,
  premiumPassOffer,
  vipOffer,
} from '@mutant-io/game-config'
import { testDatabase } from './database.js'
import { FakeStripe, fakePriceIds, fakeSecretKey, fakeWebhookSecret } from './fake-stripe.js'
import { createGameServer } from '../src/server.js'
import { PaymentStore, type MembershipView } from '../src/payments/orders.js'
import { StripeProvider } from '../src/payments/stripe-provider.js'
import { subscribedEvents, webhookPath } from '../src/payments/provider.js'
import { reconcile, reconcilePassClaims } from '../src/progression/schema.js'
import { scheduleSeason, seasonAt } from '../src/progression/season-calendar.js'
import { awardXp } from '../src/progression/season-progress.js'

const origin = 'https://playmutant.io'
// Every offer is mapped here, as an operator would for a sandbox that sells VIP.
const mapped = new Map(commercialOffers.map((o) => [o.id, fakePriceIds.get(o.id)!]))

/**
 * Stage 11.5: the premium Battle Pass and the VIP membership through real HTTP, the real Stripe SDK
 * and adapter against the local Stripe stand-in, signed webhooks and an isolated PostgreSQL schema.
 * The stand-in's `renew` plays the part of a Stripe test clock reaching the end of a period.
 */
describe('premium entitlements', () => {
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
    await db.sql`update commercial_products set enabled=true where id=${vipOffer}`
    store = new PaymentStore(db.sql, provider, mapped, origin, now)
    await store.syncPriceMappings()
    expect(await store.verifySetup()).toEqual([])
    game = createGameServer({
      handleSignals: false,
      progression: db.service,
      payments: store,
      membershipAudience: 'everyone',
    })
    base = await listen(game)
  })
  afterAll(async () => {
    await new Promise<void>((r) => game.httpServer.close(() => r()))
    await fake.close()
    await db.close()
  })
  beforeEach(() => {
    advance(15 * 60_000)
  })

  async function listen(server: ReturnType<typeof createGameServer>) {
    await new Promise<void>((r) => server.httpServer.listen(0, '127.0.0.1', r))
    const a = server.httpServer.address()
    if (!a || typeof a === 'string') throw Error('No listener')
    return 'http://127.0.0.1:' + a.port
  }
  async function verifiedBuyer() {
    const secret = await db.repo.session()
    const account = await db.repo.authenticate(secret)
    await db.sql`insert into identities(account,email,google_sub) values(${account},${randomUUID() + '@example.test'},${randomUUID()})`
    await db.sql`update guest_sessions set authenticated_at=${clock} where account=${account}`
    return { account, cookie: 'mutant_guest=' + secret }
  }
  const headers = (cookie: string) => ({
    'Content-Type': 'application/json',
    'X-Mutant-Request': '1',
    cookie,
  })
  const post = (cookie: string, path: string, body: unknown, at = base) =>
    fetch(at + path, { method: 'POST', headers: headers(cookie), body: JSON.stringify(body) })
  const get = (cookie: string, path: string, at = base) => fetch(at + path, { headers: { cookie } })
  async function open(cookie: string, offer: string, extra: Record<string, unknown> = {}) {
    const r = await post(cookie, '/payments/checkout', {
      offer,
      requestId: randomUUID(),
      ...extra,
    })
    expect(r.status, await r.clone().text()).toBe(200)
    const body = (await r.json()) as { order: string; expiresAt: string }
    const session = [...fake.sessions.values()].find((s) => s.client_reference_id === body.order)!
    return { ...body, session }
  }
  /** Signs and delivers one Stripe event created at `created`; returns the outcome. */
  async function deliver(type: string, object: object, created = clock) {
    const { payload, signature } = fake.event(type, object, created)
    const r = await fetch(base + '/payments/stripe/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': signature },
      body: payload,
    })
    expect(r.status, payload).toBe(200)
    return ((await r.json()) as { outcome: string }).outcome
  }
  async function membership(cookie: string) {
    const r = await get(cookie, '/payments/membership')
    expect(r.status).toBe(200)
    return (await r.json()) as MembershipView
  }
  const inventory = async (account: string) =>
    (await db.sql`select item from inventory where account=${account}`).map((r) => String(r.item))
  const periods = (account: string) =>
    db.sql`select invoice,payment_intent,reward,reward_crystals from subscription_periods where account=${account} order by created_at`
  const subscriptionOf = (order: string) =>
    [...fake.subscriptions.values()].find((s) => s.metadata.order === order)!

  // The Battle Pass cases run first: the membership cases move the clock months ahead.
  describe('premium Battle Pass', () => {
    it('unlocks reached tiers retroactively, keeps claimed rewards and sells once per season', async () => {
      const buyer = await verifiedBuyer()
      const season = (await seasonAt(db.sql, clock))!
      await db.sql.begin((tx) =>
        awardXp(tx, buyer.account, season, 'test-xp', randomUUID(), clock, 520),
      )
      // A free reward claimed before buying stays claimed exactly once.
      await db.repo.claimPass(buyer.account, season.id, 1, 'free')
      const pass = await open(buyer.cookie, premiumPassOffer, { season: season.id })
      expect(await deliver('checkout.session.completed', fake.pay(pass.session.id, clock))).toBe(
        'fulfilled',
      )
      const view = await db.repo.battlePass(buyer.account, season.id)
      expect(view.premium).toBe(true)
      expect(view.tiers[0]!.free.state).toBe('claimed')
      expect(view.tiers.slice(0, 4).map((t) => t.premium.state)).toEqual(Array(4).fill('eligible'))
      // A second purchase for the same season is refused, before and after payment.
      expect(
        (await post(buyer.cookie, '/payments/checkout', { offer: premiumPassOffer })).status,
      ).toBe(409)
      expect(await reconcilePassClaims(db.sql)).toEqual([])
    })

    it('closes sales before the season ends and never grants a pending order to the next season', async () => {
      const current = (await seasonAt(db.sql, clock))!
      const next = genesisSeason(new Date(current.endsAt), 'stage-11-5-next')
      await scheduleSeason(db.sql, next)
      const buyer = await verifiedBuyer()
      const late = await verifiedBuyer()
      const end = Date.parse(current.endsAt)

      // 45 minutes before the end the page is clamped to close at the season's end.
      clock = new Date(end - 45 * 60_000)
      const pending = await open(buyer.cookie, premiumPassOffer)
      expect(Date.parse(pending.expiresAt)).toBe(end)
      expect(pending.session.expires_at).toBe(end / 1000)

      // Inside the cutoff no new premium checkout opens for this season.
      clock = new Date(end - (battlePassDefaults.purchaseCutoffMinutes - 1) * 60_000)
      expect(
        (await post(late.cookie, '/payments/checkout', { offer: premiumPassOffer })).status,
      ).toBe(409)
      expect((await db.repo.battlePass(late.account, current.id)).premiumOffered).toBe(false)

      // Paid in the last minute; the webhook is processed after rollover.
      const paidAt = new Date(end - 60_000)
      fake.pay(pending.session.id, paidAt)
      clock = new Date(end + 10 * 60_000)
      expect((await seasonAt(db.sql, clock))!.id).toBe(next.id)
      expect(
        await deliver('checkout.session.completed', fake.sessions.get(pending.session.id)!, paidAt),
      ).toBe('fulfilled')
      const grants = (
        await db.sql`select product from entitlement_grants where account=${buyer.account}`
      ).map((r) => String(r.product))
      expect(grants).toEqual(['battle-pass.' + current.id])
      expect((await db.repo.battlePass(buyer.account, next.id)).premium).toBe(false)
      expect((await db.repo.battlePass(buyer.account, current.id)).premium).toBe(true)

      // After rollover, a new purchase is for the new season.
      clock = new Date(Date.parse(next.startsAt) + 60_000)
      const nextPass = await open(late.cookie, premiumPassOffer)
      const [row] = await db.sql`select season from payment_orders where id=${nextPass.order}`
      expect(row!.season).toBe(next.id)
    })
  })
  describe('VIP membership', () => {
    it('is hidden from public users until it is approved for their audience', async () => {
      const buyer = await verifiedBuyer()
      for (const audience of ['off', 'testers'] as const) {
        const hidden = createGameServer({
          handleSignals: false,
          progression: db.service,
          payments: store,
          membershipAudience: audience,
        })
        const at = await listen(hidden)
        try {
          const catalog = (await (await get(buyer.cookie, '/payments/catalog', at)).json()) as {
            offers: { id: string }[]
          }
          expect(catalog.offers.map((o) => o.id)).not.toContain(vipOffer)
          expect(catalog.offers.map((o) => o.id)).toContain(premiumPassOffer)
          expect(
            (await post(buyer.cookie, '/payments/checkout', { offer: vipOffer }, at)).status,
          ).toBe(404)
          expect((await get(buyer.cookie, '/payments/membership', at)).status).toBe(404)
        } finally {
          await new Promise<void>((r) => hidden.httpServer.close(() => r()))
        }
      }
      // Production defaults to off; development to everyone.
      const { readMembershipAudience } = await import('../src/payments/http.js')
      expect(readMembershipAudience({ NODE_ENV: 'production' })).toBe('off')
      expect(readMembershipAudience({})).toBe('everyone')
      expect(() => readMembershipAudience({ VIP_MEMBERSHIP: 'yes' })).toThrow()
    })

    it('runs the whole subscription lifecycle from verified events, granting rewards once per paid period', async () => {
      const buyer = await verifiedBuyer()
      const vip = await open(buyer.cookie, vipOffer)
      expect(vip.session.mode).toBe('subscription')

      // Returning from Checkout grants nothing: the status read sees a subscription start only.
      fake.pay(vip.session.id, clock)
      advance(5_000)
      expect((await (await get(buyer.cookie, '/payments/orders/' + vip.order)).json()).status).toBe(
        'paid',
      )
      expect((await membership(buyer.cookie)).active).toBe(false)
      const memberDesigns = [...membershipExclusives, ...membershipRewards].map((d) => d.id)
      expect((await inventory(buyer.account)).filter((i) => memberDesigns.includes(i))).toEqual([])

      // Creation: the first paid invoice grants the period, member designs and the first reward.
      const sub = subscriptionOf(vip.order)
      const first = [...fake.invoices.values()].find((i) => i.subscription === sub.id)!
      // The completion event finds the subscription already recorded by the status read.
      expect(await deliver('checkout.session.completed', fake.sessions.get(vip.session.id)!)).toBe(
        'ignored',
      )
      expect(await deliver('invoice.paid', fake.invoiceObject(first.id))).toBe('fulfilled')
      expect(await deliver('customer.subscription.updated', fake.subscriptionObject(sub.id))).toBe(
        'subscription-active',
      )
      let view = await membership(buyer.cookie)
      expect(view).toMatchObject({
        active: true,
        status: 'active',
        renews: true,
        amountMinor: 499,
        interval: 'month',
        canManageBilling: true,
      })
      expect(view.accessUntil).toBe(new Date(first.periodEnd * 1000).toISOString())
      const owned = await inventory(buyer.account)
      for (const d of membershipExclusives) expect(owned).toContain(d.id)
      expect(owned).toContain(membershipRewards[0]!.id)
      expect(await periods(buyer.account)).toEqual([
        {
          invoice: first.id,
          payment_intent: first.payment_intent,
          reward: membershipRewards[0]!.id,
          reward_crystals: 0,
        },
      ])

      // Duplicate invoice deliveries (a new event ID for the same invoice) grant nothing more.
      expect(await deliver('invoice.paid', fake.invoiceObject(first.id))).toBe('ignored')
      expect(await periods(buyer.account)).toHaveLength(1)

      // Member designs equip while active.
      expect(await db.repo.equip(buyer.account, 'crown-halo', false)).toMatchObject({
        nucleus: 'crown-halo',
      })

      // Renewal: the next paid period grants the next monthly design.
      clock = new Date(first.periodEnd * 1000 + 60_000)
      const second = fake.renew(sub.id)!
      expect(await deliver('invoice.paid', fake.invoiceObject(second.id))).toBe('fulfilled')
      view = await membership(buyer.cookie)
      expect(view.active).toBe(true)
      expect(view.accessUntil).toBe(new Date(second.periodEnd * 1000).toISOString())
      expect(await inventory(buyer.account)).toContain(membershipRewards[1]!.id)

      // Insights are a benefit of an active membership.
      const insights = await get(buyer.cookie, '/payments/membership/insights')
      expect(insights.status).toBe(200)
      expect(await insights.json()).toMatchObject({ days: membershipRules.insightDays })

      // Failed renewal: past_due, and access lasts to the end of the period already paid.
      clock = new Date(second.periodEnd * 1000 + 60_000)
      const failed = fake.renew(sub.id, false)!
      expect(await deliver('customer.subscription.updated', fake.subscriptionObject(sub.id))).toBe(
        'subscription-past_due',
      )
      view = await membership(buyer.cookie)
      expect(view).toMatchObject({ status: 'past_due', active: false, accessUntil: null })
      expect((await get(buyer.cookie, '/payments/membership/insights')).status).toBe(403)
      // Member-only designs stop showing and cannot be equipped; monthly designs stay usable.
      expect(await db.repo.equip(buyer.account, membershipRewards[0]!.id, false)).toEqual({
        skin: membershipRewards[0]!.id,
      })
      await expect(db.repo.equip(buyer.account, 'stardust-wake', false)).rejects.toThrow(
        /VIP membership/,
      )
      expect(await periods(buyer.account)).toHaveLength(2)

      // Recovery: the open invoice is paid later and the membership resumes with one reward.
      advance(2 * 86_400_000)
      fake.payInvoice(failed.id)
      expect(await deliver('invoice.paid', fake.invoiceObject(failed.id))).toBe('fulfilled')
      expect(await deliver('customer.subscription.updated', fake.subscriptionObject(sub.id))).toBe(
        'subscription-active',
      )
      view = await membership(buyer.cookie)
      expect(view).toMatchObject({ status: 'active', active: true })
      expect(await db.repo.equip(buyer.account, 'stardust-wake', false)).toMatchObject({
        nucleus: 'crown-halo',
        trail: 'stardust-wake',
      })
      expect(await periods(buyer.account)).toHaveLength(3)

      // Customer Portal: a Stripe-hosted page that returns to the membership page.
      const portal = await post(buyer.cookie, '/payments/membership/portal', {})
      expect(portal.status).toBe(200)
      expect(((await portal.json()) as { url: string }).url).toMatch(
        /^https:\/\/billing\.stripe\.com\//,
      )
      expect(fake.portalSessions.at(-1)).toEqual({
        customer: sub.customer,
        return_url: origin + '/?membership=1',
      })

      // Cancel at period end, resume, then cancel again: access is never shortened.
      expect(
        (await post(buyer.cookie, '/payments/membership/cancel', { cancel: 'yes' })).status,
      ).toBe(400)
      let changed = await post(buyer.cookie, '/payments/membership/cancel', { cancel: true })
      expect(changed.status).toBe(200)
      expect(await changed.json()).toMatchObject({
        cancelAtPeriodEnd: true,
        renews: false,
        active: true,
      })
      expect(sub.cancel_at_period_end).toBe(true)
      changed = await post(buyer.cookie, '/payments/membership/cancel', { cancel: false })
      expect(await changed.json()).toMatchObject({ cancelAtPeriodEnd: false, renews: true })
      await post(buyer.cookie, '/payments/membership/cancel', { cancel: true })

      // Expiration: the period ends, Stripe deletes the subscription, permanent rewards stay.
      clock = new Date(sub.periodEnd * 1000 + 60_000)
      expect(fake.renew(sub.id)).toBeNull()
      expect(await deliver('customer.subscription.deleted', fake.subscriptionObject(sub.id))).toBe(
        'subscription-canceled',
      )
      view = await membership(buyer.cookie)
      expect(view).toMatchObject({ status: 'canceled', active: false, renews: false })
      for (const reward of membershipRewards.slice(0, 3))
        expect(await inventory(buyer.account)).toContain(reward.id)
      expect(view.rewards.filter((r) => r.kind === 'monthly' && r.owned)).toHaveLength(3)
      expect(
        (await post(buyer.cookie, '/payments/membership/cancel', { cancel: true })).status,
      ).toBe(409)
      // A lapsed member can subscribe again.
      expect((await open(buyer.cookie, vipOffer)).order).not.toBe(vip.order)
      expect(await reconcile(db.sql)).toEqual([])
    })

    it('refunds one billing period without touching the others, and pays crystals once every design is owned', async () => {
      const buyer = await verifiedBuyer()
      // Every monthly design is owned already, so each paid period grants crystals instead.
      for (const d of membershipRewards)
        await db.sql`insert into inventory(account,item) values(${buyer.account},${d.id})`
      const vip = await open(buyer.cookie, vipOffer)
      fake.pay(vip.session.id, clock)
      const sub = subscriptionOf(vip.order)
      await deliver('checkout.session.completed', fake.sessions.get(vip.session.id)!)
      const first = [...fake.invoices.values()].find((i) => i.subscription === sub.id)!
      expect(await deliver('invoice.paid', fake.invoiceObject(first.id))).toBe('fulfilled')
      clock = new Date(first.periodEnd * 1000 + 60_000)
      const second = fake.renew(sub.id)!
      expect(await deliver('invoice.paid', fake.invoiceObject(second.id))).toBe('fulfilled')
      const crystals = async () =>
        Number((await db.sql`select crystals from profiles where id=${buyer.account}`)[0]!.crystals)
      expect(await crystals()).toBe(2 * membershipRules.completeCrystals)
      expect((await periods(buyer.account)).map((p) => p.reward_crystals)).toEqual([
        membershipRules.completeCrystals,
        membershipRules.completeCrystals,
      ])

      // The renewal's payment is refunded: only that period's access ends.
      const refund = (status: string) => ({
        id: 're_period_' + second.id,
        object: 'refund',
        amount: 499,
        currency: 'usd',
        payment_intent: second.payment_intent,
        status,
        reason: 'requested_by_customer',
      })
      expect(await deliver('refund.created', refund('pending'))).toBe('partial-refund')
      expect(await deliver('refund.updated', refund('succeeded'))).toBe('period-refunded')
      expect(await deliver('refund.updated', refund('succeeded'))).toBe('ignored')
      const view = await membership(buyer.cookie)
      expect(view.active).toBe(false)
      expect(view.periods.map((p) => p.refunded)).toEqual([true, false])
      expect(
        (await db.sql`select status from payment_orders where id=${vip.order}`)[0]!.status,
      ).toBe('fulfilled')
      // The first period's grant is untouched.
      const [firstGrant] = await db.sql`select exists(select 1 from entitlement_revocations r
        where r.source=p.entitlement) revoked from subscription_periods p where invoice=${first.id}`
      expect(firstGrant!.revoked).toBe(false)
      expect(await reconcile(db.sql)).toEqual([])
    })
  })
})
