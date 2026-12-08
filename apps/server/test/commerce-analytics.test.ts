import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { vipOffer } from '@mutant-io/game-config'
import { validBrowserBatch, type AnalyticsReport } from '@mutant-io/shared'
import { AnalyticsCollector } from '../src/analytics/collector.js'
import { analyticsReport, reportCsv, reportRange } from '../src/analytics/reports.js'
import { testDatabase } from './database.js'

type Db = Awaited<ReturnType<typeof testDatabase>>
const queue = { recorded: 0, dropped: 0, flushes: 0, failures: 0, pending: 0, lastFlushMs: null }
const at = (day: string, hour = 12) => new Date(`${day}T${String(hour).padStart(2, '0')}:00:00Z`)

/**
 * Stage 11.7 commercial analytics: computed from verified payment records, separated by payment
 * mode and analytics cohort, with tax removed from revenue and documented denominators.
 */
describe('commerce analytics', () => {
  let db: Db
  const now = new Date('2026-03-10T12:00:00Z')
  const report = (payments: 'live' | 'sandbox', cohort: 'player' | 'internal' = 'player') =>
    analyticsReport(
      db.sql,
      reportRange(
        new URLSearchParams({ from: '2026-02-01', to: '2026-03-10', cohort, payments }),
        now,
      ),
      now,
      queue,
      'development',
    )
  let live: AnalyticsReport

  async function person(created = '2026-02-01') {
    const secret = await db.repo.session()
    const account = await db.repo.authenticate(secret)
    await db.sql`update profiles set created_at=${at(created, 9)} where id=${account}`
    return account
  }
  let sequence = 0
  /** A verified (or still open) order, as checkout and the webhook leave it. */
  async function order(
    account: string,
    product: string,
    amount: number,
    o: {
      mode?: 'live' | 'sandbox'
      created: string
      paid?: string
      total?: number
      subscription?: string
    },
  ) {
    const id = randomUUID()
    const intent = o.paid && !o.subscription ? 'pi_c' + ++sequence : null
    await db.sql`insert into payment_orders(id,account,product,entitlement_product,provider,mode,amount_minor,amount_total_minor,currency,status,payment_intent,subscription,created_at,updated_at,paid_at)
      values(${id},${account},${product},${product},'stripe',${o.mode ?? 'live'},${amount},${o.total ?? null},'usd',
        ${o.paid ? 'fulfilled' : 'open'},${intent},${o.subscription ?? null},${at(o.created)},${at(o.created)},${o.paid ? at(o.paid) : null})`
    return { id, intent }
  }
  async function period(account: string, orderId: string, sub: string, paid: string, end: string) {
    const entitlement = randomUUID()
    await db.sql`insert into entitlement_grants(source,account,product,starts_at,ends_at,reason)
      values(${entitlement},${account},${vipOffer},${at(paid)},${at(end)},'membership')`
    await db.sql`insert into subscription_periods(provider,mode,invoice,order_id,account,subscription,payment_intent,amount_minor,currency,period_end,entitlement,reward_crystals,reward,created_at)
      values('stripe','live',${'in_' + ++sequence},${orderId},${account},${sub},${'pi_s' + sequence},549,'usd',${at(end)},${entitlement},0,
        (select id from cosmetic_catalog limit 1),${at(paid)})`
  }

  beforeAll(async () => {
    db = await testDatabase(() => now)
    const c = new AnalyticsCollector(db.sql, () => now, {
      flushMs: 60_000,
      batch: 500,
      capacity: 1000,
    })
    const active = (account: string, day: string) =>
      c.record({ name: 'active_day', account, key: `active_day/${account}/${day}`, at: at(day) })
    // A visited the premium shop, previewed an offer and bought twice; one purchase was refunded.
    const a = await person()
    active(a, '2026-03-02')
    c.record({ name: 'premium_shop_viewed', account: a, at: at('2026-03-02') })
    c.record({
      name: 'premium_offer_previewed',
      account: a,
      detail: 'bundle.starter',
      at: at('2026-03-02'),
    })
    // Stripe Tax added 50 cents: revenue is the 499 price, not the 549 charged.
    await order(a, 'crystals.pack-500', 499, {
      created: '2026-03-02',
      paid: '2026-03-02',
      total: 549,
    })
    const refunded = await order(a, 'crystals.pack-1200', 999, {
      created: '2026-03-04',
      paid: '2026-03-04',
    })
    await db.sql`insert into payment_refunds(provider,mode,refund,order_id,payment_intent,amount_minor,currency,status,created_at,updated_at)
      values('stripe','live','re_1',${refunded.id},${refunded.intent},999,'usd','succeeded',${at('2026-03-05')},${at('2026-03-05')})`
    // A refund still pending changes nothing yet.
    await db.sql`insert into payment_refunds(provider,mode,refund,order_id,payment_intent,amount_minor,currency,status,created_at,updated_at)
      values('stripe','live','re_2',${refunded.id},${refunded.intent},100,'usd','pending',${at('2026-03-05')},${at('2026-03-05')})`
    // A test payment by A: reported only in the sandbox view.
    await order(a, 'crystals.pack-500', 499, {
      mode: 'sandbox',
      created: '2026-03-06',
      paid: '2026-03-06',
    })
    // B visited and started a checkout but never paid.
    const b = await person()
    active(b, '2026-03-03')
    c.record({ name: 'premium_shop_viewed', account: b, at: at('2026-03-03') })
    await order(b, 'crystals.pack-500', 499, { created: '2026-03-03' })
    // C paid, lost a chargeback, then opted out of analytics and deleted the account. Revenue still
    // counts the payment; the visit funnel cannot.
    const cc = await person()
    const disputed = await order(cc, 'crystals.pack-500', 499, {
      created: '2026-03-05',
      paid: '2026-03-05',
    })
    await db.sql`insert into payment_disputes(provider,mode,dispute,order_id,payment_intent,amount_minor,currency,status,reason,created_at,updated_at)
      values('stripe','live','dp_1',${disputed.id},${disputed.intent},499,'usd','lost','fraudulent',${at('2026-03-07')},${at('2026-03-07')})`
    await db.sql`update profiles set analytics_opt_out=true, closed_at=${at('2026-03-08')} where id=${cc}`
    // D subscribed in February, renewed once, then set the membership to cancel.
    const d = await person()
    active(d, '2026-03-01')
    const vip = await order(d, vipOffer, 499, {
      created: '2026-02-01',
      paid: '2026-02-01',
      subscription: 'sub_d',
    })
    await period(d, vip.id, 'sub_d', '2026-02-01', '2026-03-01')
    await period(d, vip.id, 'sub_d', '2026-03-01', '2026-03-31')
    await db.sql`insert into payment_subscriptions(provider,mode,subscription,account,order_id,customer,status,cancel_at_period_end,current_period_end,updated_at)
      values('stripe','live','sub_d',${d},${vip.id},'cus_d','active',true,${at('2026-03-31')},${at('2026-03-09')})`
    // An internal test account's payment never reaches the player report.
    const internal = await person()
    await db.sql`update profiles set analytics_cohort='internal' where id=${internal}`
    active(internal, '2026-03-02')
    await order(internal, 'crystals.pack-2600', 1999, { created: '2026-03-02', paid: '2026-03-02' })
    // Outside the range.
    await order(a, 'crystals.pack-500', 499, { created: '2026-01-10', paid: '2026-01-10' })
    await c.close()
    live = await report('live')
  })
  afterAll(async () => db?.close())

  it('counts revenue from verified payments only, without tax, refunds or lost chargebacks', () => {
    const m = live.commerce
    expect(m.mode).toBe('live')
    expect(m.currency).toBe('usd')
    // A twice, C once, D's two membership months (the 549 invoices carry 50 cents of tax).
    expect(m.payments).toBe(5)
    expect(m.grossMinor).toBe(499 + 999 + 499 + 499 + 499)
    expect(m.refundedMinor).toBe(999)
    expect(m.chargebackMinor).toBe(499)
    expect(m.netMinor).toBe(2995 - 999 - 499)
    expect(m.payers).toBe(3)
    // C is closed and opted out: counted as a payer, outside the activity data.
    expect(m.untrackedPayers).toBe(1)
    expect(m.activePlayers).toBe(3)
    expect(m.arppuMinor).toBe(Math.round(1497 / 3))
    expect(m.arpuMinor).toBe(Math.round(1497 / 3))
    expect(m.refunds).toEqual({ payments: 1, rate: 0.2 })
    expect(m.disputes).toEqual({ payments: 1, rate: 0.2 })
    expect(m.products.find((p) => p.product === 'crystals.pack-1200')).toEqual({
      product: 'crystals.pack-1200',
      payments: 1,
      payers: 1,
      grossMinor: 999,
      refundedMinor: 999,
      netMinor: 0,
    })
    expect(m.products.find((p) => p.product === vipOffer)).toMatchObject({
      payments: 2,
      payers: 1,
      grossMinor: 998,
    })
  })

  it('measures the funnel, repeat purchases and membership retention with stated denominators', () => {
    const m = live.commerce
    expect(m.shopVisitors).toBe(2)
    expect(m.previewers).toBe(1)
    // A's two orders, B's open one, C's and D's membership order.
    expect(m.checkouts).toEqual({ started: 5, starters: 4, completed: 4, rate: 0.8 })
    expect(m.visitorConversion).toEqual({ visitors: 2, converted: 1, rate: 0.5 })
    // Renewals are not repeat purchases: only A bought two orders.
    expect(m.repeat).toEqual({ buyers: 3, repeaters: 1, rate: 0.3333 })
    expect(m.subscriptions).toEqual({
      offered: true,
      subscribers: 1,
      started: 1,
      renewalsDue: 1,
      renewed: 1,
      retention: 1,
      cancellations: 1,
    })
  })

  it('keeps sandbox payments and internal accounts apart from player revenue', async () => {
    const sandbox = (await report('sandbox')).commerce
    expect(sandbox.mode).toBe('sandbox')
    expect(sandbox.payments).toBe(1)
    expect(sandbox.grossMinor).toBe(499)
    expect(sandbox.subscriptions.subscribers).toBe(0)
    const internal = (await report('live', 'internal')).commerce
    expect(internal.payments).toBe(1)
    expect(internal.grossMinor).toBe(1999)
    expect(() => reportRange(new URLSearchParams({ payments: 'test' }), now)).toThrow(
      'UTC date range',
    )
  })

  it('exports one row per product and a totals row', () => {
    const rows = reportCsv(live, 'commerce').trim().split('\n')
    expect(rows[0]).toBe(
      'payment_mode,currency,product,payments,payers,gross_minor,refunded_and_lost_minor,net_minor',
    )
    expect(rows.at(-1)).toBe('live,usd,all,5,3,2995,1498,1497')
  })

  it('accepts premium shop events, with an offer ID only on previews', () => {
    const id = randomUUID()
    expect(validBrowserBatch({ events: [{ id, name: 'premium_shop_viewed' }] })).toBe(true)
    expect(
      validBrowserBatch({
        events: [{ id, name: 'premium_offer_previewed', detail: 'crystals.pack-500' }],
      }),
    ).toBe(true)
    expect(validBrowserBatch({ events: [{ id, name: 'premium_offer_previewed' }] })).toBe(false)
    expect(validBrowserBatch({ events: [{ id, name: 'premium_shop_viewed', detail: 'x' }] })).toBe(
      false,
    )
  })
})
