import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Sql, TransactionSql } from 'postgres'
import type {
  AdminAuditRow,
  AdminLive,
  AdminMe,
  AdminOrderDetail,
  AdminOrderRow,
  AdminPaymentsStatus,
  AdminPlayerDetail,
  AdminPlayerRow,
  AdminReport,
  AdminUser,
} from '@mutant-io/shared'
import { AccountError } from '../progression/contracts.js'
import { credential } from '../progression/service.js'
import { digest } from '../progression/tokens.js'
import type { PostgresProgress } from '../progression/postgres.js'
import { adjustBalance, refundPurchase, scheduleCollection } from '../progression/shop.js'
import { initialSeason, scheduleSeason } from '../progression/season-calendar.js'
import { seasonalEventTemplates } from '@mutant-io/game-config'
import { scheduleSeasonalEvent } from '../progression/seasonal-events.js'
import { rateLimit } from '../social/auth.js'
import type { PaymentStore } from '../payments/orders.js'
import type { PaymentOperations } from '../payments/operations.js'
import { orderRow } from '../payments/operations.js'
import { validEmail } from './schema.js'
import {
  addLogoArt,
  banClanLogo,
  editLogoArt,
  logoArt,
  logoReview,
} from '../social/clan-identity.js'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v === null ? null : String(v))
const bad = (message: string) => new AccountError(400, message)
const hidden = () => new AccountError(404, 'Not found.')
function reason(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 100)
    throw bad('Give a reason of 1 to 100 characters.')
  return value.trim()
}
function account(value: unknown) {
  if (typeof value !== 'string' || !uuid.test(value)) throw bad('Unknown account.')
  return value
}
function window(starts: Date, ends: Date | null, now: Date): 'scheduled' | 'active' | 'ended' {
  return ends && ends <= now ? 'ended' : starts > now ? 'scheduled' : 'active'
}

/** Same-origin JSON with the game's request header. Season and event drafts need up to 64 KB. */
async function body(req: IncomingMessage) {
  if (
    req.headers['content-type']?.split(';')[0] !== 'application/json' ||
    req.headers['x-mutant-request'] !== '1' ||
    req.headers['sec-fetch-site'] === 'cross-site'
  )
    throw new AccountError(403, 'Use the admin portal to perform this action.')
  let size = 0
  const parts: Buffer[] = []
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk as Uint8Array)
    size += bytes.length
    if (size > 65_536) throw new AccountError(413, 'Request too large.')
    parts.push(bytes)
  }
  try {
    const raw: unknown = JSON.parse(Buffer.concat(parts).toString('utf8'))
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>
  } catch {
    /* One answer for every malformed body. */
  }
  throw bad('Invalid admin request.')
}

interface Admin {
  account: string
  email: string
  /** When this session last proved the password or Google sign-in. */
  authenticatedAt: Date
  /** A payment owner: PAYMENT_OWNER_ACCOUNTS lists this account. */
  owner: boolean
}

/** Financial changes need a sign-in this recent. */
export const reauthenticateMinutes = 15
/** Coins an admin may add or remove in one support adjustment. */
export const coinAdjustmentLimit = 10_000
/** Crystals an owner may credit in one adjustment, always against a support case of the account. */
export const crystalCreditLimit = 5_000
/** Admin routes that read or change payment records. Only payment owners reach them. */
const financial = (path: string) =>
  path === '/admin/payments' ||
  path.startsWith('/admin/payments/') ||
  path === '/admin/orders' ||
  path === '/admin/order' ||
  path.startsWith('/admin/finance/')
const text = (value: unknown, max: number, what: string) => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max)
    throw bad(`Give ${what} of 1 to ${max} characters.`)
  return value.trim()
}
function dateParam(value: string | null, fallback: Date) {
  if (!value) return fallback
  if (!/^\d{4}-\d\d-\d\d$/.test(value)) throw bad('Use dates such as 2026-12-01.')
  const d = new Date(value + 'T00:00:00Z')
  if (Number.isNaN(d.getTime())) throw bad('Use dates such as 2026-12-01.')
  return d
}

/**
 * The admin portal API. An admin is a signed-in, verified account whose identity email is in
 * ADMIN_EMAILS or in admin_users. Anyone else gets the same 404 as a missing route. Every change
 * is recorded in the append-only audit log with the admin who made it.
 */
