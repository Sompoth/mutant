import { digest } from '../src/progression/tokens.js'
import { ensurePlayer } from '../src/social/profiles.js'
import type { RankedQueue } from '../src/ranked/queue.js'
import type { testDatabase } from './database.js'
export async function rankedPlayer(db: Awaited<ReturnType<typeof testDatabase>>) {
  const secret = await db.repo.session(),
    account = await db.repo.authenticate(secret),
    binding = digest(secret)
  await db.sql`update guest_sessions set authenticated_at=now() where account=${account}`
  await ensurePlayer(db.sql, account)
  return { account, secret, binding }
}
export type RankedPlayer = Awaited<ReturnType<typeof rankedPlayer>>
export function queuePlayer(queue: RankedQueue, p: RankedPlayer) {
  const { challenge, region } = queue.probe(p.account, p.binding)
  return queue.join(p.account, p.binding, 'ranked-duel', region, challenge, performance.now())
}
export async function propose(queue: RankedQueue, a: RankedPlayer, b: RankedPlayer) {
  await Promise.all([queuePlayer(queue, a), queuePlayer(queue, b)])
  await queue.dispatch()
  const q = await queue.status(a.account, a.binding)
  if (!q.matchId) throw Error('Expected a ready check.')
  return q.matchId
}
