import type { IncomingMessage, ServerResponse } from 'node:http'
import type { RankedQueue } from './queue.js'
import { credential, payload } from '../progression/service.js'
import type { PostgresProgress } from '../progression/postgres.js'
import { digest } from '../progression/tokens.js'
import { AccountError } from '../progression/contracts.js'
import { rateLimit } from '../social/auth.js'
import { ensurePlayer } from '../social/profiles.js'
const bad = () => new AccountError(400, 'Invalid ranked request.')
export async function rankedHttp(
  queue: RankedQueue,
  repo: PostgresProgress,
  req: IncomingMessage,
  res: ServerResponse,
) {
  const url = new URL(req.url ?? '/', 'http://localhost'),
    path = url.pathname.slice('/ranked/'.length)
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  try {
    const body = req.method === 'POST' ? await payload(req) : undefined
    // Timestamp the complete challenge echo before authentication or pool contention.
    const received = performance.now()
    const secret = credential(req),
      account = await repo.authenticate(secret),
      binding = digest(secret!)
    const mode = url.searchParams.get('mode') ?? 'ranked-duel'
    if (mode !== 'ranked-duel' && mode !== 'ranked-survival' && mode !== 'duo-battle') throw bad()
    let data: unknown
    if (req.method === 'GET' && path === 'profile') {
      await rateLimit(repo.sql, 'ranked-profile', account, 60, 60)
      await ensurePlayer(repo.sql, account)
      const profile = await repo.rankings.profile(account, binding, mode, queue.region)
      if (!queue.modes.includes(mode)) {
        profile.eligible = false
        profile.eligibility = 'Matchmaking for this mode is unavailable.'
      }
      data = profile
    } else if (req.method === 'GET' && path === 'leaderboard') {
      const page = Number(url.searchParams.get('page') ?? 1),
        scope = url.searchParams.get('scope') ?? 'public'
      if (
        !Number.isInteger(page) ||
        page < 1 ||
        page > 10000 ||
        (scope !== 'public' && scope !== 'friends')
      )
        throw bad()
      await rateLimit(repo.sql, 'ranked-board', account, 90, 60)
      data = await repo.rankings.board(account, mode, page, scope)
    } else if (req.method === 'GET' && path === 'status') {
      await rateLimit(repo.sql, 'ranked-status', account, 100, 60)
      data = await queue.status(account, binding)
    } else if (body) {
      const fields = (...keys: string[]) => {
        if (Object.keys(body).length !== keys.length || !keys.every((k) => Object.hasOwn(body, k)))
          throw bad()
      }
      await rateLimit(repo.sql, 'ranked-action', account, 40, 60)
      if (path === 'probe') {
        fields()
        data = await queue.beginProbe(account, binding, mode)
      } else if (path === 'join') {
        fields('mode', 'region', 'challenge')
        data = await queue.join(account, binding, body.mode, body.region, body.challenge, received)
      } else if (path === 'ready') {
        fields('matchId')
        data = await queue.accept(account, binding, body.matchId)
      } else if (path === 'cancel') {
        fields('matchId')
        await queue.cancel(account, binding, body.matchId)
        data = await queue.status(account, binding)
      } else throw new AccountError(404, 'Unknown ranked action.')
    } else throw new AccountError(404, 'Unknown ranked route.')
    res.end(JSON.stringify(data))
  } catch (e) {
    res.statusCode = e instanceof AccountError ? e.status : 503
    res.end(
      JSON.stringify({
        error: e instanceof AccountError ? e.message : 'Ranked service unavailable. Please retry.',
      }),
    )
  }
}
