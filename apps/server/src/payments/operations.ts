import { randomUUID } from 'node:crypto'
import type { Sql } from 'postgres'
import { commercialOffersById, productsById } from '@mutant-io/game-config'
import type {
  FinanceCase,
  FinanceDashboard,
  FinanceGrant,
  FinanceMoney,
  FinanceOrderEvidence,
  FinanceRefundPreview,
  FinanceRefundRequest,
  FinanceRestriction,
  AdminOrderDetail,
  AdminOrderRow,
} from '@mutant-io/shared'
import { AccountError } from '../progression/contracts.js'
import { changeBalance } from '../progression/ledger.js'
import type { PaymentStore } from './orders.js'
import { grantContents, spentSince, unspentPurchased } from './reversal.js'

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v))
const bad = (message: string) => new AccountError(400, message)
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** A previewed refund must be confirmed within this time. */
const previewMinutes = 10

/**
 * Reasons an owner may refund for, from docs/refund-policy.md. Every refund names one, and its
 * effect on the economy depends only on whether the payment is refunded in full.
 */
export const refundPolicies = [
  'duplicate-charge',
  'not-delivered',
  'accidental-purchase',
  'service-issue',
  'unauthorized',
  'goodwill',
] as const
export type RefundPolicy = (typeof refundPolicies)[number]

function sumBy(rows: readonly Record<string, unknown>[]): FinanceMoney[] {
  const totals = new Map<string, number>()
  for (const r of rows)
    totals.set(String(r.currency), (totals.get(String(r.currency)) ?? 0) + Number(r.amount))
  return [...totals].map(([currency, amountMinor]) => ({ currency, amountMinor }))
}
function subtract(base: FinanceMoney[], ...parts: FinanceMoney[][]): FinanceMoney[] {
  const totals = new Map(base.map((m) => [m.currency, m.amountMinor]))
  for (const list of parts)
    for (const m of list) totals.set(m.currency, (totals.get(m.currency) ?? 0) - m.amountMinor)
  return [...totals].map(([currency, amountMinor]) => ({ currency, amountMinor }))
}
export function orderRow(o: Record<string, unknown>): AdminOrderRow {
  return {
    id: String(o.id),
    account: String(o.account),
    product: String(o.product),
    mode: String(o.mode),
    amountMinor: Number(o.amount_minor),
    currency: String(o.currency),
    status: String(o.status),
    statusReason: (o.status_reason as string | null) ?? null,
    createdAt: iso(o.created_at)!,
    updatedAt: iso(o.updated_at)!,
  }
}
const money = (minor: number, currency: string) =>
  (minor / 100).toFixed(2) + ' ' + currency.toUpperCase()

/**
 * Stage 11.6 payment administration for owners: figures from recorded payments, investigation,
 * refunds through the provider, economy reversal review, disputes, purchase restrictions and
 * recovery. Authorization, reauthentication and the audit log are the caller's (AdminHttp).
 */
export class PaymentOperations {
  constructor(
    readonly sql: Sql,
    readonly store: PaymentStore | null,
    readonly now: () => Date = () => new Date(),
  ) {}

  private get mode() {
    return this.store?.mode ?? 'sandbox'
  }
  private requireStore() {
    if (!this.store) throw new AccountError(409, 'Payments are not enabled on this server.')
    return this.store
  }

