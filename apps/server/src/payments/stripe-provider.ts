import Stripe from 'stripe'
import type { PaymentConfig } from './config.js'
import {
  allowedPaymentMethods,
  checkoutOrigin,
  type CheckoutOutcome,
  type CheckoutRequest,
  type CheckoutSession,
  type CheckoutSnapshot,
  type DisputeSnapshot,
  type FeeSnapshot,
  type PaymentEvent,
  type PaymentProvider,
  type ProviderPrice,
  type ReceiptReference,
  type RefundRequest,
  type RefundSnapshot,
  type SubscriptionSnapshot,
  type WebhookEndpointView,
} from './provider.js'

const idOf = (value: string | { id: string } | null | undefined) =>
  typeof value === 'string' ? value : (value?.id ?? null)

/** Stripe adapter: hosted Checkout, Price lookup and signed webhooks. Card data never reaches us. */
export class StripeProvider implements PaymentProvider {
  readonly name = 'stripe' as const
  readonly mode: PaymentConfig['mode']
  readonly automaticTax: boolean
  private readonly stripe: Stripe
  private readonly webhookSecret: string
  constructor(
    config: Pick<PaymentConfig, 'mode' | 'secretKey' | 'webhookSecret'> &
      Partial<Pick<PaymentConfig, 'automaticTax'>>,
    client?: Stripe,
  ) {
    this.mode = config.mode
    this.automaticTax = config.automaticTax === true
    this.webhookSecret = config.webhookSecret
    // The SDK pins its own API version, which the dashboard webhook endpoint must match.
    this.stripe =
      client ??
      new Stripe(config.secretKey, {
        maxNetworkRetries: 2,
        timeout: 10_000,
        appInfo: { name: 'mutant-io' },
      })
  }

  readonly apiVersion = Stripe.API_VERSION

  async createCheckout(r: CheckoutRequest): Promise<CheckoutSession> {
    // Internal identifiers only. Names, emails and addresses stay out of Stripe metadata.
    const metadata = { order: r.order, offer: r.offer, account: r.account }
    const session = await this.stripe.checkout.sessions.create(
      {
        mode: r.subscription ? 'subscription' : 'payment',
        line_items: [{ price: r.priceId, quantity: 1 }],
        // API 2026-09-30 and later replace `payment_method_types` with this filter.
        allowed_payment_method_types: [...allowedPaymentMethods],
        client_reference_id: r.order,
        metadata,
        ...(r.customer
          ? { customer: r.customer }
          : r.subscription
            ? {}
            : { customer_creation: 'always' as const }),
        ...(r.subscription
          ? { subscription_data: { metadata } }
          : { payment_intent_data: { metadata } }),
        allow_promotion_codes: false,
        // Stripe Tax, when approved: tax is calculated from the billing address on Stripe's page.
        ...(this.automaticTax
          ? {
              automatic_tax: { enabled: true },
              billing_address_collection: 'required' as const,
              ...(r.customer ? { customer_update: { address: 'auto' as const } } : {}),
            }
          : {}),
        success_url: r.successUrl,
        cancel_url: r.cancelUrl,
        expires_at: Math.floor(r.expiresAt.getTime() / 1000),
      },
      { idempotencyKey: 'checkout-' + r.attempt },
    )
    if (!session.url?.startsWith(checkoutOrigin + '/'))
      throw Error('Checkout session has no hosted Stripe URL.')
    return {
      id: session.id,
      url: session.url,
      expiresAt: new Date(session.expires_at * 1000),
      livemode: session.livemode,
      amountSubtotal: session.amount_subtotal ?? null,
      currency: session.currency ?? null,
    }
  }

  async retrieveCheckout(id: string) {
    return snapshot(await this.stripe.checkout.sessions.retrieve(id, { expand: ['line_items'] }))
  }

  async expireCheckout(id: string) {
    try {
      return snapshot(await this.stripe.checkout.sessions.expire(id))
    } catch (error) {
      // Only an open session can expire. A completed or expired one is reported as it stands.
      if (!(error instanceof Stripe.errors.StripeInvalidRequestError)) throw error
      return this.retrieveCheckout(id)
    }
  }

