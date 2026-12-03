import type { IncomingMessage, ServerResponse } from 'node:http'
import { cosmeticsById, progressionRules, type Appearance } from '@mutant-io/game-config'
import { AccountError, type ProgressRepository } from './contracts.js'
import { digest } from './tokens.js'
import { ReceiptOutbox } from './outbox.js'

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
export async function payload(req: IncomingMessage) {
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
    if (size > 1024) throw new AccountError(413, 'Request too large.')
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
  constructor(
    readonly repo: ProgressRepository,
    directory: string,
    readonly secureCookie: boolean,
  ) {
    this.outbox = new ReceiptOutbox(repo, directory)
  }
  subscribe(listener: ProgressListener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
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
    return { ...profile, pendingLives: this.outbox.count(account) }
  }
  async handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Cache-Control', 'no-store')
    const setCookie = (value: string, age: number) =>
      res.setHeader('Set-Cookie', sessionCookie(value, age, this.secureCookie))
    try {
      const action = req.url?.split('?')[0]?.slice('/account/'.length)
      const secret = credential(req)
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
      if (action === 'buy' || action === 'equip' || action === 'unequip') {
        fields(data, 'item')
        const item = String(data.item)
        if (!cosmeticsById.has(item)) throw new AccountError(400, 'Unknown cosmetic.')
        if (action === 'buy') await this.repo.buy(account, item)
        else {
          const appearance = await this.repo.equip(account, item, action === 'unequip')
          this.listeners.forEach((notify) => notify({ kind: 'appearance', account, appearance }))
        }
      } else if (action === 'claim') {
        fields(data, 'day', 'mission')
        await this.repo.claim(account, String(data.day), String(data.mission))
      } else if (action === 'development-crystals') {
        fields(data)
        await this.repo.grantCrystals(account)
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