  /** Totals for paid one-time orders and paid membership invoices in `[from, to)`. */
  async dashboard(range: {
    from: Date
    to: Date
    product: string | null
  }): Promise<FinanceDashboard> {
    const { from, to } = range
    if (!(from < to) || to.getTime() - from.getTime() > 400 * 86_400_000)
      throw bad('Choose a date range of up to 400 days.')
    const product = range.product
    if (product && !commercialOffersById.has(product)) throw bad('Unknown product.')
    const mode = this.mode
    const payments = await this.sql`
      select o.product, o.amount_minor amount, o.currency, o.payment_intent pi from payment_orders o
        where o.mode=${mode} and o.subscription is null and o.paid_at>=${from} and o.paid_at<${to}
        and o.status not in ('open','failed','expired') and (${product}::text is null or o.product=${product})
      union all
      select o.product, p.amount_minor, p.currency, p.payment_intent from subscription_periods p
        join payment_orders o on o.id=p.order_id
        where p.mode=${mode} and p.created_at>=${from} and p.created_at<${to}
        and (${product}::text is null or o.product=${product})`
    const intents = payments
      .map((p) => p.pi)
      .filter(Boolean)
      .map(String)
    const fees = intents.length
      ? await this.sql`select payment_intent,fee_minor amount,currency from payment_fees
          where mode=${mode} and payment_intent in ${this.sql(intents)}`
      : []
    const refunds = await this
      .sql`select r.status,r.amount_minor amount,r.currency,o.product from payment_refunds r
      join payment_orders o on o.id=r.order_id
      where r.mode=${mode} and r.created_at>=${from} and r.created_at<${to}
      and (${product}::text is null or o.product=${product})`
    const disputes = await this
      .sql`select d.status,d.amount_minor amount,d.currency from payment_disputes d
      join payment_orders o on o.id=d.order_id
      where d.mode=${mode} and d.created_at>=${from} and d.created_at<${to}
      and (${product}::text is null or o.product=${product})`
    const [orders] = await this.sql`select
      count(*) filter (where status='open' and created_at>=${from} and created_at<${to})::int pending,
      count(*) filter (where status in ('failed','expired') and created_at>=${from} and created_at<${to})::int failed,
      count(*) filter (where subscription is null and status in ('paid','review') and paid_at>=${from} and paid_at<${to})::int unfulfilled
      from payment_orders where mode=${mode} and (${product}::text is null or product=${product})`
    const [fulfilled] = await this.sql`select count(*)::int n from purchase_fulfillments f
      join payment_orders o on o.id=f.order_id
      where o.mode=${mode} and f.fulfilled_at>=${from} and f.fulfilled_at<${to}
      and (${product}::text is null or o.product=${product})`
    const gross = sumBy(payments)
    const refunded = sumBy(refunds.filter((r) => r.status === 'succeeded'))
    const lost = sumBy(disputes.filter((d) => d.status === 'lost'))
    const feeTotal = sumBy(fees)
    const products = [...new Set(payments.map((p) => String(p.product)))].sort().map((id) => ({
      product: id,
      sales: payments.filter((p) => p.product === id).length,
      gross: sumBy(payments.filter((p) => p.product === id)),
      refunded: sumBy(refunds.filter((r) => r.product === id && r.status === 'succeeded')),
    }))
    return {
      mode,
      from: from.toISOString(),
      to: to.toISOString(),
      product,
      payments: { count: payments.length, gross },
      orders: {
        pending: Number(orders!.pending),
        failed: Number(orders!.failed),
        fulfilled: Number(fulfilled!.n),
        unfulfilled: Number(orders!.unfulfilled),
      },
      refunds: {
        succeeded: refunds.filter((r) => r.status === 'succeeded').length,
        pending: refunds.filter((r) => r.status === 'pending' || r.status === 'requires_action')
          .length,
        failed: refunds.filter((r) => r.status === 'failed' || r.status === 'canceled').length,
        amount: refunded,
      },
      disputes: {
        open: disputes.filter((d) => d.status !== 'won' && d.status !== 'lost').length,
        won: disputes.filter((d) => d.status === 'won').length,
        lost: disputes.filter((d) => d.status === 'lost').length,
        lostAmount: lost,
      },
      fees: {
        verifiedPayments: fees.length,
        unverifiedPayments: payments.length - fees.length,
        amount: feeTotal,
      },
      net: {
        amount: subtract(gross, refunded, lost, feeTotal),
        feesComplete: fees.length === payments.length,
      },
      products,
    }
  }

