import type { IncomingMessage, ServerResponse } from 'node:http'
import { validBrowserBatch } from '@mutant-io/shared'
import { AccountError } from '../progression/contracts.js'
import { credential } from '../progression/service.js'
import { digest } from '../progression/tokens.js'
import type { PostgresProgress } from '../progression/postgres.js'
import { forgetAnalytics } from './collector.js'
import { analyticsReport, reportCsv, reportRange } from './reports.js'

/**
 * Owners are verified accounts whose identity email is listed in ANALYTICS_OWNER_EMAILS.
 * Server-only. Empty or unset disables the dashboard.
 */
export function readAnalyticsOwners(env: NodeJS.ProcessEnv) {
  const list = (env.ANALYTICS_OWNER_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
  for (const e of list)
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))
      throw Error('ANALYTICS_OWNER_EMAILS must list email addresses separated by commas.')
  return new Set(list)
}

async function body(req: IncomingMessage, limit: number) {
  let size = 0
  const parts: Buffer[] = []
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > limit) throw new AccountError(413, 'Request too large.')
    parts.push(chunk as Buffer)
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown
  } catch {
    throw new AccountError(400, 'Invalid analytics request.')
  }
}

export class AnalyticsHttp {
  /** Browser reports per account per minute. Views are rare, so this only stops floods. */
  private perAccount = new Map<string, { n: number; until: number }>()
  constructor(
    readonly repo: PostgresProgress,
    readonly owners: ReadonlySet<string>,
    readonly environment: 'production' | 'development' = process.env.NODE_ENV === 'production'
      ? 'production'
      : 'development',
    /** Portal admins see the dashboard too. Checked server-side for every request. */
    readonly admins?: {
      isAdmin(req: IncomingMessage): Promise<boolean>
      enabled(): Promise<boolean>
    },
  ) {}
  /** The account behind the cookie, if it is a signed-in owner. Never trusts a client claim. */
  async owner(req: IncomingMessage) {
    if (this.admins && (await this.admins.isAdmin(req)))
      return this.repo.authenticate(credential(req)).catch(() => null)
    if (!this.owners.size) return null
    const secret = credential(req)
    if (!secret || !/^[0-9a-f]{64}$/.test(secret)) return null
    const account = await this.repo.authenticate(secret).catch(() => null)
    if (!account) return null
    const [row] = await this.repo.sql`select i.email from identities i
      join guest_sessions s on s.account=i.account
      join profiles p on p.id=i.account
      where i.account=${account} and s.digest=${digest(secret)}
        and s.authenticated_at is not null and p.closed_at is null`
    return row && this.owners.has(String(row.email).toLowerCase()) ? account : null
  }
  async handle(path: string, req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Cache-Control', 'no-store')
    try {
      if (path === '/analytics/events') return await this.events(req, res)
      if (path === '/analytics/preferences') return await this.preferences(req, res)
      if (path === '/analytics/owner') {
        if (req.method !== 'GET') throw new AccountError(405, 'Method unavailable.')
        res.setHeader('Content-Type', 'application/json')
        return res.end(
          JSON.stringify({
            owner: !!(await this.owner(req)),
            configured: this.owners.size > 0 || !!(await this.admins?.enabled()),
          }),
        )
      }
      if (path === '/analytics/report' || path === '/analytics/export') {
        if (req.method !== 'GET') throw new AccountError(405, 'Method unavailable.')
        // Same answer for a guest, a player and a missing session: nothing about the dashboard leaks.
        if (!(await this.owner(req))) throw new AccountError(404, 'Not found.')
        const query = new URL(req.url ?? '/', 'http://localhost').searchParams
        const now = this.repo.clock()
        const range = reportRange(query, now)
        const collector = this.repo.analytics
        const report = await analyticsReport(
          this.repo.sql,
          range,
          now,
          { ...collector.stats, pending: collector.pending },
          this.environment,
        )
        if (path === '/analytics/report') {
          res.setHeader('Content-Type', 'application/json')
          return res.end(JSON.stringify(report))
        }
        const section = query.get('section') ?? ''
        const csv = reportCsv(report, section)
        res.setHeader('Content-Type', 'text/csv; charset=utf-8')
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="mutant-${section}-${section === 'commerce' ? range.payments + '-' : ''}${range.cohort}-${range.from}-${range.to}.csv"`,
        )
        return res.end(csv)
      }
      throw new AccountError(404, 'Not found.')
    } catch (e) {
      const status = e instanceof AccountError ? e.status : 503
      if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          error: e instanceof AccountError ? e.message : 'Analytics are unavailable.',
        }),
      )
    }
  }
  /** Screens the player opened. Dropped silently without a session or with a privacy signal. */
  private async events(req: IncomingMessage, res: ServerResponse) {
    if (req.method !== 'POST') throw new AccountError(405, 'Method unavailable.')
    if (
      req.headers['x-mutant-request'] !== '1' ||
      !req.headers['content-type']?.startsWith('application/json')
    )
      throw new AccountError(403, 'Forbidden.')
    const value = await body(req, 4096)
    if (!validBrowserBatch(value)) throw new AccountError(400, 'Invalid analytics events.')
    if (req.headers.dnt === '1' || req.headers['sec-gpc'] === '1') return res.writeHead(204).end()
    const account = await this.repo.authenticate(credential(req)).catch(() => null)
    if (!account) return res.writeHead(204).end()
    const now = Date.now()
    let limit = this.perAccount.get(account)
    if (!limit || limit.until <= now) {
      if (this.perAccount.size > 10_000)
        for (const [k, v] of this.perAccount) if (v.until <= now) this.perAccount.delete(k)
      limit = { n: 0, until: now + 60_000 }
      this.perAccount.set(account, limit)
    }
    if ((limit.n += value.events.length) > 120)
      throw new AccountError(429, 'Too many analytics events.')
    // The client ID only deduplicates retries. It is scoped to the account and never stored alone.
    for (const e of value.events)
      this.repo.analytics.record({
        name: e.name,
        account,
        key: e.name + '/' + account + '/' + e.id,
        ...(e.detail ? { detail: e.detail } : {}),
      })
    return res.writeHead(204).end()
  }
  /** GET reads the player's setting. POST changes it. Opting out deletes recorded events. */
  private async preferences(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Content-Type', 'application/json')
    const account = await this.repo.authenticate(credential(req))
    if (req.method === 'POST') {
      if (req.headers['x-mutant-request'] !== '1') throw new AccountError(403, 'Forbidden.')
      const value = (await body(req, 256)) as Record<string, unknown> | null
      const keys = value && typeof value === 'object' ? Object.keys(value) : ['?']
      if (
        !value ||
        !keys.length ||
        keys.some((k) => k !== 'enabled' && k !== 'internal') ||
        ('enabled' in value && typeof value.enabled !== 'boolean') ||
        ('internal' in value && value.internal !== true)
      )
        throw new AccountError(400, 'Invalid analytics preference.')
      await this.repo.sql.begin(async (tx) => {
        await tx`select 1 from profiles where id=${account} for update`
        if (value.enabled === false) {
          await tx`update profiles set analytics_opt_out=true where id=${account}`
          await forgetAnalytics(tx, account)
        } else if (value.enabled === true)
          await tx`update profiles set analytics_opt_out=false where id=${account}`
        // A browser can mark its own account as internal test traffic, never the reverse.
        if (value.internal === true)
          await tx`update profiles set analytics_cohort='internal' where id=${account}`
      })
      if (value.enabled === false) this.repo.analytics.forgetActive(account)
    } else if (req.method !== 'GET') throw new AccountError(405, 'Method unavailable.')
    const [p] = await this.repo
      .sql`select analytics_opt_out,analytics_cohort from profiles where id=${account}`
    res.end(
      JSON.stringify({
        enabled: !p?.analytics_opt_out,
        internal: p?.analytics_cohort === 'internal',
      }),
    )
  }
}
