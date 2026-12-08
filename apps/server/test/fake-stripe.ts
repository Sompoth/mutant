import { createServer, type IncomingMessage, type Server } from 'node:http'
import { randomUUID } from 'node:crypto'
import Stripe from 'stripe'
import { commercialOffers } from '@mutant-io/game-config'

/**
 * A local stand-in for the parts of the Stripe API that checkout uses, so tests drive the real
 * `stripe` SDK and adapter over HTTP without credentials or network access. It accepts sandbox
 * (`sk_test_`) keys only and mirrors the documented behaviours checkout depends on: idempotent
 * session creation, the `allowed_payment_method_types` filter, `expire` only from `open`, and
 * `livemode` on every object. It is a test fixture and is never part of a deployment.
 */
export interface FakeSession {
  id: string
  object: 'checkout.session'
  status: 'open' | 'complete' | 'expired'
  payment_status: 'paid' | 'unpaid'
  livemode: boolean
  mode: string
  url: string | null
  amount_subtotal: number
  amount_total: number
  currency: string
  client_reference_id: string
  metadata: Record<string, string>
  customer: string | null
  payment_intent: string | null
  subscription: string | null
  success_url: string
  cancel_url: string
  expires_at: number
  allowed_payment_method_types: string[]
  automatic_tax: { enabled: boolean }
}
export interface FakePrice {
  id: string
  object: 'price'
  livemode: boolean
  active: boolean
  currency: string
  unit_amount: number
  recurring: { interval: string } | null
  /** Stripe Tax needs every price to say whether its amount includes tax. */
  tax_behavior: 'inclusive' | 'exclusive' | 'unspecified'
}

/** A Billing subscription. Periods are 30 days; `renew` plays the part of a Stripe test clock. */
export interface FakeSubscription {
  id: string
  customer: string
  status: 'active' | 'past_due' | 'canceled'
  cancel_at_period_end: boolean
  metadata: Record<string, string>
  amount: number
  currency: string
  periodStart: number
  periodEnd: number
}
export interface FakeInvoice {
  id: string
  subscription: string
  customer: string
  amount: number
  currency: string
  status: 'paid' | 'open'
  periodStart: number
  periodEnd: number
  payment_intent: string | null
}
export interface FakeRefund {
  id: string
  object: 'refund'
  amount: number
  currency: string
  payment_intent: string
  status: 'pending' | 'succeeded' | 'failed' | 'canceled'
  reason: string | null
  created: number
  metadata: Record<string, string>
}
export interface FakeDispute {
  id: string
  object: 'dispute'
  amount: number
  currency: string
  payment_intent: string
  charge: string
  status: string
  reason: string
  created: number
  livemode: false
}
const periodSeconds = 30 * 86_400
/** Stripe's standard US card pricing, used only to give balance transactions a plausible fee. */
const fakeFee = (amount: number) => Math.round(amount * 0.029) + 30

export const fakeWebhookSecret = 'whsec_' + 'fakestripesigningsecret01'
export const fakeSecretKey = 'sk_test_' + 'fakestripe'.repeat(3)
export const fakePriceIds = new Map(
  commercialOffers.map((o) => [o.id, 'price_fake' + o.id.replace(/[^a-z0-9]/g, '')]),
)

