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
}
export interface FakePrice {
  id: string
  object: 'price'
  livemode: boolean
  active: boolean
  currency: string
  unit_amount: number
  recurring: { interval: string } | null
}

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

  /** The payer completes the hosted page. */
  pay(id: string) {
    const s = this.sessions.get(id)
    if (!s || s.status !== 'open') throw Error('Session is not open: ' + id)
    s.status = 'complete'
    s.payment_status = 'paid'
    s.url = null
    s.customer = 'cus_fake' + this.sequence
    if (s.mode === 'subscription') s.subscription = 'sub_fake' + ++this.sequence
    else s.payment_intent = 'pi_fake' + ++this.sequence
    return s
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
      const id = 'cs_test_fake' + ++this.sequence
      const amount = this.tamperAmount ?? price.unit_amount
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
        amount_total: amount,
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
    if ((m = /^\/v1\/payment_intents\/([^/]+)$/.exec(path)) && req.method === 'GET') {
      const session = [...this.sessions.values()].find((s) => s.payment_intent === m![1])
      if (!session) return error(404, 'invalid_request_error', 'No such payment intent.')
      const charge = {
        id: 'ch_fake' + m[1]!.slice(7),
        object: 'charge',
        livemode: false,
        receipt_url: 'https://pay.stripe.com/receipts/payment/fake_' + m[1],
      }
      const expand = [...url.searchParams].some(
        ([k, v]) => k.startsWith('expand') && v === 'latest_charge',
      )
      return [
        200,
        {
          id: m[1],
          object: 'payment_intent',
          livemode: false,
          status: 'succeeded',
          amount: session.amount_total,
          currency: session.currency,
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