export class AdminHttp {
  readonly started = new Date()
  /** Set by the server: refreshes the arena marks of a clan's members after a moderation change. */
  clanChanged?: (clan: string) => void
  constructor(
    readonly repo: PostgresProgress,
    /** From ADMIN_EMAILS. Always admins; the portal cannot remove them. */
    readonly configured: ReadonlySet<string>,
    readonly payments: PaymentStore | null,
    readonly occupancy: () => { rooms: number; connectedHumans: number; livingBots: number },
    private readonly log?: (event: string, fields: Record<string, string | number>) => void,
    /**
     * Payment owners by stable account ID (PAYMENT_OWNER_ACCOUNTS), and the Stage 11.6 payment
     * operations. An owner must also be an admin. Nobody else sees payment records.
     */
    readonly finance: {
      owners: ReadonlySet<string>
      operations: PaymentOperations | null
    } = { owners: new Set(), operations: null },
  ) {}
  private get sql() {
    return this.repo.sql
  }

  /** Applies saved operator settings after a restart. A saved checkout pause outlives the process. */
  async restoreSettings() {
    await this.repo.ready()
    const [row] = await this.sql`select value from admin_settings where key='checkout-enabled'`
    if (row && this.payments) this.payments.setCheckoutEnabled(row.value === true)
  }

  /** The verified admin behind this request, or null. Never trusts a client claim. */
  async admin(req: IncomingMessage): Promise<Admin | null> {
    const secret = credential(req)
    if (!secret || !/^[0-9a-f]{64}$/.test(secret)) return null
    const account = await this.repo.authenticate(secret).catch(() => null)
    if (!account) return null
    const [row] = await this.sql`select i.email,s.authenticated_at from identities i
      join guest_sessions s on s.account=i.account join profiles p on p.id=i.account
      where i.account=${account} and s.digest=${digest(secret)}
        and s.authenticated_at is not null and p.closed_at is null`
    if (!row) return null
    const email = String(row.email).toLowerCase()
    const who = {
      account,
      email,
      authenticatedAt: new Date(row.authenticated_at as Date),
      owner: this.finance.owners.has(account),
    }
    if (this.configured.has(email)) return who
    const [listed] = await this.sql`select 1 from admin_users where email=${email}`
    return listed ? who : null
  }

  /** True when this account may see owner analytics as an admin. */
  async isAdmin(req: IncomingMessage) {
    return !!(await this.admin(req).catch(() => null))
  }
  /** True when at least one admin exists, in configuration or in the database. */
  async enabled() {
    if (this.configured.size) return true
    const [row] = await this.sql`select exists(select 1 from admin_users) as any`.catch(() => [])
    return !!row?.any
  }

  async handle(path: string, req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    try {
      await this.repo.ready()
      if (path === '/admin/me' && req.method === 'GET') {
        const who = await this.admin(req)
        const [count] = await this.sql`select count(*)::int n from admin_users`
        const me: AdminMe = {
          admin: !!who,
          email: who?.email ?? null,
          configured: this.configured.size > 0 || Number(count?.n) > 0,
          paymentOwner: !!who?.owner,
        }
        return res.end(JSON.stringify(me))
      }
      const who = await this.admin(req)
      if (!who) throw hidden()
      await rateLimit(this.sql, 'admin', who.account, 240, 60)
      if (financial(path)) {
        // The same 404 as a missing route: other admins do not learn that payment tools exist.
        if (!who.owner) throw hidden()
        if (req.method === 'POST') {
          await rateLimit(this.sql, 'finance-write', who.account, 30, 600)
          this.reauthenticated(who)
        }
      }
      const url = new URL(req.url ?? '/', 'http://localhost')
      const q = (key: string) => url.searchParams.get(key)
      let data: unknown
      if (req.method === 'GET') data = await this.read(path, q)
      else if (req.method === 'POST') data = await this.write(path, await body(req), who)
      else throw new AccountError(405, 'Method unavailable.')
      res.end(JSON.stringify(data ?? {}))
    } catch (e) {
      const status = e instanceof AccountError ? e.status : 503
      if (!(e instanceof AccountError))
        this.log?.('admin_error', { path, error: e instanceof Error ? e.name : 'unknown' })
      if (!res.headersSent) res.writeHead(status)
      res.end(
        JSON.stringify({ error: e instanceof AccountError ? e.message : 'Admin is unavailable.' }),
      )
    }
  }