export class FakeStripe {
  readonly sessions = new Map<string, FakeSession>()
  readonly prices = new Map<string, FakePrice>()
  /** Every create request as sent by the SDK: form fields and the idempotency key. */
  readonly creates: { params: Record<string, string>; idempotencyKey: string | undefined }[] = []
  readonly webhookEndpoints: {
    url: string
    status: 'enabled' | 'disabled'
    enabled_events: string[]
    api_version: string | null
  }[] = []
  /** Delay before answering a create, to hold concurrent requests in flight. */
  createDelayMs = 0
  failCreates = false
  /** Answers with a session for a different amount, as a misconfigured account would. */
  tamperAmount: number | null = null
  /** Session retrievals fail, as during a Stripe or network outage. */
  failRetrievals = false
  /** What each session sold, returned when a retrieval expands `line_items`. */
  readonly lineItems = new Map<string, { price: string; quantity: number }[]>()
  readonly subscriptions = new Map<string, FakeSubscription>()
  readonly invoices = new Map<string, FakeInvoice>()
  /** Customer Portal sessions created, with their return addresses. */
  readonly portalSessions: { customer: string; return_url: string }[] = []
  readonly refunds = new Map<string, FakeRefund>()
  readonly disputes = new Map<string, FakeDispute>()
  /** Refund creates fail with a server error, as during an outage. */
  failRefunds = false
  /** The status a new refund starts in. Card refunds usually succeed at once. */
  refundStatus: FakeRefund['status'] = 'succeeded'
  /** The rate Stripe Tax applies in this stand-in, in basis points of an exclusive price. */
  taxBasisPoints = 1000
  /** Payments whose charge has not settled to a balance transaction yet. */
  readonly unsettled = new Set<string>()
  private readonly refundKeys = new Map<string, { body: string; refund: string }>()
  private readonly idempotent = new Map<string, { body: string; session: string }>()
  private server: Server | undefined
  private sequence = 0
  port = 0

  constructor() {
    for (const o of commercialOffers) {
      const id = fakePriceIds.get(o.id)!
      this.prices.set(id, {
        id,
        object: 'price',
        livemode: false,
        active: true,
        currency: o.currency,
        unit_amount: o.amountMinor,
        recurring: o.billing === 'monthly' ? { interval: 'month' } : null,
        tax_behavior: 'unspecified',
      })
    }
  }