  /**
   * Finds orders by order or account ID, an email address, or a provider ID: payment intent,
   * Checkout session, customer, subscription, invoice, refund or dispute.
   */
  async search(term: string, status: string | null, product: string | null) {
    const t = term.trim()
    if (t.length > 254) throw bad('Search term too long.')
    const filter = status && status !== 'all' ? status : null
    const prod = product && product !== 'all' ? product : null
    let ids: string[] | null = null
    if (t) {
      const found = await this.sql`
        select id from payment_orders where (${uuid.test(t)} and (id::text=${t} or account::text=${t}))
          or payment_intent=${t} or customer=${t} or subscription=${t}
        union select order_id from payment_attempts where provider_session=${t}
        union select order_id from subscription_periods where payment_intent=${t} or invoice=${t}
        union select order_id from purchase_fulfillments where invoice=${t}
        union select order_id from payment_refunds where refund=${t} and order_id is not null
        union select order_id from payment_disputes where dispute=${t} and order_id is not null
        union select o.id from payment_orders o join identities i on i.account=o.account where lower(i.email)=${t.toLowerCase()}`
      ids = found.map((r) => String(r.id))
      if (!ids.length) return []
    }
    const rows = await this.sql`select * from payment_orders
      where mode=${this.mode} and (${filter}::text is null or status=${filter})
      and (${prod}::text is null or product=${prod})
      and (${ids === null} or id in ${this.sql(ids ?? [randomUUID()])})
      order by created_at desc limit 100`
    return rows.map(orderRow)
  }

  /**
   * The payments of an order and what remains refundable on each: the amount less succeeded and
   * pending refunds, and less confirmed requests the provider has not reported yet. With `except`,
   * that request is left out, so a confirmation can check that it still fits.
   */
  private async refundable(orderId: string, except: string | null = null) {
    const [order] = await this.sql`select * from payment_orders where id=${orderId}`
    if (!order) throw new AccountError(404, 'No such order.')
    const payments: { paymentIntent: string; invoice: string | null; amountMinor: number }[] = []
    if (order.payment_intent && !order.subscription)
      payments.push({
        paymentIntent: String(order.payment_intent),
        invoice: null,
        // The charged total, which includes tax when Stripe Tax added any.
        amountMinor: Number(order.amount_total_minor ?? order.amount_minor),
      })
    for (const p of await this
      .sql`select invoice,payment_intent,amount_minor from subscription_periods
      where order_id=${orderId} and payment_intent is not null order by created_at`)
      payments.push({
        paymentIntent: String(p.payment_intent),
        invoice: String(p.invoice),
        amountMinor: Number(p.amount_minor),
      })
    const out = []
    for (const p of payments) {
      const [used] = await this.sql`select
        coalesce((select sum(amount_minor) from payment_refunds where provider='stripe' and mode=${this.mode}
          and payment_intent=${p.paymentIntent} and status in ('succeeded','pending','requires_action')),0)::int refunds,
        coalesce((select sum(amount_minor) from refund_requests where payment_intent=${p.paymentIntent}
          and status in ('submitted','pending') and id<>${except ?? randomUUID()} and (provider_refund is null or provider_refund not in
            (select refund from payment_refunds where payment_intent=${p.paymentIntent}))),0)::int inflight`
      out.push({
        ...p,
        remainingMinor: Math.max(0, p.amountMinor - Number(used!.refunds) - Number(used!.inflight)),
      })
    }
    return { order, payments: out }
  }