  async webhookEndpoints(): Promise<WebhookEndpointView[]> {
    const endpoints: WebhookEndpointView[] = []
    for await (const e of this.stripe.webhookEndpoints.list({ limit: 100 }))
      endpoints.push({
        url: e.url,
        enabled: e.status === 'enabled',
        events: e.enabled_events,
        apiVersion: e.api_version ?? null,
      })
    return endpoints
  }

  async retrievePrice(id: string): Promise<ProviderPrice> {
    const price = await this.stripe.prices.retrieve(id)
    return {
      id: price.id,
      livemode: price.livemode,
      active: price.active,
      currency: price.currency,
      unitAmount: price.unit_amount,
      interval: price.recurring?.interval ?? null,
      taxBehavior:
        price.tax_behavior === 'inclusive'
          ? 'inclusive'
          : price.tax_behavior === 'exclusive'
            ? 'exclusive'
            : price.tax_behavior
              ? 'unspecified'
              : null,
    }
  }

  async receiptUrl(ref: ReceiptReference) {
    if (ref.invoice) {
      const invoice = await this.stripe.invoices.retrieve(ref.invoice)
      return invoice.hosted_invoice_url ?? null
    }
    if (!ref.paymentIntent) return null
    const intent = await this.stripe.paymentIntents.retrieve(ref.paymentIntent, {
      expand: ['latest_charge'],
    })
    const charge = intent.latest_charge
    return charge && typeof charge === 'object' ? (charge.receipt_url ?? null) : null
  }

  async invoicePaymentIntent(invoice: string) {
    for await (const p of this.stripe.invoicePayments.list({ invoice, limit: 10 }))
      if (p.status === 'paid' && p.payment.type === 'payment_intent')
        return idOf(p.payment.payment_intent)
    return null
  }

  async createPortalSession(customer: string, returnUrl: string) {
    const session = await this.stripe.billingPortal.sessions.create({
      customer,
      return_url: returnUrl,
    })
    return session.url
  }

  async updateSubscription(id: string, cancelAtPeriodEnd: boolean): Promise<SubscriptionSnapshot> {
    const s = await this.stripe.subscriptions.update(id, {
      cancel_at_period_end: cancelAtPeriodEnd,
    })
    const end = s.items?.data?.[0]?.current_period_end
    return {
      subscription: s.id,
      customer: idOf(s.customer),
      status: s.status,
      cancelAtPeriodEnd: s.cancel_at_period_end,
      periodEnd: end ? new Date(end * 1000) : null,
      order: s.metadata?.order ?? null,
      livemode: s.livemode,
    }
  }

  async createRefund(r: RefundRequest): Promise<RefundSnapshot> {
    const refund = await this.stripe.refunds.create(
      { payment_intent: r.paymentIntent, amount: r.amount, metadata: r.metadata },
      { idempotencyKey: 'refund-' + r.idempotencyKey },
    )
    return refundSnapshot(refund, this.mode === 'live')
  }

  async listRefunds(paymentIntent: string) {
    const out: RefundSnapshot[] = []
    for await (const r of this.stripe.refunds.list({ payment_intent: paymentIntent, limit: 100 }))
      out.push(refundSnapshot(r, this.mode === 'live'))
    return out
  }

  async listDisputes(paymentIntent: string) {
    const out: DisputeSnapshot[] = []
    for await (const d of this.stripe.disputes.list({ payment_intent: paymentIntent, limit: 100 }))
      out.push({
        dispute: d.id,
        paymentIntent: idOf(d.payment_intent),
        amount: d.amount,
        currency: d.currency,
        status: d.status,
        reason: d.reason,
        created: new Date(d.created * 1000),
        livemode: d.livemode,
      })
    return out
  }

  async paymentFee(paymentIntent: string): Promise<FeeSnapshot | null> {
    const intent = await this.stripe.paymentIntents.retrieve(paymentIntent, {
      expand: ['latest_charge.balance_transaction'],
    })
    const charge = intent.latest_charge
    const bt = charge && typeof charge === 'object' ? charge.balance_transaction : null
    if (!bt || typeof bt !== 'object') return null
    return { feeMinor: bt.fee, netMinor: bt.net, currency: bt.currency }
  }

  async parseWebhook(rawBody: Buffer, signature: string | undefined): Promise<PaymentEvent> {
    if (!signature) throw new WebhookSignatureError()
    let event: Stripe.Event
    try {
      event = await this.stripe.webhooks.constructEventAsync(rawBody, signature, this.webhookSecret)
    } catch {
      throw new WebhookSignatureError()
    }
    return normalizeStripeEvent(event)
  }
}