  private async read(path: string, q: (key: string) => string | null): Promise<unknown> {
    switch (path) {
      case '/admin/players':
        return this.players(q('q') ?? '')
      case '/admin/player':
        return this.player(account(q('id')))
      case '/admin/reports':
        return this.reports()
      case '/admin/payments':
        return this.paymentStatus()
      case '/admin/orders':
        return this.orders(q('status'), q('q'))
      case '/admin/order':
        return this.order(account(q('id')))
      case '/admin/live':
        return this.live()
      case '/admin/template':
        return this.template(q('kind'), q('id'), q('start'))
      case '/admin/admins':
        return this.admins()
      case '/admin/clan-logos':
        return logoReview(this.sql)
      case '/admin/clan-logo-art':
        return logoArt(this.sql)
      case '/admin/audit':
        return this.audit(q('before'))
      case '/admin/finance/dashboard': {
        const today = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z')
        const to = new Date(dateParam(q('to'), today).getTime() + 86_400_000)
        const from = dateParam(q('from'), new Date(to.getTime() - 30 * 86_400_000))
        const product = q('product')
        return this.ops().dashboard({
          from,
          to,
          product: product && product !== 'all' ? product : null,
        })
      }
      case '/admin/finance/search':
        return this.ops().search(q('q') ?? '', q('status'), q('product'))
      case '/admin/finance/order':
        return this.ops().evidence(await this.order(account(q('id'))))
      case '/admin/finance/cases':
        return this.ops().cases({ status: q('status') === 'all' ? null : (q('status') ?? 'open') })
      case '/admin/finance/restrictions':
        return this.ops().restrictions(q('account') ? account(q('account')) : undefined)
      default:
        throw hidden()
    }
  }

  private ops() {
    const ops = this.finance.operations
    if (!ops) throw new AccountError(409, 'Payments are not enabled on this server.')
    return ops
  }
  /** Financial changes need a recent sign-in, not only a long-lived session. */
  private reauthenticated(who: Admin) {
    if (Date.now() - who.authenticatedAt.getTime() > reauthenticateMinutes * 60_000)
      throw new AccountError(401, 'Sign in again to confirm this action.')
  }

