import { randomUUID } from 'node:crypto'
import {
  commercialOffersById,
  entitlementProduct,
  membershipExclusives,
  membershipRewards,
  premiumPassOffer,
  releasedOffer,
  vipOffer,
} from '@mutant-io/game-config'
import type { Sql, TransactionSql } from 'postgres'
import { AccountError } from '../progression/contracts.js'
import { fulfillProductIn } from '../progression/shop.js'
import { revokeEntitlement } from '../progression/entitlements.js'
import { premiumOffered } from '../progression/battle-pass.js'
import { seasonAt, seasonById } from '../progression/season-calendar.js'
import type { PaymentMode } from './config.js'
import { checkProviderSetup, describeSetup } from './setup.js'
import { reverseGrant } from './reversal.js'
import {
  benefitList,
  membershipActive,
  membershipUntil,
  paidPeriods,
  personalInsights,
  recordPaidPeriod,
  type MembershipPeriodView,
} from './membership.js'
import {
  checkoutOrigin,
  isReceiptUrl,
  portalOrigin,
  type SubscriptionSnapshot,
  type CheckoutOutcome,
  type CheckoutSession,
  type CheckoutSnapshot,
  type PaymentEvent,
  type PaymentProvider,
} from './provider.js'

/** Checkout pages stay open for an hour. Stripe accepts 30 minutes to 24 hours. */
const checkoutMinutes = 60
/** A verified provider price is re-checked after this long. */
const priceCheckMs = 10 * 60_000
/** Unlimited offers (crystal packs) may have this many unpaid checkouts open at once. */
const maxOpenOrders = 3
/** A status read asks the provider about an open order at most this often. */
const statusCheckMs = 4_000
/** A request waits this long for a concurrent request to finish creating the same checkout. */
const openingWaitMs = 15_000
/** A session still being created after this long belongs to a request that died. */
const staleCreationMs = 60_000
/** Failed setup verification is retried on the next checkout after this long. */
const setupRetryMs = 60_000
/** The receiving request processes a new event itself. The inbox job takes over after this. */
const inlineGraceMs = 30_000
/** Inbox retries back off from this delay, doubling up to the cap, and never stop. */
const retryBaseMs = 15_000
const retryCapMs = 60 * 60_000
/** A refund or dispute for a payment not recorded yet is retried for this long, then kept unmatched. */
const unmatchedRetryMs = 72 * 60 * 60_000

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
  name: string
  season: string | null
  status: string
  /** The player closed Checkout and the provider session was expired. */
  cancelled: boolean
  amountMinor: number
  currency: string
}
/** One row of the account's purchase history. */
export interface OrderHistoryEntry extends OrderView {
  createdAt: string
  paidAt: string | null
  /** `delivered`: granted. `pending`: paid, not granted yet. `revoked`: taken back after a refund or chargeback. */
  fulfillment: 'delivered' | 'pending' | 'revoked' | 'none'
  fulfilledAt: string | null
  /** `pending` while a refund is in progress; `partial` or `full` once it succeeds. */
  refund: 'none' | 'pending' | 'partial' | 'full'
  refundedMinor: number
  /** The provider has a receipt page for this order. */
  receipt: boolean
}
/** The account's VIP membership, as the membership page shows it. */
export interface MembershipView {
  amountMinor: number
  currency: string
  interval: 'month'
  /** A paid, unrefunded period covers now. */
  active: boolean
  /** Benefits that need an active membership last until this time. */
  accessUntil: string | null
  /** The provider's subscription state, or `none` when the account never subscribed. */
  status: string
  /** The subscription will renew at the end of the current period. */
  renews: boolean
  cancelAtPeriodEnd: boolean
  currentPeriodEnd: string | null
  /** The player can open the provider's billing portal (payment method, invoices, cancellation). */
  canManageBilling: boolean
  periods: MembershipPeriodView[]
  rewards: { id: string; kind: 'exclusive' | 'monthly'; owned: boolean }[]
  benefits: typeof benefitList
}
export interface CheckoutLink {
  order: string
  /** A hosted Checkout page on the provider's origin. */
  url: string
  expiresAt: string
}
/** An event that cannot be applied yet, such as an invoice before its order. The inbox retries it. */
export class RetryLater extends Error {}

export interface PaymentOptions {
  /** New purchases. Off pauses checkout only: webhooks, fulfillment, refunds and recovery go on. */
  checkoutEnabled?: boolean
  /** Sandbox staging: webhooks come through the Stripe CLI, so no endpoint is checked. */
  webhookForwarded?: boolean
}

type Order = {
  id: string
  account: string
  product: string
  season: string | null
  entitlement_product: string
  amount_minor: number
  currency: string
  status: string
  status_reason: string | null
  subscription: string | null
}

/**
 * Orders, checkout attempts and webhook application. The provider supplies payment facts; this
 * store decides prices, eligibility and fulfillment from server records only.
 */
export class PaymentStore {
  readonly mode: PaymentMode
  private setup: { ok: boolean; at: number } | null = null
  /** Offers whose provider price failed setup verification, with the reason. */
  private unavailable = new Map<string, string>()
  constructor(
    readonly sql: Sql,
    readonly provider: PaymentProvider,
    readonly priceIds: ReadonlyMap<string, string>,
    readonly publicOrigin: string,
    readonly now: () => Date = () => new Date(),
    readonly options: PaymentOptions = {},
  ) {
    this.mode = provider.mode
  }

