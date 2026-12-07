import Stripe from 'stripe'
import type { PaymentConfig } from './config.js'
import type {
  CheckoutOutcome,
  CheckoutRequest,
  CheckoutSession,
  PaymentEvent,
  PaymentProvider,
  ProviderPrice,
} from './provider.js'

const idOf = (value: string | { id: string } | null | undefined) =>
  typeof value === 'string' ? value : (value?.id ?? null)

/** Stripe adapter: hosted Checkout, Price lookup and signed webhooks. Card data never reaches us. */
export class StripeProvider implements PaymentProvider {
  readonly name = 'stripe' as const
  readonly mode: PaymentConfig['mode']
  private readonly stripe: Stripe
  private readonly webhookSecret: string
  constructor(
    config: Pick<PaymentConfig, 'mode' | 'secretKey' | 'webhookSecret'>,
    client?: Stripe,
  ) {
    this.mode = config.mode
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

  async createCheckout(r: CheckoutRequest): Promise<CheckoutSession> {
    const metadata = { order: r.order, offer: r.offer }
    const session = await this.stripe.checkout.sessions.create(
      {
        mode: r.subscription ? 'subscription' : 'payment',
        line_items: [{ price: r.priceId, quantity: 1 }],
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
        success_url: r.successUrl,
        cancel_url: r.cancelUrl,
        expires_at: Math.floor(r.expiresAt.getTime() / 1000),
      },
      { idempotencyKey: 'checkout-' + r.attempt },
    )
    if (!session.url) throw Error('Checkout session has no hosted URL.')
    return { id: session.id, url: session.url, expiresAt: new Date(session.expires_at * 1000) }
  }

  async retrievePrice(id: string): Promise<ProviderPrice> {
    const price = await this.stripe.prices.retrieve(id)
    return {
      id: price.id,
      active: price.active,
      currency: price.currency,
      unitAmount: price.unit_amount,
      interval: price.recurring?.interval ?? null,
    }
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

function checkout(s: Stripe.Checkout.Session): CheckoutOutcome {
  return {
    session: s.id,
    order: s.client_reference_id ?? null,
    paid: s.payment_status === 'paid',
    amountSubtotal: s.amount_subtotal ?? null,
    currency: s.currency ?? null,
    customer: idOf(s.customer),
    paymentIntent: idOf(s.payment_intent),
    subscription: idOf(s.subscription),
  }
}