  private async grants(orderId: string): Promise<FinanceGrant[]> {
    const rows = await this.sql`select f.entitlement,f.invoice,g.product,g.starts_at,g.ends_at,
        v.revoked_at,v.reason revoked_reason,r.cause,r.crystals_owed,r.crystals_reversed,r.coins_owed,
        r.coins_reversed,r.items reversed_items,r.at reversed_at
      from purchase_fulfillments f join entitlement_grants g on g.source=f.entitlement
      left join entitlement_revocations v on v.source=f.entitlement
      left join economy_reversals r on r.source=f.entitlement
      where f.order_id=${orderId} order by f.fulfilled_at`
    const out: FinanceGrant[] = []
    for (const r of rows) {
      const contents = await grantContents(this.sql, String(r.entitlement))
      out.push({
        entitlement: String(r.entitlement),
        product: String(r.product),
        invoice: (r.invoice as string | null) ?? null,
        grantedAt: iso(r.starts_at)!,
        endsAt: iso(r.ends_at),
        revokedAt: iso(r.revoked_at),
        revokedReason: (r.revoked_reason as string | null) ?? null,
        crystals: contents?.crystals ?? 0,
        coins: contents?.coins ?? 0,
        items: contents?.items ?? [],
        reversal: r.cause
          ? {
              cause: String(r.cause),
              crystalsOwed: Number(r.crystals_owed),
              crystalsReversed: Number(r.crystals_reversed),
              coinsOwed: Number(r.coins_owed),
              coinsReversed: Number(r.coins_reversed),
              items: (r.reversed_items as string[]) ?? [],
              at: iso(r.reversed_at)!,
            }
          : null,
      })
    }
    return out
  }

  /** Everything an owner needs to decide a refund or answer a dispute. */
  async evidence(base: AdminOrderDetail): Promise<FinanceOrderEvidence> {
    const { order, payments } = await this.refundable(base.id)
    const account = String(order.account)
    const [profile] = await this
      .sql`select p.created_at,p.coins,p.crystals,i.google_sub,(i.account is not null) verified
      from profiles p left join identities i on i.account=p.id where p.id=${account}`
    const [activity] = await this
      .sql`select count(*)::int lives, max(ended_at) last from life_receipts
      where account=${account} and ${order.paid_at}::timestamptz is not null and ended_at>${order.paid_at}`
    const [history] = await this.sql`select
      (select count(*)::int from payment_orders where account=${account} and id<>${base.id} and paid_at is not null) orders,
      (select count(*)::int from payment_disputes d join payment_orders o on o.id=d.order_id
        where o.account=${account} and o.id<>${base.id}) disputes,
      (select count(distinct r.order_id)::int from payment_refunds r join payment_orders o on o.id=r.order_id
        where o.account=${account} and o.id<>${base.id} and r.status='succeeded') refunds`
    const [fee] = order.payment_intent
      ? await this
          .sql`select fee_minor,net_minor,currency from payment_fees where mode=${this.mode} and payment_intent=${order.payment_intent}`
      : []
    return {
      ...base,
      customer: (order.customer as string | null) ?? null,
      subscription: (order.subscription as string | null) ?? null,
      refundable: payments,
      grants: await this.grants(base.id),
      refundRequests: await this.refundRequests(base.id),
      cases: await this.cases({ order: base.id }),
      restrictions: await this.restrictions(account),
      accountActivity: {
        createdAt: iso(profile?.created_at)!,
        verified: !!profile?.verified,
        google: !!profile?.google_sub,
        balance: { coins: Number(profile?.coins ?? 0), crystals: Number(profile?.crystals ?? 0) },
        livesAfterPurchase: Number(activity?.lives ?? 0),
        lastLifeAt: iso(activity?.last ?? null),
        otherOrders: Number(history?.orders ?? 0),
        priorDisputes: Number(history?.disputes ?? 0),
        priorRefunds: Number(history?.refunds ?? 0),
      },
      fee: fee
        ? {
            feeMinor: Number(fee.fee_minor),
            netMinor: Number(fee.net_minor),
            currency: String(fee.currency),
          }
        : null,
      receipt: !!order.payment_intent || payments.some((p) => p.invoice),
    }
  }

  private async refundRequests(orderId: string): Promise<FinanceRefundRequest[]> {
    const rows = await this
      .sql`select r.*,coalesce(i.email,r.requested_by::text) requester from refund_requests r
      left join identities i on i.account=r.requested_by where r.order_id=${orderId} order by r.requested_at desc`
    return rows.map((r) => ({
      id: String(r.id),
      amountMinor: Number(r.amount_minor),
      currency: String(r.currency),
      fullRefund: !!r.full_refund,
      policy: String(r.policy),
      reason: String(r.reason),
      status: String(r.status),
      providerRefund: (r.provider_refund as string | null) ?? null,
      error: (r.error as string | null) ?? null,
      requestedAt: iso(r.requested_at)!,
      requestedBy: String(r.requester),
    }))
  }