  get checkoutEnabled() {
    return this.options.checkoutEnabled ?? true
  }
  /** Pauses or resumes new purchases at runtime. Fulfillment and refunds are never paused. */
  setCheckoutEnabled(enabled: boolean) {
    this.options.checkoutEnabled = enabled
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

  /**
   * Limited offers this account already holds: once-per-account products, the current season's
   * premium pass and an active membership. The shop shows them as owned instead of for sale.
   */
  async ownedOffers(account: string): Promise<Set<string>> {
    const at = this.now()
    const season = await seasonAt(this.sql, at)
    const owned = new Set<string>()
    for (const offer of commercialOffersById.values()) {
      if (offer.limit === 'none') continue
      if (offer.id === premiumPassOffer && !season) continue
      const product = entitlementProduct(
        offer.id,
        offer.id === premiumPassOffer ? season!.id : null,
      )
      const recurring = offer.billing === 'monthly'
      const [row] = await this.sql`select 1 from entitlement_grants g
        where g.account=${account} and g.product=${product}
        and (${!recurring} or (g.ends_at>${at} and not exists(select 1 from entitlement_revocations r where r.source=g.source)))`
      if (row) owned.add(offer.id)
    }
    return owned
  }

  async catalog(): Promise<CatalogEntry[]> {
    const rows = await this.sql`select p.*,m.provider_price from commercial_products p
      left join commercial_price_mappings m on m.product=p.id and m.mode=${this.mode} and m.provider=${this.provider.name}
      order by p.amount_minor,p.id`
    // Unreleased offers are not listed at all, whatever their stored state.
    return rows
      .filter((r) => releasedOffer(String(r.id)))
      .map((r) => ({
        id: String(r.id),
        name: String(r.name),
        amountMinor: Number(r.amount_minor),
        currency: String(r.currency),
        billing: String(r.billing),
        limit: String(r.purchase_limit),
        purchasable:
          this.checkoutEnabled &&
          !!this.setup?.ok &&
          !!r.enabled &&
          !!r.provider_price &&
          this.priceIds.has(String(r.id)) &&
          !this.unavailable.has(String(r.id)),
      }))
  }

  /**
   * The purchase status screen's view of one order, owned by `account`. While the order is open the
   * provider is asked directly (throttled), so a paid checkout is fulfilled even before its webhook
   * arrives. The browser's return URL itself never changes an order.
   */
  async status(account: string, id: string): Promise<OrderView> {
    const order = await this.owned(account, id)
    if (order.status === 'open') {
      const at = this.now()
      const [attempt] = await this.sql`update payment_attempts set checked_at=${at}
        where order_id=${id} and provider_session is not null and status in ('open','completed')
        and (checked_at is null or checked_at<${new Date(at.getTime() - statusCheckMs)})
        returning provider_session`
      if (attempt) {
        try {
          await this.reconcile(
            await this.provider.retrieveCheckout(String(attempt.provider_session)),
          )
        } catch (error) {
          // The webhook remains authoritative. A provider outage only delays the status screen.
          if (error instanceof AccountError && error.status < 500) throw error
        }
      }
    }
    return this.view(await this.owned(account, id))
  }

  /**
   * The player left Checkout. The open session is expired at the provider, so a stale tab cannot be
   * paid later. If it was already paid, the order is fulfilled instead.
   */
  async cancel(account: string, id: string): Promise<OrderView> {
    const order = await this.owned(account, id)
    if (order.status !== 'open') return this.view(order)
    await this.awaitOpening(id)
    const [attempt] = await this
      .sql`select provider_session from payment_attempts where order_id=${id} and status='open'`
    if (attempt?.provider_session) {
      let snap
      try {
        snap = await this.provider.expireCheckout(String(attempt.provider_session))
      } catch {
        throw new AccountError(503, 'Checkout could not be closed. Try again shortly.')
      }
      await this.reconcile(snap)
      await this
        .sql`update payment_orders set status_reason='cancelled' where id=${id} and status='expired' and status_reason is null`
    }
    return this.view(await this.owned(account, id))
  }

  /**
   * The account's own orders in this deployment's mode, newest first. Orders that never reached
   * Checkout are left out; abandoned and cancelled checkouts stay listed, since the player saw them.
   */
  async history(account: string, before: Date | null, limit = 25): Promise<OrderHistoryEntry[]> {
    const rows = await this.sql`select o.*,
        (select coalesce(sum(r.amount_minor),0)::int from payment_refunds r where r.order_id=o.id and r.status='succeeded') refunded,
        exists(select 1 from payment_refunds r where r.order_id=o.id and r.status in ('pending','requires_action')) refunding,
        -- A subscription is revoked only once every paid month's access has been taken back.
        (exists(select 1 from purchase_fulfillments f where f.order_id=o.id) and not exists(select 1 from purchase_fulfillments f
          where f.order_id=o.id and not exists(select 1 from entitlement_revocations v where v.source=f.entitlement))) revoked
      from payment_orders o
      where o.account=${account} and o.mode=${this.mode}
        and coalesce(o.status_reason,'') not in ('checkout unavailable','checkout never opened','superseded')
        and o.created_at<${before ?? new Date('9999-01-01')}
      order by o.created_at desc,o.id desc limit ${Math.max(1, Math.min(50, limit))}`
    return rows.map((r) => {
      const o = r as unknown as Order & Record<string, unknown>
      const refunded = Number(r.refunded)
      const delivered = r.fulfilled_at != null
      return {
        ...this.view(o),
        createdAt: (r.created_at as Date).toISOString(),
        paidAt: r.paid_at ? (r.paid_at as Date).toISOString() : null,
        fulfillment: r.revoked
          ? 'revoked'
          : delivered
            ? 'delivered'
            : ['paid', 'review'].includes(String(r.status))
              ? 'pending'
              : 'none',
        fulfilledAt: delivered ? (r.fulfilled_at as Date).toISOString() : null,
        refund: r.refunding
          ? 'pending'
          : refunded <= 0
            ? 'none'
            : refunded >= Number(r.amount_minor)
              ? 'full'
              : 'partial',
        refundedMinor: refunded,
        receipt: receiptable(String(r.status), r.payment_intent != null || r.subscription != null),
      }
    })
  }

  /** The provider's receipt page for one of the account's paid orders, or null if it has none yet. */
  async receipt(account: string, id: string): Promise<string | null> {
    const order = await this.owned(account, id)
    const [row] = await this
      .sql`select payment_intent,(select f.invoice from purchase_fulfillments f where f.order_id=${id} and f.invoice is not null
        order by f.fulfilled_at desc limit 1) invoice from payment_orders where id=${id}`
    const paymentIntent = row?.payment_intent ? String(row.payment_intent) : null
    const invoice = row?.invoice ? String(row.invoice) : null
    if (!receiptable(order.status, !!(paymentIntent || invoice))) return null
    try {
      const url = await this.provider.receiptUrl({ paymentIntent, invoice })
      return url && isReceiptUrl(url) ? url : null
    } catch {
      throw new AccountError(503, 'The receipt is unavailable right now. Try again shortly.')
    }
  }

  /** Applies a server-side session read through the same transitions as a webhook. */
  private async reconcile(snap: CheckoutSnapshot) {
    if (snap.status === 'open') return
    const kind = snap.status === 'complete' ? 'checkout-completed' : 'checkout-expired'
    await this.apply({
      ...snap.outcome,
      kind,
      // One record per observed state. A later webhook for the same change is then a no-op.
      id: `retrieved:${snap.outcome.session}:${snap.status}:${snap.outcome.paid ? 'paid' : 'unpaid'}`,
      type: 'checkout.session.retrieved',
      created: this.now(),
      livemode: snap.livemode,
    })
  }

  private async owned(account: string, id: string) {
    const [o] = await this.sql<
      Order[]
    >`select * from payment_orders where id=${id} and account=${account} and mode=${this.mode}`
    // Another account's order is indistinguishable from a missing one.
    if (!o) throw new AccountError(404, 'Unknown order.')
    return o
  }

  private view(o: Order): OrderView {
    return {
      id: String(o.id),
      offer: String(o.product),
      name: commercialOffersById.get(o.product)?.name ?? String(o.product),
      season: o.season ? String(o.season) : null,
      status: String(o.status),
      cancelled: o.status_reason === 'cancelled',
      amountMinor: Number(o.amount_minor),
      currency: String(o.currency),
    }
  }

  /**
   * Confirms that this deployment's provider account matches its mode: every Price ID exists in that
   * mode at the catalog amount, and an enabled webhook endpoint for this origin receives every
   * subscribed event in the adapter's API version. Until it passes, checkout is refused.
   */
  async verifySetup(): Promise<string[]> {
    const result = await checkProviderSetup(this.provider, this.priceIds, this.publicOrigin, {
      webhookForwarded: this.options.webhookForwarded === true,
    })
    this.unavailable = result.unavailable
    this.setup = { ok: result.problems.length === 0, at: this.now().getTime() }
    return describeSetup(result)
  }

  /** Refuses checkout until setup verification passes. A failed check is retried after a minute. */
  private async requireSetup() {
    if (!this.setup?.ok && (!this.setup || this.now().getTime() - this.setup.at > setupRetryMs))
      await this.verifySetup()
    if (!this.setup?.ok)
      throw new AccountError(503, 'Checkout is unavailable. No payment was taken.')
  }

  /**
   * Opens hosted checkout for a verified account. The client names an offer and nothing else: the
   * amount, currency, Price ID, season and entitlement all come from server records. `requestKey`
   * identifies one confirmation in the client, so repeating it returns the same checkout.
   */
  async checkout(
    account: string,
    offerId: string,
    requestedSeason: string | null,
    requestKey: string | null = null,
  ): Promise<CheckoutLink> {
    const offer = commercialOffersById.get(offerId)
    if (!offer) throw new AccountError(404, 'Unknown product.')
    if (!this.checkoutEnabled)
      throw new AccountError(503, 'New purchases are paused. Existing purchases are not affected.')
    await this.requireSetup()
    if (requestKey) {
      const [prior] = await this
        .sql`select id from payment_orders where account=${account} and request_key=${requestKey}`
      if (prior) return this.resume(String(prior.id))
    }
    const at = this.now()
    const [product] = await this.sql`select * from commercial_products where id=${offerId}`
    const priceId = this.priceIds.get(offerId)
    if (!product?.enabled || !releasedOffer(offerId) || !priceId || this.unavailable.has(offerId))
      throw new AccountError(409, 'This product is not on sale.')
    await this.verifyPrice(offerId, priceId, Number(product.amount_minor), String(product.currency))
    const pass = offerId === premiumPassOffer ? await this.passSeason(requestedSeason, at) : null
    const season = pass?.id ?? null
    const entitlement = entitlementProduct(offerId, season)
    const exclusive =
      product.purchase_limit === 'none'
        ? null
        : [account, offerId, season].filter(Boolean).join('/')
    const order = randomUUID(),
      attempt = randomUUID()
    // A premium page closes by the season's end, so it cannot be paid once the season is over.
    const expiresAt = new Date(
      Math.min(at.getTime() + checkoutMinutes * 60_000, pass ? Date.parse(pass.endsAt) : Infinity),
    )
    let reuse: string | null
    try {
      reuse = await this.sql.begin(async (tx) => {
        const [owner] =
          await tx`select 1 from profiles where id=${account} and closed_at is null for update`
        if (!owner) throw new AccountError(404, 'Account unavailable.')
        // A temporary purchase restriction set by an owner. Play is not affected.
        const [restricted] = await tx`select 1 from purchase_restrictions
          where account=${account} and starts_at<=${at} and ends_at>${at} and lifted_at is null`
        if (restricted)
          throw new AccountError(
            403,
            'New purchases are temporarily unavailable on this account. Contact support for help.',
          )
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
            await tx`select o.id,o.status,a.status attempt,a.checkout_url,a.expires_at,a.created_at from payment_orders o
            left join payment_attempts a on a.order_id=o.id and a.status in ('creating','open')
            where o.exclusive_key=${exclusive} and o.status in ('open','paid','fulfilled','disputed','review')`
          if (live) {
            if (live.status !== 'open')
              throw new AccountError(409, 'This purchase is being processed.')
            // Another request is opening this checkout right now. Share its page when it is ready.
            if (
              live.attempt === 'creating' &&
              at.getTime() - new Date(live.created_at).getTime() < staleCreationMs
            )
              return String(live.id)
            // An unexpired page for the same item is reused instead of opening a second payment.
            if (live.checkout_url && new Date(live.expires_at).getTime() > at.getTime() + 60_000)
              return String(live.id)
            await tx`update payment_attempts set status='expired',updated_at=${at} where order_id=${live.id} and status in ('creating','open')`
            await tx`update payment_orders set status='expired',status_reason='superseded',exclusive_key=null,updated_at=${at} where id=${live.id}`
          }
        } else {
          const [row] =
            await tx`select count(*)::int open from payment_orders where account=${account} and status='open' and mode=${this.mode}`
          if (Number(row?.open ?? 0) >= maxOpenOrders)
            throw new AccountError(429, 'Finish or close your open checkouts first.')
        }
        await tx`insert into payment_orders(id,account,product,season,entitlement_product,provider,mode,amount_minor,currency,status,exclusive_key,request_key,created_at,updated_at)
          values(${order},${account},${offerId},${season},${entitlement},${this.provider.name},${this.mode},
            ${Number(product.amount_minor)},${String(product.currency)},'open',${exclusive},${requestKey},${at},${at})`
        await tx`insert into payment_attempts(id,order_id,status,created_at,expires_at,updated_at,provider_price)
          values(${attempt},${order},'creating',${at},${expiresAt},${at},${priceId})`
        return null
      })
    } catch (error) {
      // The same confirmation arrived twice at once. The first request owns the order.
      if (
        requestKey &&
        (error as { constraint_name?: string }).constraint_name === 'order_request'
      ) {
        const [prior] = await this
          .sql`select id from payment_orders where account=${account} and request_key=${requestKey}`
        if (prior) return this.resume(String(prior.id))
      }
      throw error
    }
    if (reuse) return this.resume(reuse)
    const [customer] = await this
      .sql`select customer from payment_customers where account=${account} and provider=${this.provider.name} and mode=${this.mode}`
    const back = (result: string) =>
      `${this.publicOrigin}/?purchase=${encodeURIComponent(order)}&result=${result}`
    let session: CheckoutSession | undefined
    try {
      session = await this.provider.createCheckout({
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
      // The created session must charge this order's amount in this deployment's mode.
      if (
        session.livemode !== (this.mode === 'live') ||
        session.amountSubtotal !== Number(product.amount_minor) ||
        session.currency !== String(product.currency) ||
        !session.url.startsWith(checkoutOrigin + '/')
      )
        throw new AccountError(503, 'Checkout is unavailable. No payment was taken.')
      await this
        .sql`update payment_attempts set status='open',provider_session=${session.id},checkout_url=${session.url},
        expires_at=${session.expiresAt},updated_at=${this.now()} where id=${attempt}`
      return { order, url: session.url, expiresAt: session.expiresAt.toISOString() }
    } catch (error) {
      if (session) await this.provider.expireCheckout(session.id).catch(() => {})
      const failed = this.now()
      await this
        .sql`update payment_attempts set status='failed',provider_session=${session?.id ?? null},updated_at=${failed} where id=${attempt}`
      await this
        .sql`update payment_orders set status='failed',status_reason='checkout unavailable',exclusive_key=null,updated_at=${failed} where id=${order}`
      if (error instanceof AccountError) throw error
      throw new AccountError(503, 'Checkout is unavailable. No payment was taken.')
    }
  }

  /** The hosted page of an order that already exists, waiting briefly while it is being created. */
  private async resume(order: string): Promise<CheckoutLink> {
    await this.awaitOpening(order)
    const [row] = await this.sql`select o.status,a.checkout_url,a.expires_at from payment_orders o
      left join payment_attempts a on a.order_id=o.id and a.status='open'
      where o.id=${order}`
    if (row?.status === 'open' && row.checkout_url)
      return {
        order,
        url: String(row.checkout_url),
        expiresAt: new Date(row.expires_at).toISOString(),
      }
    if (row?.status === 'failed')
      throw new AccountError(503, 'Checkout is unavailable. No payment was taken.')
    throw new AccountError(409, 'This checkout has already closed. Start a new purchase.')
  }

  /** Polls while a concurrent request creates the provider session for `order`. */
  private async awaitOpening(order: string) {
    const deadline = Date.now() + openingWaitMs
    for (;;) {
      const [a] = await this
        .sql`select 1 from payment_attempts where order_id=${order} and status='creating'`
      if (!a) return
      if (Date.now() > deadline)
        throw new AccountError(409, 'Checkout is still opening. Try again in a moment.')
      await new Promise((r) => setTimeout(r, 150))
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
      price.livemode !== (this.mode === 'live') ||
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

  /**
   * The premium pass is sold for an announced or running season, the current one by default, until
   * the purchase cutoff before it ends. The order keeps this season whatever happens later.
   */
  private async passSeason(requested: string | null, at: Date) {
    const season = requested ? await seasonById(this.sql, requested) : await seasonAt(this.sql, at)
    if (!season || !premiumOffered(season, at))
      throw new AccountError(
        409,
        'Premium is only available while the season is announced or running.',
      )
    return season
  }

  /**
   * Durable receipt. A verified event is committed to the inbox as `pending` before anything else
   * happens, so a crash, a failed transaction or a restart cannot lose it. Answers `duplicate` when
   * the event was already received (applied, or pending with its own processor or retry).
   */
  async receive(event: PaymentEvent): Promise<'new' | 'duplicate'> {
    if (event.livemode !== (this.mode === 'live'))
      throw new AccountError(400, 'Event mode does not match this deployment.')
    const received = this.now()
    const rows = await this
      .sql`insert into payment_events(provider,mode,event,type,created_at,received_at,outcome,state,payload,next_attempt_at)
      values(${this.provider.name},${this.mode},${event.id},${event.type},${event.created},${received},'pending','pending',
        ${this.sql.json(serializeEvent(event))},${new Date(received.getTime() + inlineGraceMs)})
      on conflict do nothing returning event`
    return rows.length ? 'new' : 'duplicate'
  }

  /**
   * Applies one pending inbox event exactly once. Paid checkouts are first confirmed against the
   * provider's own record of the session. The order transition, any grant and the event's `applied`
   * state commit together. Concurrent processors skip an event another one holds. On failure the
   * attempt is counted and a retry is scheduled; the error is rethrown.
   * Returns the outcome, or null when there was nothing left to do.
   */
  async process(id: string): Promise<string | null> {
    const [row] = await this.sql`select payload,attempts from payment_events
      where provider=${this.provider.name} and mode=${this.mode} and event=${id} and state='pending'`
    if (!row) return null
    try {
      const event = await this.authoritative(reviveEvent(row.payload as SerializedEvent))
      return await this.sql.begin(async (tx) => {
        const [held] = await tx`select 1 from payment_events
          where provider=${this.provider.name} and mode=${this.mode} and event=${id} and state='pending'
          for update skip locked`
        if (!held) return null
        const { outcome, order } = await this.transition(tx, event)
        await tx`update payment_events set state='applied',outcome=${outcome},order_id=${order},
          applied_at=${this.now()},attempts=attempts+1,next_attempt_at=null,last_error=null
          where provider=${this.provider.name} and mode=${this.mode} and event=${id}`
        return outcome
      })
    } catch (error) {
      const attempts = Number(row.attempts) + 1
      const delay = Math.min(retryCapMs, retryBaseMs * 2 ** Math.min(attempts - 1, 16))
      await this.sql`update payment_events set attempts=${attempts},
        next_attempt_at=${new Date(this.now().getTime() + delay)},last_error=${errorSummary(error)}
        where provider=${this.provider.name} and mode=${this.mode} and event=${id} and state='pending'`.catch(
        () => {},
      )
      throw error
    }
  }

  /**
   * Receives and processes one verified event. Once the event is durably received, a processing
   * failure answers `queued`: the inbox retries it, so the provider need not redeliver.
   */
  async apply(event: PaymentEvent): Promise<string> {
    if ((await this.receive(event)) === 'duplicate') {
      // A redelivery of an event whose processing stopped picks it up once its retry is due.
      const [due] = await this.sql`select 1 from payment_events
        where provider=${this.provider.name} and mode=${this.mode} and event=${event.id}
        and state='pending' and next_attempt_at<=${this.now()}`
      if (!due) return 'duplicate'
    }
    try {
      return (await this.process(event.id)) ?? 'duplicate'
    } catch {
      return 'queued'
    }
  }

  /**
   * Processes inbox events that are due: retries, out-of-order events waiting for their order, and
   * events whose processor stopped (a crash or restart) before applying them.
   */
  async drainInbox({ limit = 50, dueBy = this.now() }: { limit?: number; dueBy?: Date } = {}) {
    const due = await this.sql`select event from payment_events
      where provider=${this.provider.name} and mode=${this.mode} and state='pending'
      and (next_attempt_at is null or next_attempt_at<=${dueBy})
      order by received_at limit ${limit}`
    let applied = 0,
      failed = 0
    for (const { event } of due) {
      try {
        if (await this.process(String(event))) applied++
      } catch {
        failed++
      }
    }
    const [left] = await this.sql`select count(*)::int n from payment_events
      where provider=${this.provider.name} and mode=${this.mode} and state='pending'`
    return { applied, failed, pending: Number(left?.n ?? 0) }
  }

  /**
   * A paid checkout event is replaced by the provider's own current record of the session, read
   * with its line items, before anything is granted. Other events are used as signed.
   */
  private async authoritative(event: PaymentEvent): Promise<PaymentEvent> {
    // Invoice webhooks no longer name the payment. It is read so a refund of this period matches.
    if (event.kind === 'invoice-paid' && event.subscription && !event.paymentIntent)
      return { ...event, paymentIntent: await this.provider.invoicePaymentIntent(event.invoice) }
    if (
      (event.kind !== 'checkout-completed' && event.kind !== 'checkout-async-succeeded') ||
      !event.paid ||
      event.lineItems
    )
      return event
    const snap = await this.provider.retrieveCheckout(event.session)
    return {
      ...event,
      ...snap.outcome,
      paid:
        snap.status === 'complete' && snap.outcome.paid && snap.livemode === (this.mode === 'live'),
    }
  }

  /**
   * Recovery: compares open orders with the provider and applies what it reports, so a player who
   * paid and closed the browser is fulfilled even if every webhook was lost. Also drains the inbox
   * and closes checkouts whose creation never finished. With `apply: false` it only reports.
   */
  async reconcileOrders({
    olderThanMs = 15 * 60_000,
    limit = 100,
    apply = true,
    trigger = 'scheduled',
  }: { olderThanMs?: number; limit?: number; apply?: boolean; trigger?: string } = {}) {
    const started = this.now()
    const inbox = apply ? await this.drainInbox() : null
    const cutoff = new Date(started.getTime() - olderThanMs)
    let abandoned = 0
    if (apply) {
      // The player never received a page for these, so no payment can exist for them.
      const stale = await this
        .sql`update payment_attempts a set status='failed',updated_at=${started}
        from payment_orders o where a.order_id=o.id and o.mode=${this.mode} and a.status='creating'
        and a.created_at<${new Date(started.getTime() - staleCreationMs)} returning a.order_id`
      if (stale.length) {
        const ids = stale.map((r) => String(r.order_id))
        const closed = await this
          .sql`update payment_orders set status='failed',status_reason='checkout never opened',
          exclusive_key=null,updated_at=${started} where id in ${this.sql(ids)} and status='open' returning id`
        abandoned = closed.length
      }
    }
    const open = await this.sql`select o.id,a.provider_session from payment_orders o
      join payment_attempts a on a.order_id=o.id and a.status in ('open','completed') and a.provider_session is not null
      where o.mode=${this.mode} and o.status='open' and o.created_at<${cutoff}
      order by o.created_at limit ${limit}`
    const orders: { order: string; provider: string; paid: boolean; status: string }[] = []
    let errors = 0
    for (const row of open) {
      try {
        const snap = await this.provider.retrieveCheckout(String(row.provider_session))
        if (apply) await this.reconcile(snap)
        const [after] = await this.sql`select status from payment_orders where id=${row.id}`
        orders.push({
          order: String(row.id),
          provider: snap.status,
          paid: snap.outcome.paid,
          status: String(after?.status),
        })
      } catch {
        errors++
      }
    }
    const [counts] = await this.sql`select
      (select count(*)::int from payment_orders where mode=${this.mode} and status='review') review,
      (select count(*)::int from payment_orders where mode=${this.mode} and status='paid' and subscription is null) paid_unfulfilled,
      (select count(*)::int from payment_events where provider=${this.provider.name} and mode=${this.mode} and state='pending') pending_events`
    const summary = {
      checked: orders.length,
      fulfilled: orders.filter((o) => o.status === 'fulfilled' || o.status === 'paid').length,
      expired: orders.filter((o) => o.status === 'expired').length,
      stillOpen: orders.filter((o) => o.status === 'open').length,
      abandoned,
      errors,
      inbox,
      review: Number(counts?.review ?? 0),
      paidUnfulfilled: Number(counts?.paid_unfulfilled ?? 0),
      pendingEvents: Number(counts?.pending_events ?? 0),
      orders,
    }
    if (apply)
      await this
        .sql`insert into payment_reconciliations(id,mode,trigger,started_at,finished_at,summary)
        values(${randomUUID()},${this.mode},${trigger},${started},${this.now()},${this.sql.json({ ...summary, orders: orders.length })})`
    return summary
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
        const period = await this.periodByPaymentIntent(tx, event.paymentIntent)
        const order = period ? period.order : await this.byPaymentIntent(tx, event.paymentIntent)
        await tx`insert into payment_refunds(provider,mode,refund,order_id,payment_intent,amount_minor,currency,status,reason,created_at,updated_at)
          values(${this.provider.name},${this.mode},${event.refund},${order?.id ?? null},${event.paymentIntent},${event.amount},
            ${event.currency},${event.status},${event.reason},${at},${at})
          on conflict(provider,mode,refund) do update set status=excluded.status,reason=excluded.reason,updated_at=excluded.updated_at`
        // A refund issued from the admin portal follows the provider's state.
        await tx`update refund_requests set status=${refundState(event.status)},updated_at=${at}
          where provider_refund=${event.refund} and status in ('submitted','pending','succeeded','failed')`
        if (!order) {
          // The refund may arrive before the payment it reverses. Keep retrying for a while.
          if (this.now().getTime() - at.getTime() < unmatchedRetryMs)
            throw new RetryLater('Refunded payment not recorded yet.')
          return { outcome: 'unmatched-refund', order: null }
        }
        if (period) {
          // One billing period of a subscription: only that period's access ends.
          const [total] =
            await tx`select coalesce(sum(amount_minor),0)::int refunded from payment_refunds where provider=${this.provider.name}
              and mode=${this.mode} and payment_intent=${event.paymentIntent} and status='succeeded'`
          if (Number(total?.refunded ?? 0) < period.amount)
            return { outcome: 'partial-refund', order: order!.id }
          if (
            await revokeEntitlement(tx, {
              source: period.entitlement,
              at,
              reason: 'payment refunded',
            })
          ) {
            await reverseGrant(tx, {
              source: period.entitlement,
              order: order!.id,
              cause: 'refund',
              at,
            })
            return { outcome: 'period-refunded', order: order!.id }
          }
          return { outcome: 'ignored', order: order!.id }
        }
        const [total] =
          await tx`select coalesce(sum(amount_minor),0)::int refunded from payment_refunds where order_id=${order.id} and status='succeeded'`
        if (Number(total?.refunded ?? 0) < order.amount_minor)
          return { outcome: 'partial-refund', order: order.id }
        if (order.status === 'refunded' || order.status === 'charged-back')
          return { outcome: 'ignored', order: order.id }
        await this.revoke(tx, order.id, at, 'payment refunded', 'refund')
        await tx`update payment_orders set status='refunded',exclusive_key=null,updated_at=${at} where id=${order.id}`
        return { outcome: 'refunded', order: order.id }
      }
      case 'dispute': {
        const period = await this.periodByPaymentIntent(tx, event.paymentIntent)
        const order = period ? period.order : await this.byPaymentIntent(tx, event.paymentIntent)
        await tx`insert into payment_disputes(provider,mode,dispute,order_id,payment_intent,amount_minor,currency,status,reason,created_at,updated_at)
          values(${this.provider.name},${this.mode},${event.dispute},${order?.id ?? null},${event.paymentIntent},${event.amount},
            ${event.currency},${event.status},${event.reason},${at},${at})
          on conflict(provider,mode,dispute) do update set status=excluded.status,updated_at=excluded.updated_at`
        // Every dispute is reviewed by an owner. A dispute alone never restricts or bans anyone.
        if (order)
          await tx`insert into payment_support_cases(id,kind,account,order_id,reference,amount,status,opened_at)
            values(${randomUUID()},'dispute',${order.account},${order.id},${event.dispute},${event.amount},'open',${at})
            on conflict(kind,reference) do nothing`
        if (!order) {
          if (this.now().getTime() - at.getTime() < unmatchedRetryMs)
            throw new RetryLater('Disputed payment not recorded yet.')
          return { outcome: 'unmatched-dispute', order: null }
        }
        if (period) {
          if (event.status !== 'lost') return { outcome: 'disputed', order: order!.id }
          await revokeEntitlement(tx, {
            source: period.entitlement,
            at,
            reason: 'payment charged back',
          })
          await reverseGrant(tx, {
            source: period.entitlement,
            order: order!.id,
            cause: 'chargeback',
            at,
          })
          return { outcome: 'period-charged-back', order: order!.id }
        }
        if (event.status === 'lost') {
          if (order.status === 'charged-back') return { outcome: 'ignored', order: order.id }
          await this.revoke(tx, order.id, at, 'payment charged back', 'chargeback')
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
        if (outcome === 'fulfilled' && order.product === vipOffer) {
          const [grant] =
            await tx`select entitlement from purchase_fulfillments where invoice=${event.invoice}`
          await recordPaidPeriod(tx, {
            provider: this.provider.name,
            mode: this.mode,
            invoice: event.invoice,
            order: order.id,
            account: order.account,
            subscription: event.subscription,
            paymentIntent: event.paymentIntent,
            amountMinor: event.amountPaid,
            currency: event.currency,
            periodEnd: event.periodEnd,
            entitlement: String(grant!.entitlement),
            at,
          })
          // A paid invoice proves an active subscription. Record it if no subscription event has
          // arrived yet, so the player can manage it at once; a later event still updates it.
          await tx`insert into payment_subscriptions(provider,mode,subscription,account,order_id,customer,status,cancel_at_period_end,current_period_end,updated_at)
            values(${this.provider.name},${this.mode},${event.subscription},${order.account},${order.id},${event.customer},
              'active',false,${event.periodEnd},${at})
            on conflict(provider,mode,subscription) do nothing`
        }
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
          where payment_subscriptions.status not in ('canceled','incomplete_expired')
            and (payment_subscriptions.updated_at<=excluded.updated_at
              or excluded.status in ('canceled','incomplete_expired'))`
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

  /** A subscription billing period paid by this payment intent, with its order locked. */
  private async periodByPaymentIntent(tx: TransactionSql, intent: string | null) {
    if (!intent) return null
    const [row] = await tx`select order_id,entitlement,amount_minor from subscription_periods
      where provider=${this.provider.name} and mode=${this.mode} and payment_intent=${intent}`
    if (!row) return null
    const [order] = await tx<
      Order[]
    >`select * from payment_orders where id=${row.order_id} for update`
    return {
      order: order!,
      entitlement: String(row.entitlement),
      amount: Number(row.amount_minor),
    }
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
      payment_intent=${e.paymentIntent},subscription=${e.subscription},
      amount_total_minor=${e.amountTotal && e.amountTotal > 0 ? e.amountTotal : null} where id=${order.id}`
    if (e.customer)
      await tx`insert into payment_customers(account,provider,mode,customer,created_at)
        values(${order.account},${this.provider.name},${this.mode},${e.customer},${at}) on conflict do nothing`
    if (e.amountSubtotal !== order.amount_minor || e.currency !== order.currency) {
      await this.review(tx, order.id, at, 'amount mismatch')
      return 'amount-mismatch'
    }
    // Exactly one unit of the Price this order was opened with, for this order.
    if (!e.lineItems) throw Error('Paid checkout was not verified with the provider.')
    const [attempt] =
      await tx`select provider_price from payment_attempts where provider_session=${e.session}`
    const expected = attempt?.provider_price ?? this.priceIds.get(order.product) ?? null
    const [item, ...extra] = e.lineItems
    if (
      extra.length ||
      !item ||
      item.quantity !== 1 ||
      !expected ||
      item.price !== expected ||
      (e.metadataOrder !== null && e.metadataOrder !== order.id)
    ) {
      await this.review(tx, order.id, at, 'line item mismatch')
      return 'line-item-mismatch'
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

  /** The subscription this account can still manage: the newest one that has not ended. */
  private async liveSubscription(account: string) {
    const [row] = await this.sql`select * from payment_subscriptions
      where account=${account} and provider=${this.provider.name} and mode=${this.mode}
      order by (status in ('canceled','incomplete_expired')), updated_at desc limit 1`
    return row ?? null
  }

  async membership(account: string): Promise<MembershipView> {
    const at = this.now()
    const [product] = await this
      .sql`select amount_minor,currency from commercial_products where id=${vipOffer}`
    const sub = await this.liveSubscription(account)
    const [customer] = await this.sql`select 1 from payment_customers
      where account=${account} and provider=${this.provider.name} and mode=${this.mode}`
    const owned = new Set(
      (await this.sql`select item from inventory where account=${account}`).map((r) =>
        String(r.item),
      ),
    )
    const until = await membershipUntil(this.sql, account, at)
    const status = sub ? String(sub.status) : 'none'
    const cancelAtPeriodEnd = !!sub?.cancel_at_period_end
    return {
      amountMinor: Number(product?.amount_minor ?? 0),
      currency: String(product?.currency ?? 'usd'),
      interval: 'month',
      active: await membershipActive(this.sql, account, at),
      accessUntil: until && until > at ? until.toISOString() : null,
      status,
      renews: ['active', 'trialing', 'past_due'].includes(status) && !cancelAtPeriodEnd,
      cancelAtPeriodEnd,
      currentPeriodEnd: sub?.current_period_end
        ? new Date(sub.current_period_end as Date).toISOString()
        : null,
      canManageBilling: !!customer,
      periods: await paidPeriods(this.sql, account, this.mode),
      rewards: [
        ...membershipExclusives.map((d) => ({
          id: d.id,
          kind: 'exclusive' as const,
          owned: owned.has(d.id),
        })),
        ...membershipRewards.map((d) => ({
          id: d.id,
          kind: 'monthly' as const,
          owned: owned.has(d.id),
        })),
      ],
      benefits: benefitList,
    }
  }

  /**
   * A Customer Portal session for this account's customer record. The portal updates payment
   * methods, shows invoices and cancels; its changes reach us as verified webhooks.
   */
  async billingPortal(account: string): Promise<string> {
    const [customer] = await this.sql`select customer from payment_customers
      where account=${account} and provider=${this.provider.name} and mode=${this.mode}`
    if (!customer) throw new AccountError(409, 'No billing account yet.')
    let url: string
    try {
      url = await this.provider.createPortalSession(
        String(customer.customer),
        `${this.publicOrigin}/?membership=1`,
      )
    } catch {
      throw new AccountError(503, 'Billing management is unavailable. Try again shortly.')
    }
    if (!url.startsWith(portalOrigin + '/'))
      throw new AccountError(503, 'Billing management is unavailable. Try again shortly.')
    return url
  }

  /**
   * Cancels at the end of the paid period, or resumes a pending cancellation. The provider's
   * answer is recorded like its webhook; access already paid for is never shortened.
   */
  async setCancelAtPeriodEnd(account: string, cancel: boolean): Promise<MembershipView> {
    const sub = await this.liveSubscription(account)
    if (!sub || !['active', 'trialing', 'past_due'].includes(String(sub.status)))
      throw new AccountError(409, 'There is no membership to change.')
    let snap: SubscriptionSnapshot
    try {
      snap = await this.provider.updateSubscription(String(sub.subscription), cancel)
    } catch {
      throw new AccountError(503, 'Billing is unavailable. Nothing was changed.')
    }
    if (snap.subscription !== sub.subscription || snap.livemode !== (this.mode === 'live'))
      throw new AccountError(503, 'Billing is unavailable. Nothing was changed.')
    const at = this.now()
    await this.sql.begin((tx) =>
      this.transition(tx, {
        id: 'local/' + randomUUID(),
        type: 'customer.subscription.updated',
        created: at,
        livemode: snap.livemode,
        kind: 'subscription-changed',
        subscription: snap.subscription,
        customer: snap.customer,
        status: snap.status,
        cancelAtPeriodEnd: snap.cancelAtPeriodEnd,
        periodEnd: snap.periodEnd,
        order: snap.order ?? String(sub.order_id),
      }),
    )
    return this.membership(account)
  }

  /** Expanded personal analytics, a benefit of an active membership. */
  async insights(account: string) {
    const at = this.now()
    if (!(await membershipActive(this.sql, account, at)))
      throw new AccountError(403, 'Personal insights are a VIP membership benefit.')
    return personalInsights(this.sql, account, at)
  }

  /**
   * Stage 11.6 recovery: retries the grant of a paid one-time order that was not delivered, for
   * example after a storage failure or a season that closed during checkout and was rescheduled.
   * Mismatched payments and duplicates are never retried: they need a refund instead.
   */
  async retryFulfillment(id: string): Promise<string> {
    const at = this.now()
    return this.sql.begin(async (tx) => {
      const [order] = await tx<Order[]>`select * from payment_orders where id=${id} for update`
      if (!order) throw new AccountError(404, 'No such order.')
      if (order.subscription)
        throw new AccountError(409, 'Membership periods are granted by their paid invoices.')
      if (order.status !== 'paid' && order.status !== 'review')
        throw new AccountError(409, 'Only a paid order that was not delivered can be retried.')
      if (
        ['amount mismatch', 'line item mismatch', 'already owned'].includes(
          order.status_reason ?? '',
        )
      )
        throw new AccountError(409, 'This payment does not match its order. Refund it instead.')
      const [done] = await tx`select 1 from purchase_fulfillments where order_id=${id}`
      if (done) throw new AccountError(409, 'This order was already delivered.')
      await tx`update payment_orders set status='paid',status_reason=null,updated_at=${at} where id=${id}`
      return this.fulfill(tx, { ...order, status: 'paid' }, at, null, null)
    })
  }

  /**
   * Stage 11.6 recovery: asks the provider about one order and applies anything the server missed:
   * the Checkout result, and every refund and dispute on its payments. Each observed state is
   * applied as its own inbox event, so repeating a sync changes nothing.
   */
  async syncPayment(id: string) {
    const [order] = await this
      .sql`select * from payment_orders where id=${id} and mode=${this.mode}`
    if (!order) throw new AccountError(404, 'No such order.')
    let checkout: string | null = null
    const [attempt] = await this.sql`select provider_session from payment_attempts
      where order_id=${id} and provider_session is not null order by created_at desc limit 1`
    if (order.status === 'open' && attempt) {
      const snap = await this.provider.retrieveCheckout(String(attempt.provider_session))
      await this.reconcile(snap)
      checkout = snap.status
    }
    const intents = new Set<string>()
    const [fresh] = await this.sql`select payment_intent from payment_orders where id=${id}`
    if (fresh?.payment_intent) intents.add(String(fresh.payment_intent))
    for (const p of await this
      .sql`select payment_intent from subscription_periods where order_id=${id} and payment_intent is not null`)
      intents.add(String(p.payment_intent))
    const outcomes: string[] = []
    for (const intent of intents) {
      for (const r of await this.provider.listRefunds(intent)) {
        if (r.livemode !== (this.mode === 'live')) continue
        outcomes.push(
          await this.apply({
            kind: 'refund',
            id: `retrieved:${r.refund}:${r.status}`,
            type: 'refund.retrieved',
            created: this.now(),
            livemode: r.livemode,
            refund: r.refund,
            paymentIntent: r.paymentIntent,
            amount: r.amount,
            currency: r.currency,
            status: r.status,
            reason: r.reason,
          }),
        )
      }
      for (const d of await this.provider.listDisputes(intent)) {
        if (d.livemode !== (this.mode === 'live')) continue
        outcomes.push(
          await this.apply({
            kind: 'dispute',
            id: `retrieved:${d.dispute}:${d.status}`,
            type: 'charge.dispute.retrieved',
            created: this.now(),
            livemode: d.livemode,
            dispute: d.dispute,
            paymentIntent: d.paymentIntent,
            amount: d.amount,
            currency: d.currency,
            status: d.status,
            reason: d.reason,
          }),
        )
      }
    }
    return { checkout, applied: outcomes.filter((o) => o !== 'duplicate').length, outcomes }
  }

  private async review(tx: TransactionSql, order: string, at: Date, reason: string) {
    await tx`update payment_orders set status='review',status_reason=${reason},updated_at=${at} where id=${order}`
  }

  /**
   * Ends access granted by an order and reverses what it delivered, under the refund policy
   * (docs/refund-policy.md): purchased currency through compensating ledger entries, never below
   * zero, and designs the order added. Spent crystals open a support case.
   */
  private async revoke(
    tx: TransactionSql,
    order: string,
    at: Date,
    reason: string,
    cause: 'refund' | 'chargeback',
  ) {
    const grants =
      await tx`select entitlement from purchase_fulfillments where order_id=${order} order by fulfilled_at`
    for (const g of grants) {
      await revokeEntitlement(tx, { source: String(g.entitlement), at, reason })
      await reverseGrant(tx, { source: String(g.entitlement), order, cause, at })
    }
  }
}

/** A refund request's state for the provider's refund status. */
function refundState(status: string) {
  if (status === 'succeeded' || status === 'failed' || status === 'canceled') return status
  return 'pending'
}

/** An inbox payload: the normalized event with dates as ISO strings. */
type SerializedEvent = Record<string, unknown> & { created: string; periodEnd?: string | null }

function serializeEvent(event: PaymentEvent) {
  return JSON.parse(JSON.stringify(event)) as SerializedEvent
}

function reviveEvent(payload: SerializedEvent): PaymentEvent {
  return {
    ...payload,
    created: new Date(payload.created),
    ...('periodEnd' in payload
      ? { periodEnd: payload.periodEnd ? new Date(payload.periodEnd) : null }
      : {}),
  } as unknown as PaymentEvent
}

/** What an operator sees for a failed attempt: the error kind and a short message, no payload. */
function errorSummary(error: unknown) {
  if (!(error instanceof Error)) return 'unknown error'
  return (error.constructor.name + ': ' + error.message).slice(0, 200)
}

/** A payment was taken for these statuses, so the provider holds a receipt for it. */
function receiptable(status: string, referenced: boolean) {
  return referenced && !['open', 'failed', 'expired'].includes(status)
}