  private async write(path: string, body: Record<string, unknown>, who: Admin): Promise<unknown> {
    const now = new Date()
    switch (path) {
      case '/admin/player/restrict':
      case '/admin/player/unrestrict': {
        const target = account(body.account),
          why = reason(body.reason)
        const restrict = path.endsWith('/restrict')
        return this.audited(
          who,
          restrict ? 'player.restrict' : 'player.unrestrict',
          target,
          { reason: why },
          async (tx) => {
            const [player] =
              await tx`select restricted from social_players where account=${target} for update`
            if (!player) {
              if (!restrict) return { restricted: false }
              await tx`insert into social_players(account) values(${target}) on conflict do nothing`
            }
            if (restrict) {
              // The same reset a moderation report applies: no public name, profile or invitations.
              await tx`update social_players set restricted=true,username=null,label='Field guest',avatar='protoform',
              visibility='private',show_presence=false,accept_requests=false where account=${target}`
              await tx`delete from group_offers where sender=${target} or target=${target}`
            } else {
              await tx`update social_players set restricted=false where account=${target}`
              await tx`update player_reports set status='restore',reviewed_at=now() where target=${target} and status='restrict'`
            }
            return { restricted: restrict }
          },
        )
      }
      case '/admin/clan-logo/ban': {
        const id = account(body.id),
          why = reason(body.reason)
        const clan = await this.audited(who, 'clan-logo.ban', id, { reason: why }, (tx) =>
          banClanLogo(tx, id, why),
        )
        if (clan) this.clanChanged?.(clan)
        return { banned: true }
      }
      case '/admin/clan-logo-art/add': {
        const input = { label: body.label, price: body.price, image: body.image }
        // The audit records the name and price, not the image.
        return this.audited(
          who,
          'clan-logo-art.add',
          null,
          { label: body.label, price: body.price },
          (tx) => addLogoArt(tx, who.account, input),
        )
      }
      case '/admin/clan-logo-art/edit': {
        const id = account(body.id),
          changes = { label: body.label, price: body.price, enabled: body.enabled }
        return this.audited(who, 'clan-logo-art.edit', id, changes, (tx) =>
          editLogoArt(tx, id, changes),
        )
      }
      case '/admin/player/adjust': {
        const target = account(body.account),
          why = reason(body.reason),
          amount = body.amount,
          currency = body.currency
        if (currency !== 'coins' && currency !== 'crystals') throw bad('Choose coins or crystals.')
        if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount === 0)
          throw bad('Enter a whole amount.')
        let supportCase: string | null = null
        if (currency === 'coins') {
          if (Math.abs(amount) > coinAdjustmentLimit)
            throw bad(
              `Adjust at most ${coinAdjustmentLimit.toLocaleString('en-US')} coins at a time.`,
            )
        } else {
          // Crystals are bought with money: only owners change them, never as a free grant.
          if (!who.owner) throw new AccountError(403, 'Only a payment owner can adjust crystals.')
          await rateLimit(this.sql, 'finance-write', who.account, 30, 600)
          this.reauthenticated(who)
          if (amount > 0) {
            if (amount > crystalCreditLimit)
              throw bad(
                `Credit at most ${crystalCreditLimit.toLocaleString('en-US')} crystals at a time.`,
              )
            supportCase = account(body.case)
            const [c] = await this
              .sql`select 1 from payment_support_cases where id=${supportCase} and account=${target}`
            if (!c) throw bad('Crystal credits must name a payment support case of this account.')
          }
        }
        const source = randomUUID()
        await adjustBalance(this.sql, {
          source,
          account: target,
          currency,
          amount,
          reason: why,
          at: now,
        })
        await this.record(who, 'player.adjust', target, {
          currency,
          amount,
          reason: why,
          source,
          ...(supportCase ? { case: supportCase } : {}),
        })
        return { source }
      }
      case '/admin/player/cohort': {
        const target = account(body.account),
          cohort = body.cohort
        if (cohort !== 'player' && cohort !== 'internal') throw bad('Choose player or internal.')
        return this.audited(who, 'player.cohort', target, { cohort }, async (tx) => {
          const rows =
            await tx`update profiles set analytics_cohort=${cohort} where id=${target} returning id`
          if (!rows.length) throw new AccountError(404, 'No such account.')
          return { cohort }
        })
      }
      case '/admin/purchase/refund': {
        const purchase = account(body.purchase),
          why = reason(body.reason)
        const done = await refundPurchase(this.sql, { purchase, reason: why, at: now })
        if (done) await this.record(who, 'purchase.refund', purchase, { reason: why })
        return { refunded: done }
      }
      case '/admin/report': {
        const id = account(body.id),
          action = body.action
        if (action !== 'dismiss' && action !== 'restrict' && action !== 'restore')
          throw bad('Choose dismiss, restrict or restore.')
        return this.audited(who, 'report.' + action, id, {}, async (tx) => {
          const [r] =
            await tx`update player_reports set status=${action},reviewed_at=now() where id=${id} and status=${action === 'restore' ? 'restrict' : 'open'} returning target`
          if (!r) throw new AccountError(409, 'This report was already reviewed.')
          if (action === 'restrict') {
            await tx`update social_players set restricted=true,username=null,label='Field guest',avatar='protoform',
              visibility='private',show_presence=false,accept_requests=false where account=${r.target}`
            await tx`delete from group_offers where sender=${r.target} or target=${r.target}`
          }
          if (action === 'restore')
            await tx`update social_players set restricted=false where account=${r.target}
              and not exists(select 1 from player_reports where target=${r.target} and status='restrict')`
          return { id, status: action }
        })
      }
      case '/admin/payments/checkout': {
        if (typeof body.enabled !== 'boolean') throw bad('Choose open or paused.')
        if (!this.payments) throw new AccountError(409, 'Payments are not enabled on this server.')
        const enabled = body.enabled
        await this.audited(
          who,
          enabled ? 'payments.checkout-open' : 'payments.checkout-pause',
          null,
          {},
          async (tx) => {
            await tx`insert into admin_settings(key,value,updated_by,updated_at) values('checkout-enabled',${tx.json(enabled)},${who.account},${now})
            on conflict(key) do update set value=excluded.value,updated_by=excluded.updated_by,updated_at=excluded.updated_at`
          },
        )
        this.payments.setCheckoutEnabled(enabled)
        return { checkoutEnabled: enabled }
      }
      case '/admin/payments/reconcile': {
        if (!this.payments) throw new AccountError(409, 'Payments are not enabled on this server.')
        const apply = body.apply === true
        const summary = await this.payments.reconcileOrders({
          olderThanMs: 0,
          apply,
          trigger: 'admin',
        })
        await this.record(
          who,
          apply ? 'payments.reconcile' : 'payments.reconcile-dry-run',
          null,
          {},
        )
        return summary
      }
      case '/admin/finance/refund/preview': {
        const order = account(body.order)
        const amount = body.amountMinor
        if (amount !== null && amount !== undefined && typeof amount !== 'number')
          throw bad('Enter the amount in cents.')
        if (typeof body.paymentIntent !== 'string' || typeof body.policy !== 'string')
          throw bad('Choose a payment and a policy reason.')
        const preview = await this.ops().previewRefund(who.account, {
          order,
          paymentIntent: body.paymentIntent,
          amountMinor: typeof amount === 'number' ? amount : null,
          policy: body.policy,
          reason: text(body.reason, 200, 'a reason'),
        })
        await this.record(who, 'finance.refund-preview', order, {
          request: preview.request,
          amountMinor: preview.amountMinor,
          currency: preview.currency,
          full: preview.fullRefund,
          policy: body.policy,
        })
        return preview
      }
      case '/admin/finance/refund/confirm': {
        const request = account(body.request)
        const typed = typeof body.confirmation === 'string' ? body.confirmation : ''
        try {
          const result = await this.ops().confirmRefund(who.account, request, typed)
          await this.record(who, 'finance.refund', request, {
            refund: result.refund,
            status: result.status,
          })
          return result
        } catch (e) {
          await this.record(who, 'finance.refund-refused', request, {
            error: e instanceof AccountError ? e.message : 'unavailable',
          })
          throw e
        }
      }
      case '/admin/finance/refund/retry': {
        const request = account(body.request)
        try {
          const result = await this.ops().retryRefund(who.account, request)
          await this.record(who, 'finance.refund-retry', request, {
            refund: result.refund,
            status: result.status,
          })
          return result
        } catch (e) {
          await this.record(who, 'finance.refund-retry-refused', request, {
            error: e instanceof AccountError ? e.message : 'unavailable',
          })
          throw e
        }
      }
      case '/admin/finance/case/resolve': {
        const id = account(body.case)
        const resolution = typeof body.resolution === 'string' ? body.resolution : ''
        const note = text(body.note, 300, 'a note')
        const days = typeof body.days === 'number' ? body.days : undefined
        const result = await this.ops().resolveCase(who.account, id, { resolution, note, days })
        await this.record(who, 'finance.case-' + resolution, id, {
          recovered: result.recovered,
          remaining: result.remaining,
          ...(days ? { days } : {}),
        })
        return result
      }
      case '/admin/finance/restrict': {
        const target = account(body.account)
        const days = typeof body.days === 'number' ? body.days : 0
        const why = reason(body.reason)
        const result = await this.ops().restrict(who.account, {
          account: target,
          reason: why,
          days,
        })
        await this.record(who, 'finance.restrict', target, { days, reason: why, id: result.id })
        return result
      }
      case '/admin/finance/lift': {
        const id = account(body.restriction)
        const result = await this.ops().lift(who.account, id)
        await this.record(who, 'finance.lift', result.account, { id })
        return result
      }
      case '/admin/finance/fees': {
        const result = await this.ops().verifyFees()
        await this.record(who, 'finance.verify-fees', null, result)
        return result
      }
      case '/admin/finance/retry-fulfillment': {
        const order = account(body.order)
        const result = await this.requireStore().retryFulfillment(order)
        await this.record(who, 'finance.retry-fulfillment', order, { outcome: String(result) })
        return { outcome: result }
      }
      case '/admin/finance/sync': {
        const order = account(body.order)
        const result = await this.requireStore().syncPayment(order)
        await this.record(who, 'finance.sync', order, {
          result: JSON.stringify(result).slice(0, 500),
        })
        return result
      }
      case '/admin/seasons': {
        const definition = body.definition as never
        await scheduleSeason(this.sql, definition, now)
        await this.record(who, 'season.schedule', (definition as { id?: string }).id ?? null, {})
        return { scheduled: true }
      }
      case '/admin/events': {
        const list = Array.isArray(body.definitions) ? body.definitions : [body.definitions]
        // All or nothing, as with the operator command.
        const added = await this.sql.begin(async (tx) => {
          const ids: string[] = []
          for (const e of list)
            if (await scheduleSeasonalEvent(tx, e as never))
              ids.push(String((e as { id: string }).id))
          return ids
        })
        await this.record(who, 'events.schedule', added.join(',') || null, { count: added.length })
        return { scheduled: added }
      }
      case '/admin/collections': {
        const definition = body.definition as never
        await scheduleCollection(this.sql, definition)
        await this.record(
          who,
          'collection.schedule',
          (definition as { id?: string }).id ?? null,
          {},
        )
        return { scheduled: true }
      }
      case '/admin/ranked/void': {
        const match = account(body.match),
          why = reason(body.reason)
        const changed = await this.repo.rankings.invalidate(match, why)
        if (changed) await this.record(who, 'ranked.void', match, { reason: why })
        return { invalidated: changed }
      }
      case '/admin/admins/add': {
        const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
        if (!validEmail(email)) throw bad('Enter a valid email address.')
        return this.audited(who, 'admin.add', email, {}, async (tx) => {
          const rows =
            await tx`insert into admin_users(email,added_by,added_at) values(${email},${who.account},${now}) on conflict do nothing returning email`
          if (!rows.length && !this.configured.has(email))
            throw new AccountError(409, 'Already an admin.')
          return { added: email }
        })
      }
      case '/admin/admins/remove': {
        const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
        if (this.configured.has(email))
          throw new AccountError(
            409,
            'This admin is set in the server configuration and cannot be removed here.',
          )
        return this.audited(who, 'admin.remove', email, {}, async (tx) => {
          const rows = await tx`delete from admin_users where email=${email} returning email`
          if (!rows.length) throw new AccountError(404, 'Not an admin.')
          return { removed: email }
        })
      }
      default:
        throw hidden()
    }
  }

  private requireStore() {
    if (!this.payments) throw new AccountError(409, 'Payments are not enabled on this server.')
    return this.payments
  }

  /** Runs a change and its audit entry in one transaction. */
  private audited<T>(
    who: Admin,
    action: string,
    target: string | null,
    detail: Record<string, unknown>,
    work: (tx: TransactionSql) => Promise<T>,
  ) {
    return this.sql.begin(async (tx) => {
      const result = await work(tx)
      await this.record(who, action, target, detail, tx)
      return result
    }) as Promise<T>
  }
  private async record(
    who: Admin,
    action: string,
    target: string | null,
    detail: Record<string, unknown>,
    db: Sql | TransactionSql = this.sql,
  ) {
    await db`insert into admin_audit(actor,actor_email,action,target,detail,at)
      values(${who.account},${who.email},${action},${target},${db.json(detail as never)},${new Date()})`
    this.log?.('admin_action', { action })
  }

  private playerRow(r: Record<string, unknown>): AdminPlayerRow {
    return {
      account: String(r.id),
      email: (r.email as string | null) ?? null,
      username: (r.username as string | null) ?? null,
      label: (r.label as string | null) ?? null,
      restricted: !!r.restricted,
      closed: r.closed_at !== null && r.closed_at !== undefined,
      coins: Number(r.coins),
      crystals: Number(r.crystals),
      createdAt: iso(r.created_at)!,
    }
  }
  private async players(query: string): Promise<AdminPlayerRow[]> {
    const term = query.trim().slice(0, 100)
    const like = '%' + term.toLowerCase().replace(/[\\%_]/g, (c) => '\\' + c) + '%'
    const rows = await this
      .sql`select p.id,p.coins,p.crystals,p.created_at,p.closed_at,i.email,s.username,s.label,s.restricted
      from profiles p left join identities i on i.account=p.id left join social_players s on s.account=p.id
      where ${term === ''}
        or (${uuid.test(term)} and p.id::text=${term})
        or lower(i.email) like ${like} or lower(s.username) like ${like} or lower(s.label) like ${like}
      order by (i.email is not null) desc, p.created_at desc limit 25`
    return rows.map((r) => this.playerRow(r))
  }
  private async player(id: string): Promise<AdminPlayerDetail> {
    const [r] = await this
      .sql`select p.id,p.coins,p.crystals,p.created_at,p.closed_at,p.analytics_cohort,
      i.email,i.google_sub,s.username,s.label,s.restricted,s.visibility,
      (select count(*)::int from guest_sessions g where g.account=p.id and g.expires_at>now()) sessions
      from profiles p left join identities i on i.account=p.id left join social_players s on s.account=p.id where p.id=${id}`
    if (!r) throw new AccountError(404, 'No such account.')
    const [lives, purchases, adjustments, orders, reports] = await Promise.all([
      this
        .sql`select ended_at,seconds,peak,rank,xp,coins from life_receipts where account=${id} order by ended_at desc limit 15`,
      this
        .sql`select c.id,c.item,c.currency,c.price,c.purchased_at,(r.purchase is not null) refunded
        from cosmetic_purchases c left join purchase_refunds r on r.purchase=c.id where c.account=${id} order by c.purchased_at desc limit 50`,
      this
        .sql`select source,currency,amount,reason,recorded_at from balance_adjustments where account=${id} order by recorded_at desc limit 50`,
      this.orderRows(
        this
          .sql`select * from payment_orders where account=${id} order by created_at desc limit 50`,
      ),
      this
        .sql`select id,reason,day,status from player_reports where target=${id} order by day desc limit 50`,
    ])
    return {
      ...this.playerRow(r),
      google: !!r.google_sub,
      visibility: (r.visibility as string | null) ?? null,
      cohort: (r.analytics_cohort as string | null) ?? null,
      sessions: Number(r.sessions),
      lives: lives.map((l) => ({
        endedAt: iso(l.ended_at)!,
        seconds: Number(l.seconds),
        peak: Number(l.peak),
        rank: l.rank === null ? null : Number(l.rank),
        xp: Number(l.xp),
        coins: Number(l.coins),
      })),
      purchases: purchases.map((p) => ({
        id: String(p.id),
        item: String(p.item),
        currency: String(p.currency),
        price: Number(p.price),
        at: iso(p.purchased_at)!,
        refunded: !!p.refunded,
      })),
      adjustments: adjustments.map((a) => ({
        source: String(a.source),
        currency: String(a.currency),
        amount: Number(a.amount),
        reason: String(a.reason),
        at: iso(a.recorded_at)!,
      })),
      orders,
      reports: reports.map((x) => ({
        id: String(x.id),
        reason: String(x.reason),
        day: iso(x.day)!.slice(0, 10),
        status: String(x.status),
      })),
    }
  }
  private async reports(): Promise<AdminReport[]> {
    const rows = await this.sql`select r.id,r.target,p.username,p.label,r.reason,r.day,
      (select count(*)::int from player_reports o where o.target=r.target and o.status='open') open
      from player_reports r left join social_players p on p.account=r.target
      where r.status='open' order by r.day,r.id limit 100`
    return rows.map((r) => ({
      id: String(r.id),
      target: String(r.target),
      username: (r.username as string | null) ?? null,
      label: (r.label as string | null) ?? null,
      reason: String(r.reason),
      day: iso(r.day)!.slice(0, 10),
      open: Number(r.open),
    }))
  }
  private async orderRows(query: Promise<Record<string, unknown>[]>): Promise<AdminOrderRow[]> {
    return (await query).map(orderRow)
  }
  private async orders(status: string | null, query: string | null) {
    const term = (query ?? '').trim()
    if (term && !uuid.test(term)) throw bad('Search by order or account ID.')
    const filter = status && status !== 'all' ? status : null
    return this.orderRows(this.sql`select * from payment_orders
      where (${filter}::text is null or status=${filter}) and (${term || null}::uuid is null or id=${term || null}::uuid or account=${term || null}::uuid)
      order by created_at desc limit 100`)
  }
  private async order(id: string): Promise<AdminOrderDetail> {
    const [row] = await this.orderRows(this.sql`select * from payment_orders where id=${id}`)
    if (!row) throw new AccountError(404, 'No such order.')
    const [[extra], attempts, events, refunds, disputes] = await Promise.all([
      this.sql`select payment_intent,paid_at,fulfilled_at from payment_orders where id=${id}`,
      this
        .sql`select id,status,provider_session,created_at from payment_attempts where order_id=${id} order by created_at`,
      this
        .sql`select event,type,state,outcome,attempts,last_error,received_at from payment_events where order_id=${id} order by received_at`,
      this
        .sql`select refund,amount_minor,status,created_at from payment_refunds where order_id=${id} order by created_at`,
      this
        .sql`select dispute,amount_minor,status,created_at from payment_disputes where order_id=${id} order by created_at`,
    ])
    return {
      ...row,
      paymentIntent: (extra?.payment_intent as string | null) ?? null,
      paidAt: iso(extra?.paid_at ?? null),
      fulfilledAt: iso(extra?.fulfilled_at ?? null),
      attempts: attempts.map((a) => ({
        id: String(a.id),
        status: String(a.status),
        session: (a.provider_session as string | null) ?? null,
        createdAt: iso(a.created_at)!,
      })),
      events: events.map((e) => ({
        event: String(e.event),
        type: String(e.type),
        state: String(e.state),
        outcome: String(e.outcome),
        attempts: Number(e.attempts),
        lastError: (e.last_error as string | null) ?? null,
        receivedAt: iso(e.received_at)!,
      })),
      refunds: refunds.map((x) => ({
        refund: String(x.refund),
        amountMinor: Number(x.amount_minor),
        status: String(x.status),
        createdAt: iso(x.created_at)!,
      })),
      disputes: disputes.map((x) => ({
        dispute: String(x.dispute),
        amountMinor: Number(x.amount_minor),
        status: String(x.status),
        createdAt: iso(x.created_at)!,
      })),
    }
  }
  private async paymentStatus(): Promise<AdminPaymentsStatus> {
    const [[pending], [review], [last]] = await Promise.all([
      this.sql`select count(*)::int n from payment_events where state='pending'`,
      this.sql`select count(*)::int n from payment_orders where status='review'`,
      this
        .sql`select mode,trigger,finished_at,summary from payment_reconciliations order by started_at desc limit 1`,
    ])
    return {
      enabled: !!this.payments,
      mode: this.payments?.mode ?? null,
      checkoutEnabled: this.payments ? this.payments.checkoutEnabled : null,
      pendingEvents: Number(pending?.n ?? 0),
      review: Number(review?.n ?? 0),
      lastReconciliation: last
        ? {
            mode: String(last.mode),
            trigger: String(last.trigger),
            finishedAt: iso(last.finished_at),
            summary: last.summary,
          }
        : null,
    }
  }
  private async live(): Promise<AdminLive> {
    const now = new Date()
    const ago = (days: number) => new Date(now.getTime() - days * 86_400_000)
    const [seasons, events, collections] = await Promise.all([
      this
        .sql`select id,definition->>'name' as name,starts_at,ends_at from seasons where ends_at>${ago(120)} order by starts_at desc limit 20`,
      this
        .sql`select id,definition->>'name' as name,starts_at,ends_at from seasonal_events where ends_at>${ago(60)} order by starts_at desc limit 40`,
      this
        .sql`select id,name,starts_at,ends_at from storefront_collections where ends_at is null or ends_at>${ago(60)} order by starts_at desc limit 40`,
    ])
    const span = (rows: Record<string, unknown>[]) =>
      rows.map((r) => ({
        id: String(r.id),
        name: String(r.name ?? r.id),
        startsAt: iso(r.starts_at)!,
        endsAt: iso(r.ends_at ?? null),
        status: window(r.starts_at as Date, (r.ends_at as Date | null) ?? null, now),
      }))
    return {
      server: {
        uptimeSeconds: Math.floor(process.uptime()),
        rssBytes: process.memoryUsage().rss,
        startedAt: this.started.toISOString(),
      },
      occupancy: this.occupancy(),
      seasons: span(seasons),
      events: span(events),
      collections: span(collections),
    }
  }
  /** Editable drafts, as the operator command writes them. Nothing is scheduled. */
  private template(kind: string | null, id: string | null, start: string | null) {
    if (!start || !/^\d{4}-\d\d-\d\dT00:00:00Z$/.test(start))
      throw bad('Choose a UTC midnight start, such as 2027-03-01T00:00:00Z.')
    if (kind === 'season') {
      if (!id || !/^[a-z0-9][a-z0-9-]{1,39}$/.test(id)) throw bad('Choose a lowercase season ID.')
      return initialSeason(new Date(), id, start, '')
    }
    if (kind === 'events') return seasonalEventTemplates(new Date(start))
    throw bad('Choose a season or events template.')
  }
  private async admins(): Promise<AdminUser[]> {
    const rows = await this.sql`select email,added_at from admin_users order by added_at`
    return [
      ...[...this.configured].map((email) => ({ email, locked: true, addedAt: null })),
      ...rows
        .filter((r) => !this.configured.has(String(r.email)))
        .map((r) => ({ email: String(r.email), locked: false, addedAt: iso(r.added_at) })),
    ]
  }
  private async audit(before: string | null): Promise<AdminAuditRow[]> {
    const cursor = before && /^\d{1,18}$/.test(before) ? before : null
    const rows = await this.sql`select id,actor_email,action,target,detail,at from admin_audit
      where ${cursor}::bigint is null or id<${cursor}::bigint order by id desc limit 100`
    return rows.map((r) => ({
      id: String(r.id),
      actorEmail: String(r.actor_email),
      action: String(r.action),
      target: (r.target as string | null) ?? null,
      detail: r.detail,
      at: iso(r.at)!,
    }))
  }
}