export class WebhookSignatureError extends Error {
  constructor() {
    super('Webhook signature verification failed.')
  }
}

/** Refund objects carry no `livemode` flag; the key that read them decides the mode. */
function refundSnapshot(r: Stripe.Refund, livemode: boolean): RefundSnapshot {
  return {
    refund: r.id,
    paymentIntent: idOf(r.payment_intent),
    amount: r.amount,
    currency: r.currency,
    status: r.status ?? 'pending',
    reason: r.reason ?? null,
    created: new Date(r.created * 1000),
    livemode,
  }
}

/** Exported for tests, which sign real Stripe-shaped payloads with the SDK's test helper. */
export function normalizeStripeEvent(event: Stripe.Event): PaymentEvent {
  const envelope = {
    id: event.id,
    type: event.type,
    created: new Date(event.created * 1000),
    livemode: event.livemode,
  }
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
    case 'checkout.session.async_payment_failed':
    case 'checkout.session.expired': {
      const kind = {
        'checkout.session.completed': 'checkout-completed',
        'checkout.session.async_payment_succeeded': 'checkout-async-succeeded',
        'checkout.session.async_payment_failed': 'checkout-async-failed',
        'checkout.session.expired': 'checkout-expired',
      }[event.type]
      return { ...envelope, kind, ...checkout(event.data.object) } as PaymentEvent
    }
    case 'refund.created':
    case 'refund.updated': {
      const r = event.data.object
      return {
        ...envelope,
        kind: 'refund',
        refund: r.id,
        paymentIntent: idOf(r.payment_intent),
        amount: r.amount,
        currency: r.currency,
        status: r.status ?? 'pending',
        reason: r.reason ?? null,
      }
    }
    case 'charge.dispute.created':
    case 'charge.dispute.updated':
    case 'charge.dispute.closed': {
      const d = event.data.object
      return {
        ...envelope,
        kind: 'dispute',
        dispute: d.id,
        paymentIntent: idOf(d.payment_intent),
        amount: d.amount,
        currency: d.currency,
        status: d.status,
        reason: d.reason,
      }
    }
    case 'invoice.paid': {
      const i = event.data.object
      const line = i.lines?.data?.[0]
      return {
        ...envelope,
        kind: 'invoice-paid',
        invoice: i.id ?? '',
        subscription: idOf(i.parent?.subscription_details?.subscription),
        customer: idOf(i.customer),
        amountPaid: i.amount_paid,
        currency: i.currency,
        periodEnd: line?.period?.end ? new Date(line.period.end * 1000) : null,
        paymentIntent: null,
      }
    }
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted': {
      const s = event.data.object
      const end = s.items?.data?.[0]?.current_period_end
      return {
        ...envelope,
        kind: 'subscription-changed',
        subscription: s.id,
        customer: idOf(s.customer),
        status: s.status,
        cancelAtPeriodEnd: s.cancel_at_period_end,
        periodEnd: end ? new Date(end * 1000) : null,
        order: s.metadata?.order ?? null,
      }
    }
    default:
      return { ...envelope, kind: 'ignored' }
  }
}

function snapshot(s: Stripe.Checkout.Session): CheckoutSnapshot {
  const status: CheckoutSnapshot['status'] =
    s.status === 'complete' ? 'complete' : s.status === 'expired' ? 'expired' : 'open'
  return { status, livemode: s.livemode, outcome: checkout(s) }
}

function checkout(s: Stripe.Checkout.Session): CheckoutOutcome {
  return {
    session: s.id,
    order: s.client_reference_id ?? null,
    paid: s.payment_status === 'paid',
    amountSubtotal: s.amount_subtotal ?? null,
    amountTotal: s.amount_total ?? null,
    currency: s.currency ?? null,
    customer: idOf(s.customer),
    paymentIntent: idOf(s.payment_intent),
    subscription: idOf(s.subscription),
    metadataOrder: s.metadata?.order ?? null,
    // Present only when the session was retrieved with `expand: ['line_items']`.
    lineItems: s.line_items
      ? s.line_items.data.map((item) => ({ price: idOf(item.price), quantity: item.quantity }))
      : null,
  }
}
