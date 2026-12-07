import { randomUUID } from 'node:crypto'
import { commercialOffersById, entitlementProduct, premiumPassOffer } from '@mutant-io/game-config'
import type { Sql, TransactionSql } from 'postgres'
import { AccountError } from '../progression/contracts.js'
import { fulfillProductIn } from '../progression/shop.js'
import { revokeEntitlement } from '../progression/entitlements.js'
import { premiumOffered } from '../progression/battle-pass.js'
import { seasonAt, seasonById } from '../progression/season-calendar.js'
import type { PaymentMode } from './config.js'
import type { CheckoutOutcome, PaymentEvent, PaymentProvider } from './provider.js'

/** Checkout pages stay open for an hour. Stripe accepts 30 minutes to 24 hours. */
const checkoutMinutes = 60
/** A verified provider price is re-checked after this long. */
const priceCheckMs = 10 * 60_000
/** Unlimited offers (crystal packs) may have this many unpaid checkouts open at once. */
const maxOpenOrders = 3

export interface CatalogEntry {
  id: string
  name: string
  amountMinor: number
  currency: string
  billing: string
  limit: string
  /** Enabled by the operator and mapped to a provider price in this deployment's mode. */
  purchasable: boolean
}
export interface OrderView {
  id: string
  offer: string
  season: string | null
  status: string
  amountMinor: number
  currency: string
}
/** A webhook that cannot be applied yet. The endpoint answers 503 so the provider retries. */
export class RetryLater extends Error {}

type Order = {
  id: string
  account: string
  product: string
  season: string | null
  entitlement_product: string
  amount_minor: number
  currency: string
  status: string
  subscription: string | null
}

/**
 * Orders, checkout attempts and webhook application. The provider supplies payment facts; this
 * store decides prices, eligibility and fulfillment from server records only.
 */
export class PaymentStore {
  readonly mode: PaymentMode
  constructor(
    readonly sql: Sql,
    readonly provider: PaymentProvider,
    readonly priceIds: ReadonlyMap<string, string>,
    readonly publicOrigin: string,
    readonly now: () => Date = () => new Date(),
  ) {
    this.mode = provider.mode
  }

  /** Records this deployment's Price IDs. A changed ID must be verified again before use. */
  async syncPriceMappings() {
    const at = this.now()
    for (const [product, price] of this.priceIds)
      await this
        .sql`insert into commercial_price_mappings(product,mode,provider,provider_price,updated_at)
        values(${product},${this.mode},${this.provider.name},${price},${at})
        on conflict(product,mode,provider) do update set provider_price=excluded.provider_price,
          verified_amount=null,verified_currency=null,verified_at=null,updated_at=excluded.updated_at
        where commercial_price_mappings.provider_price<>excluded.provider_price`
  }

