import type { IncomingMessage, ServerResponse } from 'node:http'
import { cosmeticsById, progressionRules, type Appearance } from '@mutant-io/game-config'
import { AccountError, type ProgressRepository } from './contracts.js'
import { digest } from './tokens.js'
import { ReceiptOutbox } from './outbox.js'
import type { ClanMark } from '@mutant-io/shared'

const cookieName = 'mutant_guest'
export function sessionCookie(value: string, age: number, secure: boolean) {
  return (
    cookieName +
    '=' +
    value +
    '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' +
    age +
    (secure ? '; Secure' : '')
  )
}
export function credential(req: IncomingMessage) {
  return req.headers.cookie
    ?.split(';')
    .map((s) => s.trim())
    .find((s) => s.startsWith(cookieName + '='))
    ?.slice(cookieName.length + 1)
}
export async function payload(req: IncomingMessage, limit = 1024) {
  if (
    req.headers['content-type']?.split(';')[0] !== 'application/json' ||
    req.headers['x-mutant-request'] !== '1' ||
    req.headers['sec-fetch-site'] === 'cross-site'
  )
    throw new AccountError(403, 'Use the game to perform this action.')
  let size = 0
  const parts: Buffer[] = []
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk as Uint8Array)
    size += bytes.length
    if (size > limit) throw new AccountError(413, 'Request too large.')
    parts.push(bytes)
  }
  try {
    const raw: unknown = JSON.parse(Buffer.concat(parts).toString('utf8'))
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>
  } catch {
    /* Respond with the same validated error for all malformed payloads. */
  }
  throw new AccountError(400, 'Invalid account request.')
}
function fields(data: Record<string, unknown>, ...allowed: string[]) {
  if (
    Object.keys(data).some((k) => !allowed.includes(k)) ||
    allowed.some((k) => typeof data[k] !== 'string')
  )
    throw new AccountError(400, 'Invalid account options.')
}
type ProgressChange =
  | { kind: 'appearance'; account: string; appearance: Appearance }
  | { kind: 'revoke'; account: string; binding: string | null }
  | { kind: 'clan'; account: string; clan: ClanMark | undefined }
  | {
      kind: 'rotate'
      account: string
      previous: string
      next: string
      all: boolean
      expiresAt: number
    }