  /**
   * Step one of a refund: checks the amount against what remains refundable, shows exactly what a
   * full refund takes back, and records a request that only the same owner can confirm, within
   * ten minutes, by typing the confirmation phrase. Nothing is sent to the provider yet.
   */
  async previewRefund(
    owner: string,
    r: {
      order: string
      paymentIntent: string
      amountMinor: number | null
      policy: string
      reason: string
    },
  ): Promise<FinanceRefundPreview> {
    this.requireStore()
    if (!refundPolicies.includes(r.policy as RefundPolicy))
      throw bad('Choose a refund policy reason.')
    const reason = r.reason.trim()
    if (!reason || reason.length > 200) throw bad('Give a reason of 1 to 200 characters.')
    const { order, payments } = await this.refundable(r.order)
    if (order.mode !== this.mode)
      throw new AccountError(409, 'This order belongs to another payment mode.')
    const payment = payments.find((p) => p.paymentIntent === r.paymentIntent)
    if (!payment) throw bad('Choose a payment of this order.')
    if (payment.remainingMinor === 0)
      throw new AccountError(409, 'Nothing remains refundable on this payment.')
    const amount = r.amountMinor ?? payment.remainingMinor
    if (!Number.isSafeInteger(amount) || amount < 1)
      throw bad('Enter a refund amount of at least one cent.')
    if (amount > payment.remainingMinor)
      throw new AccountError(409, 'That is more than remains refundable on this payment.')
    const full = amount === payment.remainingMinor
    const impact: FinanceRefundPreview['impact'] = []
    if (full) {
      const grants = await this
        .sql`select f.entitlement,g.product,g.account,g.starts_at from purchase_fulfillments f
        join entitlement_grants g on g.source=f.entitlement
        where f.order_id=${r.order} and (${payment.invoice}::text is null or f.invoice=${payment.invoice})
        and not exists(select 1 from economy_reversals x where x.source=f.entitlement)`
      const [wallet] = await this.sql`select coins,crystals from profiles where id=${order.account}`
      for (const g of grants) {
        const c = await grantContents(this.sql, String(g.entitlement))
        const spent = await spentSince(this.sql, String(g.account), g.starts_at as Date)
        impact.push({
          product: String(g.product),
          crystalsOwed: c?.crystals ?? 0,
          crystalsAvailable: unspentPurchased(
            c?.crystals ?? 0,
            spent.crystals,
            Number(wallet?.crystals ?? 0),
          ),
          coinsOwed: c?.coins ?? 0,
          items: c?.items ?? [],
          endsAccess: true,
        })
      }
    }
    const id = randomUUID(),
      at = this.now()
    const expires = new Date(at.getTime() + previewMinutes * 60_000)
    await this
      .sql`insert into refund_requests(id,order_id,account,payment_intent,invoice,amount_minor,currency,full_refund,
        policy,reason,requested_by,requested_at,expires_at,status,updated_at)
      values(${id},${r.order},${order.account},${payment.paymentIntent},${payment.invoice},${amount},${order.currency},
        ${full},${r.policy},${reason},${owner},${at},${expires},'previewed',${at})`
    return {
      request: id,
      amountMinor: amount,
      currency: String(order.currency),
      fullRefund: full,
      expiresAt: expires.toISOString(),
      confirmation: 'REFUND ' + money(amount, String(order.currency)),
      impact,
    }
  }