  async listen(port = 0) {
    this.server = createServer((req, res) => {
      void this.handle(req).then(
        ([status, body]) => {
          res.writeHead(status, { 'Content-Type': 'application/json', 'Request-Id': 'req_fake' })
          res.end(JSON.stringify(body))
        },
        () => {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: { type: 'api_error', message: 'Fake failure' } }))
        },
      )
    })
    await new Promise<void>((r) => this.server!.listen(port, '127.0.0.1', r))
    const address = this.server.address()
    if (!address || typeof address === 'string') throw Error('Fake Stripe has no listener')
    this.port = address.port
    return this
  }

  close() {
    return new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()))
  }

  /** An SDK client that talks to this stand-in. */
  client(key = fakeSecretKey) {
    return new Stripe(key, {
      host: '127.0.0.1',
      port: this.port,
      protocol: 'http',
      maxNetworkRetries: 0,
      timeout: 5_000,
    })
  }

  /** Registers the endpoint the deployment expects, with every event and the SDK's API version. */
  registerWebhook(url: string, events: readonly string[], apiVersion: string = Stripe.API_VERSION) {
    this.webhookEndpoints.push({
      url,
      status: 'enabled',
      enabled_events: [...events],
      api_version: apiVersion,
    })
  }

  /**
   * The payer completes the hosted page. A subscription session also starts the subscription and
   * pays its first invoice at `at`, as Stripe does.
   */
  pay(id: string, at = new Date()) {
    const s = this.sessions.get(id)
    if (!s || s.status !== 'open') throw Error('Session is not open: ' + id)
    s.status = 'complete'
    s.payment_status = 'paid'
    s.url = null
    s.customer = s.customer ?? 'cus_fake' + this.sequence
    if (s.mode === 'subscription') {
      s.subscription = 'sub_fake' + ++this.sequence
      const start = Math.floor(at.getTime() / 1000)
      this.subscriptions.set(s.subscription, {
        id: s.subscription,
        customer: s.customer,
        status: 'active',
        cancel_at_period_end: false,
        metadata: { ...s.metadata },
        amount: s.amount_total,
        currency: s.currency,
        periodStart: start,
        periodEnd: start + periodSeconds,
      })
      this.bill(s.subscription, true)
    } else s.payment_intent = 'pi_fake' + ++this.sequence
    return s
  }

  /** An invoice for the subscription's current period, paid or left open after a failed charge. */
  private bill(subscription: string, paid: boolean) {
    const sub = this.subscriptions.get(subscription)!
    const invoice: FakeInvoice = {
      id: 'in_fake' + ++this.sequence,
      subscription,
      customer: sub.customer,
      amount: sub.amount,
      currency: sub.currency,
      status: paid ? 'paid' : 'open',
      periodStart: sub.periodStart,
      periodEnd: sub.periodEnd,
      payment_intent: paid ? 'pi_fakeinvoice' + this.sequence : null,
    }
    this.invoices.set(invoice.id, invoice)
    return invoice
  }

  /**
   * The test clock reaches the end of the period. A subscription set to cancel ends; otherwise the
   * next period starts and is charged, which succeeds or fails (`past_due`, invoice left open).
   */
  renew(subscription: string, paid = true) {
    const sub = this.subscriptions.get(subscription)!
    if (sub.cancel_at_period_end) {
      sub.status = 'canceled'
      return null
    }
    sub.periodStart = sub.periodEnd
    sub.periodEnd += periodSeconds
    sub.status = paid ? 'active' : 'past_due'
    return this.bill(subscription, paid)
  }

  /** Smart Retries or the player's new card pays an open invoice. */
  payInvoice(id: string) {
    const invoice = this.invoices.get(id)!
    invoice.status = 'paid'
    invoice.payment_intent = 'pi_fakeinvoice' + ++this.sequence
    this.subscriptions.get(invoice.subscription)!.status = 'active'
    return invoice
  }

  /** The `invoice` object of an `invoice.paid` event. It carries no payment intent in this API. */
  invoiceObject(id: string) {
    const i = this.invoices.get(id)!
    return {
      id: i.id,
      object: 'invoice',
      livemode: false,
      customer: i.customer,
      status: i.status,
      amount_paid: i.status === 'paid' ? i.amount : 0,
      currency: i.currency,
      parent: {
        type: 'subscription_details',
        subscription_details: { subscription: i.subscription },
      },
      lines: { data: [{ period: { start: i.periodStart, end: i.periodEnd } }] },
    }
  }

  subscriptionObject(id: string) {
    const s = this.subscriptions.get(id)!
    return {
      id: s.id,
      object: 'subscription',
      livemode: false,
      customer: s.customer,
      status: s.status,
      cancel_at_period_end: s.cancel_at_period_end,
      metadata: s.metadata,
      items: {
        object: 'list',
        data: [
          {
            id: 'si_' + s.id,
            object: 'subscription_item',
            current_period_start: s.periodStart,
            current_period_end: s.periodEnd,
          },
        ],
      },
    }
  }

  /** The amount and currency charged by a payment intent: a Checkout payment or an invoice. */
  private charged(paymentIntent: string) {
    const session = [...this.sessions.values()].find((s) => s.payment_intent === paymentIntent)
    if (session) return { amount: session.amount_total, currency: session.currency }
    const invoice = [...this.invoices.values()].find((i) => i.payment_intent === paymentIntent)
    return invoice ? { amount: invoice.amount, currency: invoice.currency } : null
  }

  /** A refund changes state later, as a bank-transfer or delayed card refund does. */
  settleRefund(id: string, status: FakeRefund['status']) {
    const r = this.refunds.get(id)!
    r.status = status
    return r
  }

  /** The cardholder's bank opens a dispute on a payment. */
  openDispute(paymentIntent: string, reason = 'fraudulent') {
    const paid = this.charged(paymentIntent)
    if (!paid) throw Error('No such payment: ' + paymentIntent)
    const d: FakeDispute = {
      id: 'dp_fake' + ++this.sequence,
      object: 'dispute',
      amount: paid.amount,
      currency: paid.currency,
      payment_intent: paymentIntent,
      charge: 'ch_fake' + paymentIntent.slice(7),
      status: 'needs_response',
      reason,
      created: Math.floor(Date.now() / 1000),
      livemode: false,
    }
    this.disputes.set(d.id, d)
    return d
  }
  closeDispute(id: string, status: 'won' | 'lost') {
    const d = this.disputes.get(id)!
    d.status = status
    return d
  }

  /** Stripe expires an abandoned session at `expires_at`. */
  lapse(id: string) {
    const s = this.sessions.get(id)!
    s.status = 'expired'
    s.url = null
    return s
  }

  /** A signed webhook delivery for a Stripe object, as Stripe would send it. */
  event(type: string, object: object, created = new Date(), id?: string) {
    const payload = JSON.stringify({
      id: id ?? 'evt_fake_' + randomUUID().replace(/-/g, ''),
      object: 'event',
      api_version: Stripe.API_VERSION,
      type,
      created: Math.floor(created.getTime() / 1000),
      livemode: false,
      data: { object },
    })
    return {
      payload,
      signature: Stripe.webhooks.generateTestHeaderString({ payload, secret: fakeWebhookSecret }),
    }
  }

  private async handle(req: IncomingMessage): Promise<[number, unknown]> {
    const auth = req.headers.authorization ?? ''
    if (!/^Bearer (sk|rk)_test_/.test(auth))
      return error(401, 'authentication_error', 'Sandbox keys only.')
    const body = await read(req)
    const params = Object.fromEntries(new URLSearchParams(body))
    const url = new URL(req.url ?? '/', 'http://fake')
    const path = url.pathname
    let m
    if (req.method === 'POST' && path === '/v1/checkout/sessions') {
      const key = header(req, 'idempotency-key')
      if (key) {
        const seen = this.idempotent.get(key)
        if (seen && seen.body !== body)
          return error(
            400,
            'idempotency_error',
            'Keys for idempotent requests can only be used with the same parameters.',
          )
        if (seen) return [200, this.sessions.get(seen.session)]
      }
      this.creates.push({ params, idempotencyKey: key })
      if (this.createDelayMs) await new Promise((r) => setTimeout(r, this.createDelayMs))
      if (this.failCreates) return error(500, 'api_error', 'Simulated outage.')
      if ('payment_method_types[0]' in params)
        return error(
          400,
          'invalid_request_error',
          'payment_method_types is not supported in this API version.',
        )
      const price = this.prices.get(params['line_items[0][price]'] ?? '')
      if (!price) return error(400, 'invalid_request_error', 'No such price.')
      if (params['line_items[0][quantity]'] !== '1')
        return error(400, 'invalid_request_error', 'Quantity must be 1.')
      const tax = params['automatic_tax[enabled]'] === 'true'
      if (tax && price.tax_behavior === 'unspecified')
        return error(400, 'invalid_request_error', 'Automatic tax requires a price tax_behavior.')
      const id = 'cs_test_fake' + ++this.sequence
      const amount = this.tamperAmount ?? price.unit_amount
      // A flat stand-in rate: exclusive prices gain tax on top, inclusive prices already hold it.
      const total =
        tax && price.tax_behavior === 'exclusive'
          ? amount + Math.round((amount * this.taxBasisPoints) / 10_000)
          : amount
      const metadata: Record<string, string> = {}
      const allowed: string[] = []
      for (const [k, v] of Object.entries(params)) {
        const meta = /^metadata\[(.+)\]$/.exec(k)
        if (meta) metadata[meta[1]!] = v
        if (/^allowed_payment_method_types\[\d+\]$/.test(k)) allowed.push(v)
      }
      const session: FakeSession = {
        id,
        object: 'checkout.session',
        status: 'open',
        payment_status: 'unpaid',
        livemode: false,
        mode: params.mode ?? 'payment',
        url: 'https://checkout.stripe.com/c/pay/' + id,
        amount_subtotal: amount,
        amount_total: total,
        currency: price.currency,
        client_reference_id: params.client_reference_id ?? '',
        metadata,
        customer: params.customer ?? null,
        payment_intent: null,
        subscription: null,
        success_url: params.success_url ?? '',
        cancel_url: params.cancel_url ?? '',
        expires_at: Number(params.expires_at),
        allowed_payment_method_types: allowed,
        automatic_tax: { enabled: tax },
      }
      this.sessions.set(id, session)
      this.lineItems.set(id, [{ price: price.id, quantity: 1 }])
      if (key) this.idempotent.set(key, { body, session: id })
      return [200, session]
    }
    if ((m = /^\/v1\/checkout\/sessions\/([^/]+)\/expire$/.exec(path)) && req.method === 'POST') {
      const s = this.sessions.get(m[1]!)
      if (!s) return error(404, 'invalid_request_error', 'No such checkout session.')
      if (s.status !== 'open')
        return error(400, 'invalid_request_error', 'Only open sessions can be expired.')
      return [200, this.lapse(s.id)]
    }
    if ((m = /^\/v1\/checkout\/sessions\/([^/]+)$/.exec(path)) && req.method === 'GET') {
      if (this.failRetrievals) return error(500, 'api_error', 'Simulated outage.')
      const s = this.sessions.get(m[1]!)
      if (!s) return error(404, 'invalid_request_error', 'No such checkout session.')
      const expand = [...url.searchParams].some(
        ([k, v]) => k.startsWith('expand') && v === 'line_items',
      )
      if (!expand) return [200, s]
      const items = this.lineItems.get(s.id) ?? []
      return [
        200,
        {
          ...s,
          line_items: {
            object: 'list',
            has_more: false,
            url: '/v1/checkout/sessions/' + s.id + '/line_items',
            data: items.map((i, n) => ({
              id: 'li_fake' + n,
              object: 'item',
              price: { id: i.price, object: 'price' },
              quantity: i.quantity,
            })),
          },
        },
      ]
    }
    if (path === '/v1/invoice_payments' && req.method === 'GET') {
      const invoice = this.invoices.get(url.searchParams.get('invoice') ?? '')
      if (!invoice) return error(404, 'invalid_request_error', 'No such invoice.')
      return [
        200,
        {
          object: 'list',
          url: '/v1/invoice_payments',
          has_more: false,
          data: invoice.payment_intent
            ? [
                {
                  id: 'inpay_' + invoice.id,
                  object: 'invoice_payment',
                  invoice: invoice.id,
                  status: 'paid',
                  payment: { type: 'payment_intent', payment_intent: invoice.payment_intent },
                },
              ]
            : [],
        },
      ]
    }
    if (path === '/v1/billing_portal/sessions' && req.method === 'POST') {
      const customer = params.customer ?? ''
      if (![...this.subscriptions.values()].some((s) => s.customer === customer))
        return error(400, 'invalid_request_error', 'No such customer.')
      this.portalSessions.push({ customer, return_url: params.return_url ?? '' })
      return [
        200,
        {
          id: 'bps_fake' + ++this.sequence,
          object: 'billing_portal.session',
          livemode: false,
          customer,
          return_url: params.return_url,
          url: 'https://billing.stripe.com/p/session/test_fake' + this.sequence,
        },
      ]
    }
    if ((m = /^\/v1\/subscriptions\/([^/]+)$/.exec(path))) {
      const sub = this.subscriptions.get(m[1]!)
      if (!sub) return error(404, 'invalid_request_error', 'No such subscription.')
      if (req.method === 'POST' && 'cancel_at_period_end' in params) {
        if (sub.status === 'canceled')
          return error(
            400,
            'invalid_request_error',
            'A canceled subscription can only update its metadata.',
          )
        sub.cancel_at_period_end = params.cancel_at_period_end === 'true'
      }
      return [200, this.subscriptionObject(sub.id)]
    }
    if (path === '/v1/refunds' && req.method === 'POST') {
      // Stripe's idempotency: the same key and parameters return the first refund again.
      const key = header(req, 'idempotency-key')
      const seen = key ? this.refundKeys.get(key) : undefined
      if (seen && seen.body !== body)
        return error(
          400,
          'idempotency_error',
          'Keys for idempotent requests can only be used with the same parameters.',
        )
      if (seen) return [200, this.refunds.get(seen.refund)]
      this.creates.push({ params, idempotencyKey: key })
      if (this.failRefunds) return error(500, 'api_error', 'Simulated outage.')
      const pi = params.payment_intent ?? ''
      const paid = this.charged(pi)
      if (!paid) return error(404, 'invalid_request_error', 'No such payment_intent.')
      const refunded = [...this.refunds.values()]
        .filter((r) => r.payment_intent === pi && r.status !== 'failed' && r.status !== 'canceled')
        .reduce((n, r) => n + r.amount, 0)
      const amount = params.amount ? Number(params.amount) : paid.amount - refunded
      if (amount < 1 || refunded + amount > paid.amount)
        return error(
          400,
          'invalid_request_error',
          'Refund amount is greater than the unrefunded amount on the charge.',
        )
      const metadata: Record<string, string> = {}
      for (const [k, v] of Object.entries(params)) {
        const meta = /^metadata\[(.+)\]$/.exec(k)
        if (meta) metadata[meta[1]!] = v
      }
      const refund: FakeRefund = {
        id: 're_fake' + ++this.sequence,
        object: 'refund',
        amount,
        currency: paid.currency,
        payment_intent: pi,
        status: this.refundStatus,
        reason: params.reason ?? null,
        created: Math.floor(Date.now() / 1000),
        metadata,
      }
      this.refunds.set(refund.id, refund)
      if (key) this.refundKeys.set(key, { body, refund: refund.id })
      return [200, refund]
    }
    if (path === '/v1/refunds' && req.method === 'GET') {
      const pi = url.searchParams.get('payment_intent')
      return [
        200,
        list(
          '/v1/refunds',
          [...this.refunds.values()].filter((r) => r.payment_intent === pi),
        ),
      ]
    }
    if (path === '/v1/disputes' && req.method === 'GET') {
      const pi = url.searchParams.get('payment_intent')
      return [
        200,
        list(
          '/v1/disputes',
          [...this.disputes.values()].filter((d) => d.payment_intent === pi),
        ),
      ]
    }
    if ((m = /^\/v1\/payment_intents\/([^/]+)$/.exec(path)) && req.method === 'GET') {
      const pi = m[1]!
      const paid = this.charged(pi)
      if (!paid) return error(404, 'invalid_request_error', 'No such payment intent.')
      const expansions = [...url.searchParams]
        .filter(([k]) => k.startsWith('expand'))
        .map(([, v]) => v)
      const fee = fakeFee(paid.amount)
      const balance = this.unsettled.has(pi)
        ? null
        : {
            id: 'txn_fake' + pi.slice(7),
            object: 'balance_transaction',
            amount: paid.amount,
            fee,
            net: paid.amount - fee,
            currency: paid.currency,
          }
      const charge = {
        id: 'ch_fake' + pi.slice(7),
        object: 'charge',
        livemode: false,
        receipt_url: 'https://pay.stripe.com/receipts/payment/fake_' + pi,
        balance_transaction: expansions.includes('latest_charge.balance_transaction')
          ? balance
          : (balance?.id ?? null),
      }
      const expand = expansions.some((v) => v === 'latest_charge' || v.startsWith('latest_charge.'))
      return [
        200,
        {
          id: pi,
          object: 'payment_intent',
          livemode: false,
          status: 'succeeded',
          amount: paid.amount,
          currency: paid.currency,
          latest_charge: expand ? charge : charge.id,
        },
      ]
    }
    if ((m = /^\/v1\/invoices\/([^/]+)$/.exec(path)) && req.method === 'GET')
      return [
        200,
        {
          id: m[1],
          object: 'invoice',
          livemode: false,
          hosted_invoice_url: 'https://invoice.stripe.com/i/fake_' + m[1],
        },
      ]
    if ((m = /^\/v1\/prices\/([^/]+)$/.exec(path)) && req.method === 'GET') {
      const p = this.prices.get(m[1]!)
      return p ? [200, p] : error(404, 'invalid_request_error', 'No such price.')
    }
    if (path === '/v1/webhook_endpoints' && req.method === 'GET')
      return [
        200,
        {
          object: 'list',
          url: '/v1/webhook_endpoints',
          has_more: false,
          data: this.webhookEndpoints.map((e, i) => ({
            id: 'we_fake' + i,
            object: 'webhook_endpoint',
            ...e,
          })),
        },
      ]
    return error(404, 'invalid_request_error', 'Unrecognized request URL.')
  }
}

function list(url: string, data: unknown[]) {
  return { object: 'list', url, has_more: false, data }
}
function header(req: IncomingMessage, name: string) {
  const v = req.headers[name]
  return typeof v === 'string' ? v : undefined
}
function error(status: number, type: string, message: string): [number, unknown] {
  return [status, { error: { type, message } }]
}
async function read(req: IncomingMessage) {
  const parts: Buffer[] = []
  for await (const chunk of req) parts.push(Buffer.from(chunk as Uint8Array))
  return Buffer.concat(parts).toString('utf8')
}