type ProgressListener = (change: ProgressChange) => void
export class ProgressionService {
  readonly outbox: ReceiptOutbox
  private listeners = new Set<ProgressListener>()
  /** Premium Battle Pass and simulated shop purchases for local and browser tests. Never available in production. */
  readonly developmentGrants: boolean
  constructor(
    readonly repo: ProgressRepository,
    directory: string,
    readonly secureCookie: boolean,
    options: { developmentGrants?: boolean } = {},
  ) {
    if (options.developmentGrants && process.env.NODE_ENV === 'production')
      throw Error('Battle Pass development grants are unavailable in production.')
    this.developmentGrants = options.developmentGrants === true
    this.outbox = new ReceiptOutbox(repo, directory)
  }
  subscribe(listener: ProgressListener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  /** An account's clan mark changed: it joined, left, or its clan was renamed or relogoed. */
  clanChanged(account: string, clan: ClanMark | undefined) {
    this.listeners.forEach((notify) => notify({ kind: 'clan', account, clan }))
  }
  revoke(account: string, secret?: string) {
    const binding = secret ? digest(secret) : null
    this.listeners.forEach((notify) => notify({ kind: 'revoke', account, binding }))
  }
  rotate(account: string, previous: string, next: string, all: boolean) {
    const change = {
      kind: 'rotate' as const,
      account,
      previous: digest(previous),
      next: digest(next),
      all,
      expiresAt: Date.now() + progressionRules.sessionDays * 86400000,
    }
    this.listeners.forEach((notify) => notify(change))
  }
  private async view(account: string) {
    const profile = await this.repo.profile(account)
    return {
      ...profile,
      developmentGrants: this.developmentGrants,
      pendingLives: this.outbox.count(account),
    }
  }
  private async pass(account: string, season: string | null) {
    const view = await this.repo.battlePass(account, season)
    return { ...view, developmentGrants: this.developmentGrants }
  }
  async handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Cache-Control', 'no-store')
    const setCookie = (value: string, age: number) =>
      res.setHeader('Set-Cookie', sessionCookie(value, age, this.secureCookie))
    try {
      const action = req.url?.split('?')[0]?.slice('/account/'.length)
      const secret = credential(req)
      if (req.method === 'GET' && action === 'seasons') {
        const cursor = new URL(req.url!, 'http://localhost').searchParams.get('before')
        res.end(
          JSON.stringify(
            await this.repo.seasonHistory(await this.repo.authenticate(secret), cursor),
          ),
        )
        return
      }
      if (req.method === 'GET' && action === 'battle-pass') {
        const season = new URL(req.url!, 'http://localhost').searchParams.get('season')
        res.end(JSON.stringify(await this.pass(await this.repo.authenticate(secret), season)))
        return
      }
      if (req.method === 'GET' && action === 'shop') {
        res.end(
          JSON.stringify(
            await this.repo.shop(await this.repo.authenticate(secret), this.developmentGrants),
          ),
        )
        return
      }
      if (req.method === 'GET' && action === 'events') {
        res.end(
          JSON.stringify(await this.repo.seasonalEvents(await this.repo.authenticate(secret))),
        )
        return
      }
      if (req.method === 'GET' && action === 'missions') {
        res.end(JSON.stringify(await this.repo.missions(await this.repo.authenticate(secret))))
        return
      }
      if (req.method === 'GET' && action === 'profile') {
        res.end(JSON.stringify(await this.view(await this.repo.authenticate(secret))))
        return
      }
      if (req.method !== 'POST') throw new AccountError(405, 'Method unavailable.')
      const data = await payload(req)
      if (action === 'session') {
        fields(data)
        setCookie(await this.repo.session(secret), progressionRules.sessionDays * 86400)
        res.end('{}')
        return
      }
      if (action === 'logout') {
        fields(data)
        const revoked = secret ? await this.repo.logout(secret) : undefined
        if (revoked) this.revoke(revoked, secret)
        setCookie('', 0)
        res.end('{}')
        return
      }
      const account = await this.repo.authenticate(secret)
      if (action === 'ticket') {
        fields(data)
        res.end(JSON.stringify({ ticket: await this.repo.ticket(account, secret!) }))
        return
      }
      if (action === 'arm-boost') {
        const { product, ...rest } = data
        fields(rest, 'slot')
        if (product !== null && typeof product !== 'string')
          throw new AccountError(400, 'Invalid account options.')
        if (!this.repo.armLifeBoost) throw new AccountError(404, 'Boosts are unavailable.')
        res.end(JSON.stringify(await this.repo.armLifeBoost(account, data.slot, data.product)))
        return
      }
      if (action === 'buy' || action === 'equip' || action === 'unequip') {
        // A purchase may carry the price the player confirmed. Balances are never accepted.
        const confirmed = action === 'buy' && ('price' in data || 'currency' in data)
        if (confirmed) {
          const { price, currency, ...rest } = data
          fields(rest, 'item')
          if (
            !Number.isSafeInteger(price) ||
            (price as number) < 0 ||
            (currency !== 'coins' && currency !== 'crystals')
          )
            throw new AccountError(400, 'Invalid account options.')
        } else fields(data, 'item')
        const item = String(data.item)
        if (!cosmeticsById.has(item)) throw new AccountError(400, 'Unknown cosmetic.')
        if (action === 'buy')
          await this.repo.buy(
            account,
            item,
            confirmed
              ? { price: data.price as number, currency: data.currency as string }
              : undefined,
          )
        else {
          const appearance = await this.repo.equip(account, item, action === 'unequip')
          this.listeners.forEach((notify) => notify({ kind: 'appearance', account, appearance }))
        }
      } else if (action === 'claim') {
        fields(data, 'day', 'mission')
        await this.repo.claim(account, String(data.day), String(data.mission))
      } else if (
        action === 'mission-claim' ||
        action === 'mission-claim-all' ||
        action === 'login-claim'
      ) {
        if (action === 'mission-claim') fields(data, 'key')
        else fields(data)
        if (
          action === 'mission-claim' &&
          (typeof data.key !== 'string' ||
            !/^(daily|weekly|seasonal|event)\/[A-Za-z0-9._-]{1,40}\/[a-z0-9-]{1,40}$/.test(
              data.key,
            ))
        )
          throw new AccountError(400, 'Unknown mission.')
        // Claims never accept a date or progress: the server clock and receipts decide both.
        const claimed =
          action === 'login-claim'
            ? (await this.repo.claimLogin(account), 1)
            : await this.repo.claimMission(
                account,
                action === 'mission-claim' ? (data.key as string) : null,
              )
        res.end(JSON.stringify({ board: await this.repo.missions(account), claimed }))
        return
      } else if (action === 'event-claim') {
        if ('reward' in data) fields(data, 'event', 'reward')
        else fields(data, 'event')
        const id = /^[a-z0-9][a-z0-9-]{1,39}$/
        if (!id.test(data.event as string) || ('reward' in data && !id.test(data.reward as string)))
          throw new AccountError(400, 'Unknown event reward.')
        // Progress comes only from server receipts and ranked history inside the event window.
        const claimed = await this.repo.claimSeasonalEvent(
          account,
          data.event as string,
          'reward' in data ? (data.reward as string) : null,
        )
        res.end(JSON.stringify({ board: await this.repo.seasonalEvents(account), claimed }))
        return
      } else if (action === 'claim-season') {
        fields(data, 'season', 'reward')
        await this.repo.claimSeason(account, String(data.season), String(data.reward))
      } else if (action === 'pass-claim' || action === 'pass-claim-all') {
        const all = action === 'pass-claim-all'
        if (all) fields(data, 'season')
        else fields(data, 'season', 'tier', 'track')
        const season = String(data.season)
        const tier = all ? null : Number(data.tier)
        const track = all ? null : data.track
        if (
          !/^[a-z0-9][a-z0-9-]{0,39}$/.test(season) ||
          (!all &&
            (!/^[1-9]\d{0,2}$/.test(String(data.tier)) ||
              (track !== 'free' && track !== 'premium')))
        )
          throw new AccountError(400, 'Unknown Battle Pass reward.')
        const summary = await this.repo.claimPass(
          account,
          season,
          tier,
          track as 'free' | 'premium' | null,
        )
        res.end(JSON.stringify({ pass: await this.pass(account, season), summary }))
        return
      } else if (action === 'dev/simulate-purchase' && this.developmentGrants) {
        // Labelled development simulation. No payment provider is involved.
        fields(data, 'product')
        const product = String(data.product)
        if (!/^[a-z0-9][a-z0-9.-]{0,79}$/.test(product))
          throw new AccountError(404, 'Unknown product.')
        await this.repo.simulatePurchase(account, product)
        res.end(JSON.stringify(await this.repo.shop(account, true)))
        return
      } else if (action === 'dev/premium-pass' && this.developmentGrants) {
        fields(data, 'season')
        const season = String(data.season)
        if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(season))
          throw new AccountError(400, 'Unknown season.')
        await this.repo.grantDevelopmentPass(account, season)
        res.end(JSON.stringify(await this.pass(account, season)))
        return
      } else throw new AccountError(404, 'Unknown account action.')
      res.end(JSON.stringify(await this.view(account)))
    } catch (e) {
      res.statusCode = e instanceof AccountError ? e.status : 503
      res.end(
        JSON.stringify({
          error:
            e instanceof AccountError
              ? e.message
              : 'Progress storage is unavailable. Retry to check your balance.',
        }),
      )
    }
  }
}
