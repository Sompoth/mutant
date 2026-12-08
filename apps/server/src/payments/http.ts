import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Sql } from 'postgres'
import { AccountError } from '../progression/contracts.js'
import { credential, payload } from '../progression/service.js'
import { digest } from '../progression/tokens.js'
import { rateLimit } from '../social/auth.js'
import { RetryLater, type PaymentStore } from './orders.js'
import { WebhookSignatureError } from './stripe-provider.js'
import { validEmail } from '../admin/schema.js'
import { releasedOffer, vipOffer } from '@mutant-io/game-config'
import { commercialPolicyVersion, type PolicyStatus } from '@mutant-io/shared'

/** Stripe events are a few kilobytes. Anything larger is refused before verification. */
const maxWebhookBytes = 64 * 1024
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const orderPath =
  /^\/payments\/orders\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/(cancel|receipt))?$/

export interface PaymentAccess {
  /**
   * Who may see and use this deployment's payments. `everyone` normally; `testers` keeps sandbox
   * offers, orders and history from ordinary players, so a sandbox on a public host is invisible.
   */
  audience: 'everyone' | 'testers'
  /** True for accounts allowed to test a `testers` deployment (operators). */
  tester: (req: IncomingMessage) => Promise<boolean>
  /** Shown to players for purchase help. Null when no address is configured. */
  supportEmail: string | null
  /**
   * Who may see and buy the VIP membership. `off` hides it entirely (offer, checkout and the
   * membership routes) while existing subscriptions keep receiving their webhooks.
   */
  membership: 'off' | 'testers' | 'everyone'
  /** True when the owner approved the current policy version (COMMERCIAL_POLICIES_APPROVED). */
  policiesApproved: boolean
}
/**
 * PAYMENT_SANDBOX_AUDIENCE: `everyone` or `testers`. Unset, a production server shows a sandbox only
 * to testers, so test purchases never appear to ordinary players on a public deployment.
 */
export function readPaymentAudience(env: NodeJS.ProcessEnv): PaymentAccess['audience'] {
  const value = env.PAYMENT_SANDBOX_AUDIENCE?.trim()
  if (!value) return env.NODE_ENV === 'production' ? 'testers' : 'everyone'
  if (value !== 'everyone' && value !== 'testers')
    throw Error('PAYMENT_SANDBOX_AUDIENCE must be everyone or testers.')
  return value
}
/**
 * VIP_MEMBERSHIP: `off`, `testers` or `everyone`. Unset, it is off in production and open in
 * development. VIP stays off on a public deployment until it is explicitly approved.
 */
export function readMembershipAudience(env: NodeJS.ProcessEnv): PaymentAccess['membership'] {
  const value = env.VIP_MEMBERSHIP?.trim()
  if (!value) return env.NODE_ENV === 'production' ? 'off' : 'everyone'
  if (value !== 'off' && value !== 'testers' && value !== 'everyone')
    throw Error('VIP_MEMBERSHIP must be off, testers or everyone.')
  return value
}
/** SUPPORT_EMAIL: the address players contact about purchases. Optional. */
export function readSupportEmail(env: NodeJS.ProcessEnv) {
  const value = env.SUPPORT_EMAIL?.trim()
  if (!value) return null
  if (!validEmail(value)) throw Error('SUPPORT_EMAIL must be an email address.')
  return value
}
const everyone: PaymentAccess = {
  audience: 'everyone',
  tester: async () => false,
  supportEmail: null,
  membership: 'everyone',
  policiesApproved: false,
}

/**
 * `/payments/*`. With payments disabled, the catalog still lists proposed prices as unavailable and
 * every other route answers 404, so no provider call or webhook processing can happen.
 */
export class PaymentsHttp {
  constructor(
    readonly sql: Sql,
    readonly store: PaymentStore | null,
    readonly log: (event: string, fields: Record<string, string | number>) => void = () => {},
    readonly access: PaymentAccess = everyone,
  ) {}

  /** The store, if this request may use it. Webhooks never pass through here. */
  private async storeFor(req: IncomingMessage) {
    if (!this.store) return null
    if (this.access.audience === 'everyone') return this.store
    return (await this.access.tester(req).catch(() => false)) ? this.store : null
  }