  async catalog(): Promise<CatalogEntry[]> {
    const rows = await this.sql`select p.*,m.provider_price from commercial_products p
      left join commercial_price_mappings m on m.product=p.id and m.mode=${this.mode} and m.provider=${this.provider.name}
      order by p.amount_minor,p.id`
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      amountMinor: Number(r.amount_minor),
      currency: String(r.currency),
      billing: String(r.billing),
      limit: String(r.purchase_limit),
      purchasable: !!r.enabled && !!r.provider_price && this.priceIds.has(String(r.id)),
    }))
  }

  async order(account: string, id: string): Promise<OrderView> {
    const [o] = await this
      .sql`select * from payment_orders where id=${id} and account=${account} and mode=${this.mode}`
    if (!o) throw new AccountError(404, 'Unknown order.')
    return {
      id: String(o.id),
      offer: String(o.product),
      season: o.season ? String(o.season) : null,
      status: String(o.status),
      amountMinor: Number(o.amount_minor),
      currency: String(o.currency),
    }
  }

  /**
   * Opens hosted checkout for a verified account. The client names an offer and nothing else: the
   * amount, currency, Price ID, season and entitlement all come from server records.
   */
  async checkout(account: string, offerId: string, requestedSeason: string | null) {
    const offer = commercialOffersById.get(offerId)
    if (!offer) throw new AccountError(404, 'Unknown product.')
    const at = this.now()
    const [product] = await this.sql`select * from commercial_products where id=${offerId}`
    const priceId = this.priceIds.get(offerId)
    if (!product?.enabled || !priceId) throw new AccountError(409, 'This product is not on sale.')
    await this.verifyPrice(offerId, priceId, Number(product.amount_minor), String(product.currency))
    const season = offerId === premiumPassOffer ? await this.passSeason(requestedSeason, at) : null
    const entitlement = entitlementProduct(offerId, season)
    const exclusive =
      product.purchase_limit === 'none'
        ? null
        : [account, offerId, season].filter(Boolean).join('/')
    const order = randomUUID(),
      attempt = randomUUID()
    const expiresAt = new Date(at.getTime() + checkoutMinutes * 60_000)
    const reuse = await this.sql.begin(async (tx) => {
      const [owner] =
        await tx`select 1 from profiles where id=${account} and closed_at is null for update`
      if (!owner) throw new AccountError(404, 'Account unavailable.')
      if (product.purchase_limit !== 'none') {
        // A subscription is owned only while a paid period lasts, so a lapsed member can rejoin.
        const recurring = offer.billing === 'monthly'
        const [owned] = await tx`select 1 from entitlement_grants g
          where g.account=${account} and g.product=${entitlement}
          and (${!recurring} or (g.ends_at>${at} and not exists(select 1 from entitlement_revocations r where r.source=g.source)))`
        if (owned) throw new AccountError(409, 'You already own this.')
      }
      if (exclusive) {
        const [live] =
          await tx`select o.id,o.status,a.checkout_url,a.expires_at from payment_orders o
          left join payment_attempts a on a.order_id=o.id and a.status='open'
          where o.exclusive_key=${exclusive} and o.status in ('open','paid','fulfilled','disputed','review')`
        if (live) {
          if (live.status !== 'open')
            throw new AccountError(409, 'This purchase is being processed.')
          // An unexpired page for the same item is reused instead of opening a second payment.
          if (live.checkout_url && new Date(live.expires_at).getTime() > at.getTime() + 60_000)
            return { url: String(live.checkout_url), order: String(live.id) }
          await tx`update payment_attempts set status='expired',updated_at=${at} where order_id=${live.id} and status in ('creating','open')`
          await tx`update payment_orders set status='expired',status_reason='superseded',exclusive_key=null,updated_at=${at} where id=${live.id}`
        }
      } else {
        const [row] =
          await tx`select count(*)::int open from payment_orders where account=${account} and status='open' and mode=${this.mode}`
        if (Number(row?.open ?? 0) >= maxOpenOrders)
          throw new AccountError(429, 'Finish or close your open checkouts first.')
      }
      await tx`insert into payment_orders(id,account,product,season,entitlement_product,provider,mode,amount_minor,currency,status,exclusive_key,created_at,updated_at)
        values(${order},${account},${offerId},${season},${entitlement},${this.provider.name},${this.mode},
          ${Number(product.amount_minor)},${String(product.currency)},'open',${exclusive},${at},${at})`
      await tx`insert into payment_attempts(id,order_id,status,created_at,expires_at,updated_at)
        values(${attempt},${order},'creating',${at},${expiresAt},${at})`
      return null
    })
    if (reuse) return reuse
    const [customer] = await this
      .sql`select customer from payment_customers where account=${account} and provider=${this.provider.name} and mode=${this.mode}`
    const back = (result: string) =>
      `${this.publicOrigin}/?checkout=${result}&order=${encodeURIComponent(order)}`
    try {
      const session = await this.provider.createCheckout({
        order,
        attempt,
        account,
        offer: offerId,
        priceId,
        subscription: offer.billing === 'monthly',
        customer: customer ? String(customer.customer) : null,
        successUrl: back('success'),
        cancelUrl: back('cancel'),
        expiresAt,
      })
      await this
        .sql`update payment_attempts set status='open',provider_session=${session.id},checkout_url=${session.url},
        expires_at=${session.expiresAt},updated_at=${this.now()} where id=${attempt}`
      return { url: session.url, order }
    } catch (error) {
      const failed = this.now()
      await this
        .sql`update payment_attempts set status='failed',updated_at=${failed} where id=${attempt}`
      await this
        .sql`update payment_orders set status='failed',status_reason='checkout unavailable',exclusive_key=null,updated_at=${failed} where id=${order}`
      if (error instanceof AccountError) throw error
      throw new AccountError(503, 'Checkout is unavailable. No payment was taken.')
    }
  }

  /** The configured provider price must charge exactly the catalog amount in the catalog currency. */
  private async verifyPrice(product: string, priceId: string, amount: number, currency: string) {
    const offer = commercialOffersById.get(product)!
    const [mapping] = await this.sql`select * from commercial_price_mappings
      where product=${product} and mode=${this.mode} and provider=${this.provider.name} and provider_price=${priceId}`
    if (
      mapping?.verified_at &&
      Number(mapping.verified_amount) === amount &&
      mapping.verified_currency === currency &&
      this.now().getTime() - new Date(mapping.verified_at).getTime() < priceCheckMs
    )
      return
    let price
    try {
      price = await this.provider.retrievePrice(priceId)
    } catch {
      throw new AccountError(503, 'Checkout is unavailable. No payment was taken.')
    }
    const recurring = offer.billing === 'monthly' ? 'month' : null
    if (
      !price.active ||
      price.unitAmount !== amount ||
      price.currency !== currency ||
      price.interval !== recurring
    )
      throw new AccountError(409, 'This product is not on sale.')
    await this
      .sql`update commercial_price_mappings set verified_amount=${amount},verified_currency=${currency},
      verified_at=${this.now()} where product=${product} and mode=${this.mode} and provider=${this.provider.name}`
  }

  /** The premium pass is sold for an announced or running season, the current one by default. */
  private async passSeason(requested: string | null, at: Date) {
    const season = requested ? await seasonById(this.sql, requested) : await seasonAt(this.sql, at)
    if (!season || !premiumOffered(season, at))
      throw new AccountError(
        409,
        'Premium is only available while the season is announced or running.',
      )
    return season.id
  }

  /**
   * Applies one verified provider event exactly once. The event record, the order transition and
   * any grant commit together; a failure rolls all of them back so the provider redelivers.
   */
  async apply(event: PaymentEvent): Promise<string> {
    if (event.livemode !== (this.mode === 'live'))
      throw new AccountError(400, 'Event mode does not match this deployment.')
    const received = this.now()
    return this.sql.begin(async (tx) => {
      const fresh =
        await tx`insert into payment_events(provider,mode,event,type,created_at,received_at,outcome)
        values(${this.provider.name},${this.mode},${event.id},${event.type},${event.created},${received},'processing')
        on conflict do nothing returning event`
      if (!fresh.length) return 'duplicate'
      const { outcome, order } = await this.transition(tx, event)
      await tx`update payment_events set outcome=${outcome},order_id=${order}
        where provider=${this.provider.name} and mode=${this.mode} and event=${event.id}`
      return outcome
    })
  }

  private async transition(
    tx: TransactionSql,
    event: PaymentEvent,
  ): Promise<{ outcome: string; order: string | null }> {
    const at = event.created
    switch (event.kind) {
      case 'checkout-completed':
      case 'checkout-async-succeeded': {
        const order = await this.checkoutOrder(tx, event)
        if (!order) return { outcome: 'unknown-session', order: null }
        await tx`update payment_attempts set status='completed',updated_at=${at} where provider_session=${event.session}`
        if (!event.paid) return { outcome: 'awaiting-payment', order: order.id }
        return { outcome: await this.paid(tx, order, event, at), order: order.id }
      }
      case 'checkout-async-failed':
      case 'checkout-expired': {
        const order = await this.checkoutOrder(tx, event)
        if (!order) return { outcome: 'unknown-session', order: null }
        const expired = event.kind === 'checkout-expired'
        await tx`update payment_attempts set status=${expired ? 'expired' : 'failed'},updated_at=${at}
          where provider_session=${event.session} and status in ('creating','open','completed')`
        if (order.status !== 'open') return { outcome: 'ignored', order: order.id }
        await tx`update payment_orders set status=${expired ? 'expired' : 'failed'},exclusive_key=null,updated_at=${at} where id=${order.id}`
        return { outcome: expired ? 'expired' : 'payment-failed', order: order.id }
      }
      case 'refund': {
        const order = await this.byPaymentIntent(tx, event.paymentIntent)
        await tx`insert into payment_refunds(provider,mode,refund,order_id,payment_intent,amount_minor,currency,status,reason,created_at,updated_at)
          values(${this.provider.name},${this.mode},${event.refund},${order?.id ?? null},${event.paymentIntent},${event.amount},
            ${event.currency},${event.status},${event.reason},${at},${at})
          on conflict(provider,mode,refund) do update set status=excluded.status,reason=excluded.reason,updated_at=excluded.updated_at`
        if (!order) return { outcome: 'unmatched-refund', order: null }
        const [total] =
          await tx`select coalesce(sum(amount_minor),0)::int refunded from payment_refunds where order_id=${order.id} and status='succeeded'`
        if (Number(total?.refunded ?? 0) < order.amount_minor)
          return { outcome: 'partial-refund', order: order.id }
        if (order.status === 'refunded' || order.status === 'charged-back')
          return { outcome: 'ignored', order: order.id }
        await this.revoke(tx, order.id, at, 'payment refunded')
        await tx`update payment_orders set status='refunded',exclusive_key=null,updated_at=${at} where id=${order.id}`
        return { outcome: 'refunded', order: order.id }
      }
      case 'dispute': {
        const order = await this.byPaymentIntent(tx, event.paymentIntent)
        await tx`insert into payment_disputes(provider,mode,dispute,order_id,payment_intent,amount_minor,currency,status,reason,created_at,updated_at)
          values(${this.provider.name},${this.mode},${event.dispute},${order?.id ?? null},${event.paymentIntent},${event.amount},
            ${event.currency},${event.status},${event.reason},${at},${at})
          on conflict(provider,mode,dispute) do update set status=excluded.status,updated_at=excluded.updated_at`
        if (!order) return { outcome: 'unmatched-dispute', order: null }
        if (event.status === 'lost') {
          if (order.status === 'charged-back') return { outcome: 'ignored', order: order.id }
          await this.revoke(tx, order.id, at, 'payment charged back')
          await tx`update payment_orders set status='charged-back',exclusive_key=null,updated_at=${at} where id=${order.id}`
          return { outcome: 'charged-back', order: order.id }
        }
        if (event.status === 'won') {
          if (order.status === 'disputed')
            await tx`update payment_orders set status='fulfilled',updated_at=${at} where id=${order.id}`
          return { outcome: 'dispute-won', order: order.id }
        }
        if (order.status === 'fulfilled')
          await tx`update payment_orders set status='disputed',updated_at=${at} where id=${order.id}`
        return { outcome: 'disputed', order: order.id }
      }
      case 'invoice-paid': {
        if (!event.subscription) return { outcome: 'ignored', order: null }
        const [order] = await tx<
          Order[]
        >`select * from payment_orders where provider=${this.provider.name}
          and mode=${this.mode} and subscription=${event.subscription} for update`
        // The first invoice can arrive before Checkout completes. Ask the provider to retry.
        if (!order) throw new RetryLater('Subscription order not recorded yet.')
        if (!event.periodEnd || event.periodEnd <= at)
          return { outcome: 'invalid-period', order: order.id }
        const [seen] = await tx`select 1 from purchase_fulfillments where invoice=${event.invoice}`
        if (seen) return { outcome: 'ignored', order: order.id }
        const outcome = await this.fulfill(tx, order, at, event.invoice, event.periodEnd)
        return { outcome, order: order.id }
      }
      case 'subscription-changed': {
        const [order] = await tx<
          Order[]
        >`select * from payment_orders where provider=${this.provider.name}
          and mode=${this.mode} and (subscription=${event.subscription} or id::text=${event.order ?? ''})
          order by subscription is null limit 1`
        if (!order) throw new RetryLater('Subscription order not recorded yet.')
        await tx`insert into payment_subscriptions(provider,mode,subscription,account,order_id,customer,status,cancel_at_period_end,current_period_end,updated_at)
          values(${this.provider.name},${this.mode},${event.subscription},${order.account},${order.id},${event.customer},
            ${event.status},${event.cancelAtPeriodEnd},${event.periodEnd},${at})
          on conflict(provider,mode,subscription) do update set status=excluded.status,customer=excluded.customer,
            cancel_at_period_end=excluded.cancel_at_period_end,current_period_end=excluded.current_period_end,updated_at=excluded.updated_at
          where payment_subscriptions.updated_at<=excluded.updated_at`
        // Access is granted per paid period, so a cancelled subscription simply stops renewing.
        // An ended subscription releases its order so the player can subscribe again later.
        if (['canceled', 'incomplete_expired', 'unpaid'].includes(event.status))
          await tx`update payment_orders set exclusive_key=null,updated_at=${at} where id=${order.id}`
        return { outcome: 'subscription-' + event.status, order: order.id }
      }
      default:
        return { outcome: 'ignored', order: null }
    }
  }

  /** The order behind a Checkout session we created. The session must belong to that order. */
  private async checkoutOrder(tx: TransactionSql, e: CheckoutOutcome) {
    if (!e.order || !/^[0-9a-f-]{36}$/.test(e.order)) return null
    const [order] = await tx<Order[]>`select o.* from payment_orders o
      join payment_attempts a on a.order_id=o.id and a.provider_session=${e.session}
      where o.id=${e.order} and o.mode=${this.mode} for update of o`
    return order ?? null
  }

  private async byPaymentIntent(tx: TransactionSql, intent: string | null) {
    if (!intent) return null
    const [order] = await tx<
      Order[]
    >`select * from payment_orders where provider=${this.provider.name}
      and mode=${this.mode} and payment_intent=${intent} for update`
    return order ?? null
  }

  private async paid(
    tx: TransactionSql,
    order: Order,
    e: CheckoutOutcome & { id: string },
    at: Date,
  ) {
    if (order.status !== 'open' && order.status !== 'expired' && order.status !== 'failed')
      return 'ignored'
    // Money arrived for this order, so it is recorded even when it cannot be fulfilled.
    await tx`update payment_orders set status='paid',paid_at=${at},updated_at=${at},customer=${e.customer},
      payment_intent=${e.paymentIntent},subscription=${e.subscription} where id=${order.id}`
    if (e.customer)
      await tx`insert into payment_customers(account,provider,mode,customer,created_at)
        values(${order.account},${this.provider.name},${this.mode},${e.customer},${at}) on conflict do nothing`
    if (e.amountSubtotal !== order.amount_minor || e.currency !== order.currency) {
      await this.review(tx, order.id, at, 'amount mismatch')
      return 'amount-mismatch'
    }
    // A subscription is fulfilled per paid invoice, which carries the period end.
    if (e.subscription) return 'subscription-started'
    return this.fulfill(tx, order, at, null, null)
  }

  /** Grants the order's entitlement through the economy's own fulfillment, in this transaction. */
  private async fulfill(
    tx: TransactionSql,
    order: Order,
    at: Date,
    invoice: string | null,
    endsAt: Date | null,
  ) {
    const source = randomUUID()
    // A limited offer paid twice (a late payment after a new checkout) is held for a refund.
    if (!invoice && commercialOffersById.get(order.product)?.limit !== 'none') {
      const [owned] = await tx`select 1 from entitlement_grants
        where account=${order.account} and product=${order.entitlement_product}`
      if (owned) {
        await this.review(tx, order.id, at, 'already owned')
        return 'fulfillment-refused'
      }
    }
    try {
      await tx.savepoint((sp) =>
        fulfillProductIn(sp, {
          source,
          account: order.account,
          product: order.entitlement_product,
          at,
          reason: invoice ? 'stripe subscription' : 'stripe checkout',
          ...(endsAt ? { endsAt } : {}),
        }),
      )
    } catch (error) {
      // Paid but not grantable, such as a season that ended during checkout. Support refunds it.
      if (!(error instanceof AccountError) || error.status >= 500) throw error
      await this.review(tx, order.id, at, error.message.slice(0, 100))
      return 'fulfillment-refused'
    }
    await tx`insert into purchase_fulfillments(entitlement,order_id,invoice,fulfilled_at) values(${source},${order.id},${invoice},${at})`
    await tx`update payment_orders set status='fulfilled',fulfilled_at=coalesce(fulfilled_at,${at}),updated_at=${at}
      where id=${order.id} and status in ('paid','fulfilled')`
    return 'fulfilled'
  }

  private async review(tx: TransactionSql, order: string, at: Date, reason: string) {
    await tx`update payment_orders set status='review',status_reason=${reason},updated_at=${at} where id=${order}`
  }

  /** Ends access granted by an order. Currency already credited is a policy decision (see docs). */
  private async revoke(tx: TransactionSql, order: string, at: Date, reason: string) {
    const grants =
      await tx`select entitlement from purchase_fulfillments where order_id=${order} order by fulfilled_at`
    for (const g of grants)
      await revokeEntitlement(tx, { source: String(g.entitlement), at, reason })
  }
}
