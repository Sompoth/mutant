import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Sql } from 'postgres'
import { AccountError } from '../progression/contracts.js'
import { credential, payload } from '../progression/service.js'
import { digest } from '../progression/tokens.js'
import { rateLimit } from '../social/auth.js'
import { RetryLater, type PaymentStore } from './orders.js'
import { WebhookSignatureError } from './stripe-provider.js'

/** Stripe events are a few kilobytes. Anything larger is refused before verification. */
const maxWebhookBytes = 64 * 1024
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const orderPath =
  /^\/payments\/orders\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/(cancel))?$/

/**
 * `/payments/*`. With payments disabled, the catalog still lists proposed prices as unavailable and
 * every other route answers 404, so no provider call or webhook processing can happen.
 */
export class PaymentsHttp {
  constructor(
    readonly sql: Sql,
    readonly store: PaymentStore | null,
    readonly log: (event: string, fields: Record<string, string | number>) => void = () => {},
  ) {}

  async handle(path: string, req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Cache-Control', 'no-store')
    try {
      if (req.method === 'GET' && path === '/payments/catalog') {
        res.end(JSON.stringify(await this.catalog(req)))
        return
      }
      if (!this.store) throw new AccountError(404, 'Payments are not available.')
      if (path === '/payments/stripe/webhook' && req.method === 'POST') {
        res.end(JSON.stringify({ received: true, outcome: await this.webhook(req, this.store) }))
        return
      }
      const order = orderPath.exec(path)
      if (order && req.method === 'GET' && !order[2]) {
        const account = await this.purchaser(req)
        await rateLimit(this.sql, 'order-status', account, 240, 600)
        res.end(JSON.stringify(await this.store.status(account, order[1]!)))
        return
      }
      if (order && req.method === 'POST' && order[2] === 'cancel') {
        const data = await payload(req)
        if (Object.keys(data).length) throw new AccountError(400, 'Invalid cancel request.')
        const account = await this.purchaser(req)
        await rateLimit(this.sql, 'checkout-cancel', account, 30, 600)
        res.end(JSON.stringify(await this.store.cancel(account, order[1]!)))
        return
      }
      if (req.method === 'POST' && path === '/payments/checkout') {
        const data = await payload(req)
        const allowed = ['offer', 'season', 'quantity', 'requestId']
        if (
          typeof data.offer !== 'string' ||
          !/^[a-z0-9][a-z0-9.-]{1,59}$/.test(data.offer) ||
          ('season' in data &&
            (typeof data.season !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(data.season))) ||
          // One unit per checkout. Larger amounts are separate offers with their own prices.
          ('quantity' in data && data.quantity !== 1) ||
          ('requestId' in data &&
            (typeof data.requestId !== 'string' || !uuid.test(data.requestId))) ||
          Object.keys(data).some((k) => !allowed.includes(k))
        )
          // Prices, currencies and rewards are never accepted from the client.
          throw new AccountError(400, 'Invalid checkout request.')
        const account = await this.purchaser(req)
        await rateLimit(this.sql, 'checkout', account, 10, 600)
        const checkout = await this.store.checkout(
          account,
          data.offer,
          typeof data.season === 'string' ? data.season : null,
          typeof data.requestId === 'string' ? data.requestId : null,
        )
        this.log('checkout_opened', { offer: data.offer, mode: this.store.mode })
        res.end(JSON.stringify(checkout))
        return
      }
      throw new AccountError(404, 'Unknown payment action.')
    } catch (e) {
      res.statusCode =
        e instanceof WebhookSignatureError
          ? 400
          : e instanceof RetryLater
            ? 503
            : e instanceof AccountError
              ? e.status
              : 500
      if (res.statusCode >= 500 || e instanceof WebhookSignatureError)
        this.log('payment_error', {
          path,
          status: res.statusCode,
          kind: e instanceof Error ? e.constructor.name : 'unknown',
        })
      res.end(
        JSON.stringify({
          error:
            e instanceof AccountError || e instanceof WebhookSignatureError
              ? e.message
              : 'Payments are temporarily unavailable.',
        }),
      )
    }
  }

  /** A signed-in session of a verified account. Guests cannot pay: a lost cookie would lose the purchase. */
  private async purchaser(req: IncomingMessage) {
    const secret = credential(req)
    if (!secret) throw new AccountError(401, 'Sign in to a verified account to purchase.')
    const [row] = await this.sql`select g.account from guest_sessions g
      join profiles p on p.id=g.account and p.closed_at is null
      join identities i on i.account=g.account
      where g.digest=${digest(secret)} and g.expires_at>now() and g.authenticated_at is not null`
    if (!row) throw new AccountError(401, 'Sign in to a verified account to purchase.')
    return String(row.account)
  }

  private async catalog(req: IncomingMessage) {
    if (this.store) {
      const offers = await this.store.catalog()
      // A signed-in purchaser also learns which limited offers they already hold.
      const account = await this.purchaser(req).catch(() => null)
      const owned = account ? await this.store.ownedOffers(account) : new Set<string>()
      return {
        enabled: true,
        mode: this.store.mode,
        offers: offers.map((o) => ({ ...o, owned: owned.has(o.id) })),
      }
    }
    const rows = await this.sql`select * from commercial_products order by amount_minor,id`
    return {
      enabled: false,
      mode: null,
      offers: rows.map((r) => ({
        id: String(r.id),
        name: String(r.name),
        amountMinor: Number(r.amount_minor),
        currency: String(r.currency),
        billing: String(r.billing),
        limit: String(r.purchase_limit),
        purchasable: false,
        owned: false,
      })),
    }
  }

  private async webhook(req: IncomingMessage, store: PaymentStore) {
    const parts: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
      const bytes = Buffer.from(chunk as Uint8Array)
      size += bytes.length
      if (size > maxWebhookBytes) throw new AccountError(413, 'Event too large.')
      parts.push(bytes)
    }
    const signature = req.headers['stripe-signature']
    // Verified over the exact bytes received, before any parsing.
    const event = await store.provider.parseWebhook(
      Buffer.concat(parts),
      typeof signature === 'string' ? signature : undefined,
    )
    const outcome = await store.apply(event)
    this.log('payment_event', { type: event.type, outcome, mode: store.mode })
    return outcome
  }
}
