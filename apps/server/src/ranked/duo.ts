import { setImmediate as yieldToHost } from 'node:timers/promises'
import type { TransactionSql } from 'postgres'
import type { RankedSettings } from '@mutant-io/game-config'
import { AccountError } from '../progression/contracts.js'

export async function lockCompetitiveQueue(tx: TransactionSql) {
  await tx`select pg_advisory_xact_lock(hashtextextended('mutant-ranked-queue/'||current_schema(),0))`
}
interface Member {
  account: string
  partner: string | null
}
interface Candidate extends Member {
  rating: number
  latency: number
  wait: number
}
type Formation = [Candidate, Candidate, Candidate, Candidate]
const pairKey = (a: string, b: string) => (a < b ? a + '/' + b : b + '/' + a)

export async function partyPartner(tx: TransactionSql, account: string) {
  const peers = await tx`select p.account from group_members me join group_members p using(group_id)
    where me.account=${account} and me.kind='party' and p.account<>me.account order by p.account`
  if (peers.length > 1) throw new AccountError(403, 'Duo Battle accepts parties of up to two.')
  return (peers[0]?.account as string | undefined) ?? null
}
async function restrictions(tx: TransactionSql, ids: string[], rules: RankedSettings) {
  const friends =
    await tx`select a,b from relations where accepted and a in ${tx(ids)} and b in ${tx(ids)}`
  const blocks =
    await tx`select actor a,target b from blocks where actor in ${tx(ids)} and target in ${tx(ids)}`
  const recent =
    await tx`select a.account a,b.account b from ranked_team_seats a join ranked_team_seats b
    on a.match_id=b.match_id and a.side<>b.side and a.account<b.account join ranked_matches m on m.id=a.match_id
    where a.account in ${tx(ids)} and b.account in ${tx(ids)} and m.played_at>now()-greatest(interval '24 hours',${rules.repeatMinutes}*interval '1 minute')
    group by a.account,b.account having count(*) filter(where m.played_at>now()-interval '24 hours')>=${rules.dailyPairLimit}
    or max(m.played_at)>now()-${rules.repeatMinutes}*interval '1 minute'`
  return {
    blocked: new Set(blocks.map((r) => pairKey(r.a, r.b))),
    opponents: new Set([...friends, ...recent].map((r) => pairKey(r.a, r.b))),
  }
}
type Restrictions = Awaited<ReturnType<typeof restrictions>>
function allowed(a: Member, b: Member, opponent: boolean, limits: Restrictions) {
  if (a.account === b.account) return false
  const key = pairKey(a.account, b.account)
  return !limits.blocked.has(key) && (!opponent || !limits.opponents.has(key))
}
function teammates(a: Member, b: Member, limits: Restrictions) {
  return (
    ((a.partner === null && b.partner === null) ||
      (a.partner === b.account && b.partner === a.account)) &&
    allowed(a, b, false, limits)
  )
}
export async function validateDuo(tx: TransactionSql, id: string, rules: RankedSettings) {
  const seats = await tx<
    (Member & { side: number })[]
  >`select q.account,q.partner,t.side from ranked_queue q join ranked_team_seats t using(match_id,account) where q.match_id=${id} order by t.side,q.account`
  if (seats.length !== 4 || seats[1]?.side !== 1 || seats[2]?.side !== 2) return false
  for (const s of seats) if (s.partner !== (await partyPartner(tx, s.account))) return false
  const limits = await restrictions(
    tx,
    seats.map((s) => s.account),
    rules,
  )
  return (
    teammates(seats[0]!, seats[1]!, limits) &&
    teammates(seats[2]!, seats[3]!, limits) &&
    seats.slice(0, 2).every((a) => seats.slice(2).every((b) => allowed(a, b, true, limits)))
  )
}
export async function findDuo(
  tx: TransactionSql,
  host: string,
  rules: RankedSettings,
  pass: number,
) {
  const pool = await tx<
    Candidate[]
  >`select q.account,q.partner,q.rating,q.latency,extract(epoch from now()-q.joined_at)::float8 wait
    from ranked_queue q join profiles p on p.id=q.account and p.closed_at is null
    join guest_sessions g on g.account=q.account and g.digest=q.binding and g.authenticated_at is not null and g.expires_at>now()
    left join social_players sp on sp.account=q.account
    where q.host=${host} and q.mode='duo-battle' and q.match_id is null and not coalesce(sp.restricted,false)
      and (select coalesce(array_agg(peer.account order by peer.account),'{}'::uuid[]) from group_members me join group_members peer using(group_id) where me.kind='party' and me.account=q.account and peer.account<>me.account)
      =case when q.partner is null then '{}'::uuid[] else array[q.partner] end
    order by q.joined_at,q.account limit ${rules.queueCapacity}`
  if (pool.length < 4) return
  const ids = pool.map((c) => c.account),
    limits = await restrictions(tx, ids, rules)
  const byAccount = new Map(pool.map((p) => [p.account, p]))
  let sliceStart = performance.now()
  for (const a of pool) {
    if (performance.now() - sliceStart >= 4) {
      await yieldToHost()
      sliceStart = performance.now()
    }
    // Bound the per-anchor search; rotate additional samples so a busy queue cannot pin an unmatched window.
    const others = pool.filter(
      (p) => p !== a && (!p.partner || byAccount.has(p.partner)) && allowed(a, p, false, limits),
    )
    const neighbors =
      others.length <= 14
        ? others
        : [
            ...others.slice(0, 7),
            ...Array.from(
              { length: 7 },
              (_, i) => others[7 + ((pass * 7 + i) % (others.length - 7))]!,
            ),
          ]
    const window = [
      ...new Set([
        ...neighbors,
        ...neighbors.flatMap((p) => (p.partner ? [byAccount.get(p.partner)!] : [])),
      ]),
    ]
    const partners = a.partner
      ? [byAccount.get(a.partner)].filter((p): p is Candidate => !!p)
      : window
    let best: Formation | undefined,
      difference = Infinity
    for (const b of partners) {
      if (!teammates(a, b, limits)) continue
      const enemies = window.filter(
        (p) => allowed(a, p, true, limits) && allowed(b, p, true, limits),
      )
      for (const [index, c] of enemies.entries())
        for (const d of enemies.slice(index + 1)) {
          if (!teammates(c, d, limits)) continue
          const gap = Math.abs((a.rating + b.rating - c.rating - d.rating) / 2)
          if (gap >= difference) continue
          const four: Formation = [a, b, c, d]
          const steps = Math.floor(Math.min(...four.map((p) => p.wait)) / rules.expandSeconds)
          if (
            gap > Math.min(rules.maximumGap, rules.initialGap + steps * rules.gapStep) ||
            Math.max(...four.map((p) => p.latency)) - Math.min(...four.map((p) => p.latency)) >
              rules.initialLatencyGapMs + steps * rules.latencyStepMs
          )
            continue
          best = four
          difference = gap
          if (!gap) return best
        }
    }
    if (best) return best
  }
}
