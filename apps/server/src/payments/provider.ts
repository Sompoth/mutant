import type { PaymentMode } from './config.js'

/**
 * The boundary between payment processing and the economy. An adapter turns provider objects into
 * these plain records. Nothing past this file knows provider types, and no card data ever crosses
 * it: hosted checkout collects payment details on the provider's own page.
 */
export interface PaymentProvider {
  readonly name: 'stripe'
  readonly mode: PaymentMode
  /** The API version this adapter sends and expects webhook payloads in. */
  readonly apiVersion: string
  /** True when checkout asks Stripe Tax to calculate tax (STRIPE_TAX_ENABLED). */
  readonly automaticTax?: boolean
  /** Server-created hosted checkout for one order. `attempt` is the idempotency key. */
  createCheckout(request: CheckoutRequest): Promise<CheckoutSession>
  /** The provider's current record of a session we created, with its line items. */
  retrieveCheckout(session: string): Promise<CheckoutSnapshot>
  /** Closes an open session so it can no longer be paid. A finished session is returned as it is. */
  expireCheckout(session: string): Promise<CheckoutSnapshot>
  /** The provider's current definition of a configured price, for amount verification. */
  retrievePrice(id: string): Promise<ProviderPrice>
  /** Configured webhook endpoints, to confirm that payment results can reach this deployment. */
  webhookEndpoints(): Promise<WebhookEndpointView[]>
  /**
   * The provider's own receipt page for a paid order: the charge receipt for a one-time payment,
   * the hosted invoice for a subscription period. Null when the provider has none yet.
   */
  receiptUrl(ref: ReceiptReference): Promise<string | null>
  /**
   * The payment intent that paid an invoice, so a refund of one billing period can be matched to it.
   * Invoice webhooks no longer carry it in this API version. Null if the invoice has no such payment.
   */
  invoicePaymentIntent(invoice: string): Promise<string | null>
  /** A Customer Portal session for subscription management, on the provider's own page. */
  createPortalSession(customer: string, returnUrl: string): Promise<string>
  /** Sets or clears cancellation at the end of the current paid period, and returns the result. */
  updateSubscription(
    subscription: string,
    cancelAtPeriodEnd: boolean,
  ): Promise<SubscriptionSnapshot>
  /**
   * Stage 11.6: issues a refund of `amount` against a payment intent. `idempotencyKey` is our refund
   * request ID, so a retried request never refunds twice. Metadata holds internal IDs only.
   */
  createRefund(request: RefundRequest): Promise<RefundSnapshot>
  /** Every refund the provider holds for a payment, to recover refund events that never arrived. */
  listRefunds(paymentIntent: string): Promise<RefundSnapshot[]>
  /** Every dispute the provider holds for a payment, for the same recovery. */
  listDisputes(paymentIntent: string): Promise<DisputeSnapshot[]>
  /**
   * The processing fee and net amount the provider recorded for a payment, from its balance
   * transaction. Null while the payment has no settled balance transaction yet.
   */
  paymentFee(paymentIntent: string): Promise<FeeSnapshot | null>
  /** Verifies the signature over the exact raw body, then normalizes. Throws on a bad signature. */
  parseWebhook(rawBody: Buffer, signature: string | undefined): Promise<PaymentEvent>
}

/** Where the provider delivers events, below the deployment's public origin. */
export const webhookPath = '/arena-net/payments/stripe/webhook'
/** Hosted Checkout pages are served from this origin only. The client refuses any other. */
export const checkoutOrigin = 'https://checkout.stripe.com'
/**
 * Cards (including Apple Pay and Google Pay card wallets, enabled in the Dashboard) and Link. All
 * of them confirm immediately; delayed methods such as bank debits stay excluded until their full
 * lifecycle is supported.
 */
export const allowedPaymentMethods = ['card', 'link'] as const

/** Receipts and invoices are served from these origins only. Any other address is discarded. */
export const receiptOrigins = ['https://pay.stripe.com', 'https://invoice.stripe.com'] as const
export function isReceiptUrl(url: string) {
  try {
    const parsed = new URL(url)
    return (
      (receiptOrigins as readonly string[]).includes(parsed.origin) && parsed.pathname.length > 1
    )
  } catch {
    return false
  }
}
/** Customer Portal pages are served from this origin only. */
export const portalOrigin = 'https://billing.stripe.com'
export interface SubscriptionSnapshot {
  subscription: string
  customer: string | null
  status: string
  cancelAtPeriodEnd: boolean
  periodEnd: Date | null
  /** Our order ID from the subscription's metadata. */
  order: string | null
  livemode: boolean
}
export interface RefundRequest {
  paymentIntent: string
  amount: number
  idempotencyKey: string
  /** Our order and refund request IDs. */
  metadata: { order: string; request: string }
}
export interface RefundSnapshot {
  refund: string
  paymentIntent: string | null
  amount: number
  currency: string
  /** `pending`, `requires_action`, `succeeded`, `failed` or `canceled`. */
  status: string
  reason: string | null
  created: Date
  livemode: boolean
}
export interface DisputeSnapshot {
  dispute: string
  paymentIntent: string | null
  amount: number
  currency: string
  status: string
  reason: string
  created: Date
  livemode: boolean
}
export interface FeeSnapshot {
  feeMinor: number
  netMinor: number
  currency: string
}
export interface ReceiptReference {
  paymentIntent: string | null
  invoice: string | null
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
  /** As created by the provider, compared with the order before the URL is handed out. */
  livemode: boolean
  amountSubtotal: number | null
  currency: string | null
}
export interface CheckoutSnapshot {
  status: 'open' | 'complete' | 'expired'
  livemode: boolean
  outcome: CheckoutOutcome
}
export interface WebhookEndpointView {
  url: string
  enabled: boolean
  events: readonly string[]
  apiVersion: string | null
}
export interface ProviderPrice {
  id: string
  livemode: boolean
  active: boolean
  currency: string
  unitAmount: number | null
  /** `month` for a monthly subscription, null for a one-time price. */
  interval: string | null
  /** Whether the amount includes tax, excludes it, or is unspecified (Stripe Tax needs one). */
  taxBehavior?: 'inclusive' | 'exclusive' | 'unspecified' | null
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
  /** What the customer was charged, including any tax. The refundable amount. */
  amountTotal?: number | null
  currency: string | null
  customer: string | null
  paymentIntent: string | null
  subscription: string | null
  /** Our order ID from the session metadata, compared with `order`. */
  metadataOrder: string | null
  /**
   * What was sold, from the provider's own record. Webhook payloads omit line items, so they are
   * null until the session is retrieved; nothing is granted before that retrieval.
   */
  lineItems: CheckoutLineItem[] | null
}
export interface CheckoutLineItem {
  price: string | null
  quantity: number | null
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
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
] as const