  /**
   * Step two: the owner who previewed the refund types its confirmation phrase. The refund is sent
   * to the provider with the request ID as its idempotency key, then applied like its webhook, so
   * the economy reversal does not wait for delivery. A provider error leaves the request `failed`
   * for a retry with the same key, which can never refund twice.
   */
  async confirmRefund(owner: string, id: string, typed: string) {
    const store = this.requireStore()
    const at = this.now()
    const request = await this.sql.begin(async (tx) => {
      const [r] = await tx`select * from refund_requests where id=${id} for update`
      if (!r) throw new AccountError(404, 'No such refund request.')
      if (r.requested_by !== owner)
        throw new AccountError(403, 'Only the owner who previewed this refund can confirm it.')
      if (r.status !== 'previewed')
        throw new AccountError(409, 'This refund was already confirmed.')
      if (new Date(r.expires_at as Date) <= at) {
        await tx`update refund_requests set status='expired',updated_at=${at} where id=${id}`
        return null
      }
      if (typed.trim() !== 'REFUND ' + money(Number(r.amount_minor), String(r.currency)))
        throw bad('Type the confirmation exactly as shown.')
      await tx`update refund_requests set status='submitted',confirmed_at=${at},updated_at=${at} where id=${id}`
      return r
    })
    if (!request) throw new AccountError(409, 'This preview expired. Preview the refund again.')
    // Checked again: another refund may have been issued since the preview.
    const { payments } = await this.refundable(String(request.order_id), id)
    const payment = payments.find((p) => p.paymentIntent === request.payment_intent)
    if (!payment || payment.remainingMinor < Number(request.amount_minor)) {
      await this
        .sql`update refund_requests set status='canceled',error='no longer refundable',updated_at=${at} where id=${id}`
      throw new AccountError(409, 'This payment is no longer refundable.')
    }
    return this.submit(store, id)
  }

  /** Sends a confirmed refund that failed to reach the provider again, with the same key. */
  async retryRefund(owner: string, id: string) {
    const store = this.requireStore()
    const [r] = await this.sql`select * from refund_requests where id=${id}`
    if (!r) throw new AccountError(404, 'No such refund request.')
    // A request left `submitted` by a restart is retried too: the same idempotency key means the
    // provider returns the refund it already made rather than making another.
    const stuck =
      r.status === 'submitted' &&
      this.now().getTime() - new Date(r.updated_at as Date).getTime() > 60_000
    if ((r.status !== 'failed' && !stuck) || r.provider_refund)
      throw new AccountError(409, 'Only a refund that never reached Stripe can be retried.')
    if (r.requested_by !== owner)
      throw new AccountError(403, 'Only the owner who confirmed this refund can retry it.')
    await this
      .sql`update refund_requests set status='submitted',error=null,updated_at=${this.now()} where id=${id}`
    return this.submit(store, id)
  }

