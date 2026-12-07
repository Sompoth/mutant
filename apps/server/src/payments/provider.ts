import type { PaymentMode } from './config.js'

/**
 * The boundary between payment processing and the economy. An adapter turns provider objects into
 * these plain records. Nothing past this file knows provider types, and no card data ever crosses
 * it: hosted checkout collects payment details on the provider's own page.
 */
export interface PaymentProvider {
  readonly name: 'stripe'
  readonly mode: PaymentMode
  /** Server-created hosted checkout for one order. `attempt` is the idempotency key. */
  createCheckout(request: CheckoutRequest): Promise<CheckoutSession>
  /** The provider's current definition of a configured price, for amount verification. */
  retrievePrice(id: string): Promise<ProviderPrice>
  /** Verifies the signature over the exact raw body, then normalizes. Throws on a bad signature. */
  parseWebhook(rawBody: Buffer, signature: string | undefined): Promise<PaymentEvent>
}

export interface CheckoutRequest {
  order: string
  attempt: string
  account: string
  offer: string
  priceId: string
  subscription: boolean
  /** Existing provider customer for this account and mode, if any. */
  customer: string | null
  successUrl: string
  cancelUrl: string
  expiresAt: Date
}
export interface CheckoutSession {
  id: string
  url: string
  expiresAt: Date
}
export interface ProviderPrice {
  id: string
  active: boolean
  currency: string
  unitAmount: number | null
  /** `month` for a monthly subscription, null for a one-time price. */
  interval: string | null
}

interface Envelope {
  /** Provider event ID, unique per account and mode. */
  id: string
  type: string
  created: Date
  livemode: boolean
}
export interface CheckoutOutcome {
  session: string
  /** Our order ID from `client_reference_id`, or null for a session we did not create. */
  order: string | null
  /** True when the provider reports the funds as received. */
  paid: boolean
  /** Before discounts and tax. Compared with the order amount. */
  amountSubtotal: number | null
  currency: string | null
  customer: string | null
  paymentIntent: string | null
  subscription: string | null
}
export type PaymentEvent = Envelope &
  (
    | ({ kind: 'checkout-completed' } & CheckoutOutcome)
    | ({ kind: 'checkout-async-succeeded' } & CheckoutOutcome)
    | ({ kind: 'checkout-async-failed' } & CheckoutOutcome)
    | ({ kind: 'checkout-expired' } & CheckoutOutcome)
    | {
        kind: 'refund'
        refund: string
        paymentIntent: string | null
        amount: number
        currency: string
        status: string
        reason: string | null
      }
    | {
        kind: 'dispute'
        dispute: string
        paymentIntent: string | null
        amount: number
        currency: string
        status: string
        reason: string
      }
    | {
        kind: 'invoice-paid'
        invoice: string
        subscription: string | null
        customer: string | null
        amountPaid: number
        currency: string
        periodEnd: Date | null
        paymentIntent: string | null
      }
    | {
        kind: 'subscription-changed'
        subscription: string
        customer: string | null
        status: string
        cancelAtPeriodEnd: boolean
        periodEnd: Date | null
        /** Our order ID from the subscription's metadata. */
        order: string | null
      }
    | { kind: 'ignored' }
  )

/** The events the webhook endpoint subscribes to. Anything else is acknowledged and ignored. */
export const subscribedEvents = [
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'checkout.session.expired',
  'refund.created',
  'refund.updated',
  'charge.dispute.created',
  'charge.dispute.updated',
  'charge.dispute.closed',
  'invoice.paid',
  'customer.subscription.updated',
  'customer.subscription.deleted',
] as const
