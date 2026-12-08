import { digest, token } from '../progression/tokens.js'
import { isIP } from 'node:net'
import type { IncomingMessage } from 'node:http'
import { hash, verify } from '@node-rs/argon2'
import { Google, generateCodeVerifier, generateState } from 'arctic'
import nodemailer from 'nodemailer'
import type { Sql, TransactionSql } from 'postgres'
import { progressionRules } from '@mutant-io/game-config'
import { AccountError } from '../progression/contracts.js'
import { aliasGuest, forgetAnalytics, once, recordInTransaction } from '../analytics/collector.js'

const invalid = () =>
  new AccountError(400, 'This account link expired or belongs to another browser.')
const conflict = () =>
  new AccountError(
    409,
    'These accounts cannot be linked. Sign in to the existing identity to use its progress.',
  )
function emailAddress(value: unknown) {
  if (
    typeof value !== 'string' ||
    value.length > 254 ||
    !/^[^\s@<>;,]+@[^\s@<>;,]+\.[^\s@<>;,]+$/u.test(value)
  )
    throw new AccountError(400, 'Enter a valid email address.')
  return value.trim().toLowerCase()
}
function passwordValue(value: unknown) {
  if (typeof value !== 'string' || value.length < 12 || Buffer.byteLength(value) > 128)
    throw new AccountError(400, 'Use a password of at least 12 characters and at most 128 bytes.')
  return value
}
export interface IdentityConfig {
  origin: string
  clans: boolean
  mail?: (address: string, kind: 'verify' | 'reset', link: string) => Promise<void>
  google?: {
    url(state: string, verifier: string): string
    exchange(code: string, verifier: string): Promise<{ sub: string; email: string }>
  }
}
export function identityConfig(env: NodeJS.ProcessEnv): IdentityConfig {
  const origin = env.PUBLIC_ORIGIN || 'http://localhost:5173'
  const config: IdentityConfig = { origin, clans: env.SOCIAL_CLANS === 'true' }
  if (env.SMTP_URL && env.SMTP_FROM && env.PUBLIC_ORIGIN) {
    try {
      const endpoint = new URL(env.SMTP_URL)
      if (!['smtp:', 'smtps:'].includes(endpoint.protocol) || !endpoint.hostname)
        throw Error('Invalid SMTP endpoint')
      const secure = endpoint.protocol === 'smtps:'
      const mail = nodemailer.createTransport({
        host: endpoint.hostname,
        port: Number(endpoint.port) || (secure ? 465 : 587),
        secure,
        requireTLS: true,
        tls: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
        connectionTimeout: 6000,
        greetingTimeout: 6000,
        socketTimeout: 10000,
        ...(endpoint.username
          ? {
              auth: {
                user: decodeURIComponent(endpoint.username),
                pass: decodeURIComponent(endpoint.password),
              },
            }
          : {}),
      })
      const from = env.SMTP_FROM
      config.mail = async (to, kind, link) => {
        await mail.sendMail({
          from,
          to,
          subject:
            kind === 'verify' ? 'Verify your MUTANT.IO account' : 'Reset your MUTANT.IO password',
          text:
            (kind === 'verify'
              ? 'Finish registering in the browser where you started.'
              : 'Choose a new password.') +
            '\n\n' +
            link +
            '\n\nThis link expires in 20 minutes.',
        })
      }
    } catch {
      console.warn('Invalid account email configuration. Email delivery is disabled.')
    }
  }
  if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.PUBLIC_ORIGIN) {
    const google = new Google(
      env.GOOGLE_CLIENT_ID,
      env.GOOGLE_CLIENT_SECRET,
      origin + '/arena-net/social/google/callback',
    )
    config.google = {
      url: (state, v) => google.createAuthorizationURL(state, v, ['openid', 'email']).href,
      async exchange(code, v) {
        const tokens = await google.validateAuthorizationCode(code, v)
        const response = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
          headers: { Authorization: 'Bearer ' + tokens.accessToken() },
          signal: AbortSignal.timeout(6000),
          redirect: 'error',
        })
        if (!response.ok) throw invalid()
        const data = (await response.json()) as {
          sub?: unknown
          email?: unknown
          email_verified?: unknown
        }
        if (
          typeof data.sub !== 'string' ||
          !data.sub ||
          data.sub.length > 255 ||
          data.email_verified !== true
        )
          throw invalid()
        return { sub: data.sub, email: emailAddress(data.email) }
      },
    }
  }
  return config
}
export function source(req: IncomingMessage, trustProxy: boolean) {
  const real = req.headers['x-mutant-client-ip']
  return trustProxy && typeof real === 'string' && isIP(real)
    ? real
    : req.socket.remoteAddress || 'local'
}
export async function rateLimit(
  sql: Sql | TransactionSql,
  scope: string,
  key: string,
  max: number,
  seconds: number,
) {
  const bucket = scope + '/' + digest(key)
  const saved =
    await sql`insert into request_limits(bucket,uses,expires_at) values(${bucket},1,now()+${seconds}*interval '1 second')
    on conflict(bucket) do update set uses=case when request_limits.expires_at<=now() then 1 else request_limits.uses+1 end,
    expires_at=case when request_limits.expires_at<=now() then excluded.expires_at else request_limits.expires_at end
    where request_limits.expires_at<=now() or request_limits.uses<${max} returning bucket`
  if (!saved.length) throw new AccountError(429, 'Too many requests. Please try again later.')
}
async function lockedSession(tx: TransactionSql, account: string, secret: string) {
  const [row] =
    await tx`select p.id,s.authenticated_at from profiles p join guest_sessions s on s.account=p.id
    where p.id=${account} and p.closed_at is null and s.digest=${digest(secret)} and s.expires_at>now() for update of p,s`
  if (!row) throw new AccountError(401, 'Session expired. Sign in again.')
  return row
}
async function issue(tx: TransactionSql, account: string, previous: string, revokeAll: boolean) {
  // A guest signing in to another account: attribute the guest's earlier activity to it.
  await aliasGuest(tx, digest(previous), account)
  await tx`delete from guest_sessions where digest=${digest(previous)} or (account=${account} and ${revokeAll})`
  const raw = token()
  await tx`insert into guest_sessions(digest,account,expires_at,authenticated_at) values
    (${digest(raw)},${account},now()+${progressionRules.sessionDays}*interval '1 day',now())`
  return raw
}
export class Identities {
  private activeHashes = 0
  private dummy: Promise<string> | undefined
  private deliveries = 0
  constructor(
    readonly sql: Sql,
    readonly config: IdentityConfig,
  ) {}
  private async hashing<T>(work: () => Promise<T>) {
    if (this.activeHashes >= 2)
      throw new AccountError(429, 'Sign-in is busy. Please retry shortly.')
    this.activeHashes++
    try {
      return await work()
    } finally {
      this.activeHashes--
    }
  }
  async email(kind: 'verify' | 'reset', account: string, secret: string, input: unknown) {
    const address = emailAddress(input)
    const mail = this.config.mail
    if (!mail) throw new AccountError(503, 'Email accounts are unavailable on this host.')
    await rateLimit(this.sql, 'email-delivery', address, 4, 900)
    if (this.deliveries >= 8)
      throw new AccountError(429, 'Email service is busy. Please retry shortly.')
    this.deliveries++
    let handedOff = false
    try {
      const raw = token()
      const send = await this.sql.begin(async (tx) => {
        await lockedSession(tx, account, secret)
        const [identity] =
          await tx`select account,password_hash is not null as password from identities where email=${address}`
        let owner = account
        if (kind === 'reset') {
          if (!identity?.password) return false
          owner = String(identity.account)
        } else if (identity || (await tx`select 1 from identities where account=${account}`).length)
          return false
        await tx`delete from auth_challenges where expires_at<=now() or (account=${owner} and purpose=${kind} and email=${address})`
        await tx`insert into auth_challenges(digest,account,email,purpose,session_digest,expires_at)
        values(${digest(raw)},${owner},${address},${kind},${kind === 'verify' ? digest(secret) : null},now()+interval '20 minutes')`
        return true
      })
      if (send) {
        handedOff = true
        void Promise.resolve()
          .then(() => mail(address, kind, this.config.origin + '/#' + kind + '=' + raw))
          .catch(() => {
            console.warn('Account email delivery failed. Check SMTP configuration.')
          })
          .finally(() => {
            this.deliveries--
          })
      }
      return { message: 'If eligible, you will receive an email with the next step.' }
    } finally {
      if (!handedOff) this.deliveries--
    }
  }
  async finish(
    kind: 'verify' | 'reset',
    account: string,
    secret: string,
    input: unknown,
    password: unknown,
  ) {
    if (typeof input !== 'string' || !/^[a-f0-9]{64}$/.test(input)) throw invalid()
    const value = passwordValue(password)
    const lookup = digest(input)
    if (
      !(
        await this
          .sql`select 1 from auth_challenges where digest=${lookup} and purpose=${kind} and expires_at>now()`
      ).length
    )
      throw invalid()
    const encoded = await this.hashing(() => hash(value))
    return this.sql.begin(async (tx) => {
      await lockedSession(tx, account, secret)
      const [c] =
        await tx`delete from auth_challenges where digest=${lookup} and purpose=${kind} and expires_at>now()
        and (session_digest is null or session_digest=${digest(secret)}) returning account,email`
      if (!c) throw invalid()
      if (kind === 'verify') {
        if (c.account !== account) throw invalid()
        const added =
          await tx`insert into identities(account,email,password_hash) values(${account},${c.email},${encoded}) on conflict do nothing returning account`
        if (!added.length) throw conflict()
        await recordInTransaction(tx, {
          name: 'account_registered',
          account,
          key: once('account_registered', account),
          detail: 'email',
        })
      } else {
        const changed =
          await tx`update identities set password_hash=${encoded} where account=${c.account} and email=${c.email} and password_hash is not null returning account`
        if (!changed.length) throw invalid()
      }
      await tx`delete from auth_challenges where account=${c.account}`
      return { account: String(c.account), cookie: await issue(tx, c.account, secret, true) }
    })
  }
  async login(account: string, secret: string, email: unknown, password: unknown) {
    const address = emailAddress(email)
    if (typeof password !== 'string' || Buffer.byteLength(password) > 128)
      throw new AccountError(401, 'Email or password is incorrect.')
    await rateLimit(this.sql, 'login-email', address, 12, 900)
    const [identity] = await this
      .sql`select account,password_hash from identities where email=${address}`
    const valid = await this.hashing(async () => {
      this.dummy ??= hash(token())
      return verify(identity?.password_hash || (await this.dummy), password)
    })
    if (!valid || !identity?.password_hash)
      throw new AccountError(401, 'Email or password is incorrect.')
    return this.sql.begin(async (tx) => {
      await lockedSession(tx, account, secret)
      const [still] =
        await tx`select account from identities where account=${identity.account} and password_hash=${identity.password_hash} for update`
      if (!still) throw invalid()
      return {
        cookie: await issue(tx, still.account, secret, false),
        account: String(still.account),
        all: false,
      }
    })
  }
  async startGoogle(account: string, secret: string, intent: unknown) {
    if (!this.config.google)
      throw new AccountError(503, 'Google sign-in is unavailable on this host.')
    if (intent !== 'link' && intent !== 'login') throw invalid()
    const state = generateState(),
      verifier = generateCodeVerifier()
    await this.sql.begin(async (tx) => {
      await lockedSession(tx, account, secret)
      await tx`delete from auth_challenges where expires_at<=now() or (session_digest=${digest(secret)} and purpose like 'google-%')`
      await tx`insert into auth_challenges(digest,account,purpose,session_digest,verifier,expires_at)
        values(${digest(state)},${account},${'google-' + intent},${digest(secret)},${verifier},now()+interval '5 minutes')`
      await recordInTransaction(tx, { name: 'google_sign_in_started', account, detail: intent })
    })
    return { url: this.config.google.url(state, verifier) }
  }
  async finishGoogle(secret: string, state: string, code: string) {
    if (!this.config.google || !state || state.length > 256 || !code || code.length > 2048)
      throw invalid()
    const [c] = await this
      .sql`delete from auth_challenges where digest=${digest(state)} and session_digest=${digest(secret)} and purpose like 'google-%' and expires_at>now() returning *`
    if (!c) throw invalid()
    const user = await this.config.google.exchange(code, c.verifier)
    return this.sql.begin(async (tx) => {
      const session = await lockedSession(tx, c.account, secret)
      const [existing] =
        await tx`select account from identities where google_sub=${user.sub} for update`
      if (c.purpose === 'google-login' && existing) {
        await recordInTransaction(tx, {
          name: 'google_sign_in_completed',
          account: existing.account,
          detail: 'existing',
        })
        return {
          cookie: await issue(tx, existing.account, secret, false),
          account: String(existing.account),
          all: false,
        }
      }
      if (existing && existing.account !== c.account) throw conflict()
      const [current] = await tx`select * from identities where account=${c.account} for update`
      if (current) {
        if (c.purpose !== 'google-link') throw conflict()
        if (
          current.email !== user.email ||
          (current.google_sub && current.google_sub !== user.sub) ||
          !recent(session.authenticated_at)
        )
          throw conflict()
        await tx`update identities set google_sub=${user.sub} where account=${c.account}`
        await recordInTransaction(tx, {
          name: 'google_sign_in_completed',
          account: c.account,
          detail: 'linked',
        })
      } else {
        const rows =
          await tx`insert into identities(account,email,google_sub) values(${c.account},${user.email},${user.sub}) on conflict do nothing returning account`
        if (!rows.length) throw conflict()
        await recordInTransaction(tx, {
          name: 'google_sign_in_completed',
          account: c.account,
          detail: 'new',
        })
        await recordInTransaction(tx, {
          name: 'account_registered',
          account: c.account,
          key: once('account_registered', c.account),
          detail: 'google',
        })
      }
      return {
        cookie: await issue(tx, c.account, secret, true),
        account: String(c.account),
        all: true,
      }
    })
  }
  async close(account: string, secret: string, confirmation: unknown) {
    if (confirmation !== 'DELETE') throw new AccountError(400, 'Type DELETE to confirm.')
    await this.sql.begin(async (tx) => {
      const session = await lockedSession(tx, account, secret)
      if (
        (await tx`select 1 from identities where account=${account}`).length &&
        !recent(session.authenticated_at)
      )
        throw new AccountError(403, 'Sign in again before deleting your account.')
      // A closed account cannot reach the billing portal, so a renewing membership would go on
      // charging for benefits nobody can use. Cancelling first ends it with the paid month.
      const renewing = await tx`select 1 from payment_subscriptions where account=${account}
        and status in ('active','trialing','past_due') and not cancel_at_period_end limit 1`
      if (renewing.length)
        throw new AccountError(
          409,
          'Cancel your VIP membership before deleting your account, so it is not charged again.',
        )
      // Transfer leadership in join order before its membership cascades.
      const groups =
        await tx`select g.id from social_groups g join group_members m on m.group_id=g.id where m.account=${account} and m.role='leader' order by g.id for update of g`
      for (const g of groups) {
        await tx`delete from group_members where group_id=${g.id} and account=${account}`
        const next =
          await tx`update group_members set role='leader' where group_id=${g.id} and account=(select account from group_members where group_id=${g.id} order by joined_at,account limit 1) returning account`
        if (!next.length) await tx`delete from social_groups where id=${g.id}`
      }
      await tx`delete from private_lives where account=${account}`
      await tx`delete from equipment where account=${account}`
      await tx`delete from inventory where account=${account}`
      await tx`delete from social_players where account=${account}`
      await tx`delete from identities where account=${account}`
      await tx`delete from auth_challenges where account=${account}`
      await tx`delete from guest_sessions where account=${account}`
      // Product analytics are personal data of the account: remove them with it.
      await forgetAnalytics(tx, account)
      await tx`update profiles set closed_at=now() where id=${account}`
    })
  }
}
function recent(at: Date | null) {
  return !!at && Date.now() - at.getTime() < 600000
}