  /** True when this request may see the VIP membership. */
  private async vipFor(req: IncomingMessage) {
    if (this.access.membership === 'everyone') return true
    if (this.access.membership === 'off') return false
    return this.access.tester(req).catch(() => false)
  }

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
      const store = await this.storeFor(req)
      if (!store) throw new AccountError(404, 'Payments are not available.')
      if (req.method === 'GET' && path === '/payments/orders') {
        const account = await this.purchaser(req)
        await rateLimit(this.sql, 'order-history', account, 120, 600)
        const raw = new URL(req.url ?? '', 'http://local').searchParams.get('before')
        const before = raw ? new Date(raw) : null
        if (before && Number.isNaN(before.getTime()))
          throw new AccountError(400, 'Invalid history cursor.')
        const orders = await store.history(account, before)
        res.end(
          JSON.stringify({
            mode: store.mode,
            supportEmail: this.access.supportEmail,
            orders,
            more: orders.length === 25 ? orders.at(-1)!.createdAt : null,
          }),
        )
        return
      }
      const order = orderPath.exec(path)
      if (order && req.method === 'GET' && !order[2]) {
        const account = await this.purchaser(req)
        await rateLimit(this.sql, 'order-status', account, 240, 600)
        res.end(JSON.stringify(await store.status(account, order[1]!)))
        return
      }
      if (order && req.method === 'GET' && order[2] === 'receipt') {
        const account = await this.purchaser(req)
        await rateLimit(this.sql, 'order-receipt', account, 30, 600)
        res.end(JSON.stringify({ url: await store.receipt(account, order[1]!) }))
        return
      }
      if (order && req.method === 'POST' && order[2] === 'cancel') {
        const data = await payload(req)
        if (Object.keys(data).length) throw new AccountError(400, 'Invalid cancel request.')
        const account = await this.purchaser(req)
        await rateLimit(this.sql, 'checkout-cancel', account, 30, 600)
        res.end(JSON.stringify(await store.cancel(account, order[1]!)))
        return
      }
      if (path.startsWith('/payments/membership')) {
        if (!(await this.vipFor(req))) throw new AccountError(404, 'Payments are not available.')
        const account = await this.purchaser(req)
        if (req.method === 'GET' && path === '/payments/membership') {
          await rateLimit(this.sql, 'membership', account, 120, 600)
          res.end(JSON.stringify(await store.membership(account)))
          return
        }
        if (req.method === 'GET' && path === '/payments/membership/insights') {
          await rateLimit(this.sql, 'membership-insights', account, 60, 600)
          res.end(JSON.stringify(await store.insights(account)))
          return
        }
        if (req.method === 'POST' && path === '/payments/membership/portal') {
          const data = await payload(req)
          if (Object.keys(data).length) throw new AccountError(400, 'Invalid billing request.')
          await rateLimit(this.sql, 'billing-portal', account, 10, 600)
          res.end(JSON.stringify({ url: await store.billingPortal(account) }))
          return
        }
        if (req.method === 'POST' && path === '/payments/membership/cancel') {
          const data = await payload(req)
          if (typeof data.cancel !== 'boolean' || Object.keys(data).length !== 1)
            throw new AccountError(400, 'Invalid membership request.')
          await rateLimit(this.sql, 'membership-cancel', account, 10, 600)
          const view = await store.setCancelAtPeriodEnd(account, data.cancel)
          this.log('membership_changed', { cancel: data.cancel ? 1 : 0, mode: store.mode })
          res.end(JSON.stringify(view))
          return
        }
        throw new AccountError(404, 'Unknown payment action.')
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
        if (data.offer === vipOffer && !(await this.vipFor(req)))
          throw new AccountError(404, 'Unknown product.')
        const account = await this.purchaser(req)
        await rateLimit(this.sql, 'checkout', account, 10, 600)
        const checkout = await store.checkout(
          account,
          data.offer,
          typeof data.season === 'string' ? data.season : null,
          typeof data.requestId === 'string' ? data.requestId : null,
        )
        this.log('checkout_opened', { offer: data.offer, mode: store.mode })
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
    const store = await this.storeFor(req)
    // A signed-in purchaser also learns which limited offers they already hold.
    const account = await this.purchaser(req).catch(() => null)
    const supportEmail = this.access.supportEmail
    // The membership is not listed at all until it is approved for this audience.
    const vip = await this.vipFor(req)
    const listed = (id: string) => releasedOffer(id) && (vip || id !== vipOffer)
    const policies: PolicyStatus = {
      version: commercialPolicyVersion,
      approved: this.access.policiesApproved,
    }
    if (store) {
      const offers = (await store.catalog()).filter((o) => listed(o.id))
      const owned = account ? await store.ownedOffers(account) : new Set<string>()
      return {
        enabled: true,
        mode: store.mode,
        signedIn: !!account,
        supportEmail,
        policies,
        // Tax is calculated by Stripe on the checkout page only when Stripe Tax is enabled.
        tax: store.provider.automaticTax ? 'calculated-at-checkout' : 'none',
        offers: offers.map((o) => ({ ...o, owned: owned.has(o.id) })),
      }
    }
    const rows = await this.sql`select * from commercial_products order by amount_minor,id`
    return {
      enabled: false,
      mode: null,
      signedIn: !!account,
      supportEmail,
      policies,
      tax: 'none',
      offers: rows
        .filter((r) => listed(String(r.id)))
        .map((r) => ({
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