  private async submit(store: PaymentStore, id: string) {
    const [r] = await this.sql`select * from refund_requests where id=${id}`
    let snap
    try {
      snap = await store.provider.createRefund({
        paymentIntent: String(r!.payment_intent),
        amount: Number(r!.amount_minor),
        idempotencyKey: id,
        metadata: { order: String(r!.order_id), request: id },
      })
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 200) : 'provider error'
      await this
        .sql`update refund_requests set status='failed',error=${message},updated_at=${this.now()} where id=${id}`
      throw new AccountError(
        503,
        'Stripe did not accept the refund. Nothing was refunded; retry it.',
      )
    }
    const status =
      snap.status === 'succeeded' || snap.status === 'failed' || snap.status === 'canceled'
        ? snap.status
        : 'pending'
    await this
      .sql`update refund_requests set provider_refund=${snap.refund},status=${status},error=null,updated_at=${this.now()} where id=${id}`
    const outcome = await store.apply({
      kind: 'refund',
      id: `issued:${snap.refund}:${snap.status}`,
      type: 'refund.issued',
      created: this.now(),
      livemode: snap.livemode,
      refund: snap.refund,
      paymentIntent: snap.paymentIntent,
      amount: snap.amount,
      currency: snap.currency,
      status: snap.status,
      reason: snap.reason,
    })
    return { request: id, refund: snap.refund, status, outcome }
  }

  async cases(filter: { order?: string; status?: string | null; account?: string }) {
    const rows = await this.sql`select * from payment_support_cases
      where (${filter.order ?? null}::uuid is null or order_id=${filter.order ?? null}::uuid)
      and (${filter.account ?? null}::uuid is null or account=${filter.account ?? null}::uuid)
      and (${filter.status ?? null}::text is null or status=${filter.status ?? null})
      order by opened_at desc limit 200`
    return rows.map(
      (c): FinanceCase => ({
        id: String(c.id),
        kind: c.kind as FinanceCase['kind'],
        account: String(c.account),
        order: (c.order_id as string | null) ?? null,
        reference: (c.reference as string | null) ?? null,
        amount: Number(c.amount),
        status: c.status as FinanceCase['status'],
        openedAt: iso(c.opened_at)!,
        resolvedAt: iso(c.resolved_at),
        resolution: (c.resolution as string | null) ?? null,
        note: (c.note as string | null) ?? null,
      }),
    )
  }

  /**
   * Resolves a support case. `recovered` (spent crystals only) refunds, newest first, the crystal
   * cosmetic purchases made after the refunded payment, which returns their crystals and removes
   * the designs, then takes back up to the amount still owed. What cannot be recovered keeps the
   * case open with the smaller amount. `restricted` also restricts new purchases for `days`.
   */
  async resolveCase(
    owner: string,
    id: string,
    r: { resolution: string; note: string; days?: number | undefined },
  ) {
    const note = r.note.trim()
    if (!note || note.length > 300) throw bad('Give a note of 1 to 300 characters.')
    if (!['recovered', 'accepted-loss', 'restricted', 'no-action'].includes(r.resolution))
      throw bad('Choose a resolution.')
    const at = this.now()
    return this.sql.begin(async (tx) => {
      const [c] = await tx`select * from payment_support_cases where id=${id} for update`
      if (!c) throw new AccountError(404, 'No such case.')
      if (c.status !== 'open') throw new AccountError(409, 'This case is already resolved.')
      let remaining = Number(c.amount)
      let recovered = 0
      if (r.resolution === 'recovered') {
        if (c.kind !== 'spent-crystals') throw bad('Only spent crystals can be recovered.')
        const [paid] =
          await tx`select coalesce(o.paid_at,${c.opened_at}) at from payment_support_cases s
          left join payment_orders o on o.id=s.order_id where s.id=${id}`
        await tx`select 1 from profiles where id=${c.account} for update`
        const purchases = await tx`select p.* from cosmetic_purchases p
          where p.account=${c.account} and p.currency='crystals' and p.purchased_at>=${paid!.at}
          and not exists(select 1 from purchase_refunds r where r.purchase=p.id)
          order by p.purchased_at desc`
        let credited = 0
        for (const p of purchases) {
          if (credited >= remaining) break
          await tx`insert into purchase_refunds(purchase,refunded_at,reason) values(${p.id},${at},'refund reversal recovery')`
          await changeBalance(
            tx,
            String(c.account),
            'crystals',
            Number(p.price),
            'purchase-refund',
            String(p.id),
          )
          await tx`delete from equipment where account=${c.account} and item=${p.item}`
          await tx`delete from inventory where account=${c.account} and item=${p.item}`
          credited += Number(p.price)
        }
        // Only crystals the recovery itself returned are taken: earned crystals stay untouched.
        recovered = Math.min(remaining, credited)
        await changeBalance(
          tx,
          String(c.account),
          'crystals',
          -recovered,
          'refund-reversal',
          'case/' + id + '/' + at.getTime(),
        )
        remaining -= recovered
        if (remaining > 0) {
          await tx`update payment_support_cases set amount=${remaining},note=${note} where id=${id}`
          return { id, status: 'open', recovered, remaining }
        }
      }
      if (r.resolution === 'restricted') {
        const days = r.days ?? 0
        if (!Number.isInteger(days) || days < 1 || days > 90)
          throw bad('Restrict for 1 to 90 days.')
        await tx`insert into purchase_restrictions(id,account,reason,starts_at,ends_at,created_by,case_id)
          values(${randomUUID()},${c.account},${'support case: ' + c.kind},${at},${new Date(at.getTime() + days * 86_400_000)},${owner},${id})`
      }
      await tx`update payment_support_cases set status='resolved',resolution=${r.resolution},note=${note},
        resolved_at=${at},resolved_by=${owner} where id=${id}`
      return { id, status: 'resolved', recovered, remaining }
    })
  }

  async restrictions(account?: string): Promise<FinanceRestriction[]> {
    const at = this.now()
    const rows = await this.sql`select * from purchase_restrictions
      where (${account ?? null}::uuid is null or account=${account ?? null}::uuid)
      and (${account ?? null}::uuid is not null or (lifted_at is null and ends_at>${at}))
      order by starts_at desc limit 200`
    return rows.map((r) => ({
      id: String(r.id),
      account: String(r.account),
      reason: String(r.reason),
      startsAt: iso(r.starts_at)!,
      endsAt: iso(r.ends_at)!,
      liftedAt: iso(r.lifted_at),
      active:
        !r.lifted_at && new Date(r.ends_at as Date) > at && new Date(r.starts_at as Date) <= at,
    }))
  }

  /** A temporary block on new purchases, never on play, for 1 to 90 days. */
  async restrict(owner: string, r: { account: string; reason: string; days: number }) {
    const reason = r.reason.trim()
    if (!reason || reason.length > 100) throw bad('Give a reason of 1 to 100 characters.')
    if (!Number.isInteger(r.days) || r.days < 1 || r.days > 90)
      throw bad('Restrict for 1 to 90 days.')
    const [profile] = await this.sql`select 1 from profiles where id=${r.account}`
    if (!profile) throw new AccountError(404, 'No such account.')
    const id = randomUUID(),
      at = this.now()
    await this.sql`insert into purchase_restrictions(id,account,reason,starts_at,ends_at,created_by)
      values(${id},${r.account},${reason},${at},${new Date(at.getTime() + r.days * 86_400_000)},${owner})`
    return { id }
  }
  async lift(owner: string, id: string) {
    const rows = await this
      .sql`update purchase_restrictions set lifted_at=${this.now()},lifted_by=${owner}
      where id=${id} and lifted_at is null returning account`
    if (!rows.length) throw new AccountError(409, 'This restriction is not active.')
    return { id, account: String(rows[0]!.account) }
  }

  /**
   * Reads processing fees for up to 25 paid payments that have none recorded yet. Only fees the
   * provider reports from a settled balance transaction are stored.
   */
  async verifyFees() {
    const store = this.requireStore()
    const missing = await this.sql`
      select pi from (
        select payment_intent pi, paid_at at from payment_orders where mode=${this.mode} and subscription is null
          and payment_intent is not null and paid_at is not null
        union all select payment_intent, created_at from subscription_periods where mode=${this.mode} and payment_intent is not null
      ) p where not exists(select 1 from payment_fees f where f.mode=${this.mode} and f.payment_intent=p.pi)
      order by at desc limit 25`
    let verified = 0,
      unavailable = 0
    for (const { pi } of missing) {
      const fee = await store.provider.paymentFee(String(pi)).catch(() => null)
      if (!fee) {
        unavailable++
        continue
      }
      await this
        .sql`insert into payment_fees(provider,mode,payment_intent,fee_minor,net_minor,currency,verified_at)
        values('stripe',${this.mode},${String(pi)},${fee.feeMinor},${fee.netMinor},${fee.currency},${this.now()})
        on conflict do nothing`
      verified++
    }
    return { checked: missing.length, verified, unavailable }
  }
}

/** Product names for the dashboard filter. */
export const financeProducts = () =>
  [...commercialOffersById.values()].map((o) => ({
    id: o.id,
    name: o.name,
    grants: productsById.has(o.id),
  }))
