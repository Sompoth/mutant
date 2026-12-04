import type { TransactionSql } from 'postgres'
import type { RankedSettings } from '@mutant-io/game-config'

const pair = (a: string, b: string) => (a < b ? a + '/' + b : b + '/' + a)
async function exclusions(tx: TransactionSql, ids: string[], rules: RankedSettings) {
  const rows =
    await tx`select a,b from relations where accepted and a in ${tx(ids)} and b in ${tx(ids)}
    union select actor,target from blocks where actor in ${tx(ids)} and target in ${tx(ids)}
    union select a.account,b.account from survival_seats a join survival_seats b on a.match_id=b.match_id and a.account<b.account
    join ranked_matches m on m.id=a.match_id where a.account in ${tx(ids)} and b.account in ${tx(ids)}
    and m.played_at>now()-greatest(interval '24 hours',${rules.repeatMinutes}*interval '1 minute')
    group by a.account,b.account having max(m.played_at)>now()-${rules.repeatMinutes}*interval '1 minute'
    or count(*) filter(where m.played_at>now()-interval '24 hours')>=${rules.dailyPairLimit}`
  return new Set(rows.map((r) => pair(r.a, r.b)))
}
export async function validateSurvival(
  tx: TransactionSql,
  id: string,
  target: number,
  rules: RankedSettings,
) {
  const rows =
    await tx`select s.account from survival_seats s join ranked_queue q using(match_id,account)
    where s.match_id=${id} and q.mode='ranked-survival' and not exists(
      select 1 from group_members me join group_members peer using(group_id)
      where me.account=s.account and me.kind='party' and peer.account<>me.account)`
  return (
    rows.length === target &&
    !(
      await exclusions(
        tx,
        rows.map((r) => r.account),
        rules,
      )
    ).size
  )
}
export async function findSurvival(
  tx: TransactionSql,
  host: string,
  target: number,
  rules: RankedSettings,
) {
  const rows = await tx<
    { account: string; rating: number; latency: number; wait: number }[]
  >`select q.account,q.rating,q.latency,extract(epoch from now()-q.joined_at)::float8 wait
    from ranked_queue q join profiles p on p.id=q.account and p.closed_at is null
    join guest_sessions g on g.account=q.account and g.digest=q.binding and g.authenticated_at is not null and g.expires_at>now()
    left join social_players s on s.account=q.account
    where q.mode='ranked-survival' and q.host=${host} and q.match_id is null and not coalesce(s.restricted,false)
    and not exists(select 1 from group_members me join group_members peer using(group_id) where me.account=q.account and me.kind='party' and peer.account<>me.account)
    order by q.joined_at,q.account limit ${rules.queueCapacity}`
  if (rows.length < target) return
  const excluded = await exclusions(
    tx,
    rows.map((r) => r.account),
    rules,
  )
  for (let start = 0; start <= rows.length - target; start++) {
    const pool = [rows[start]!]
    for (const p of rows.slice(start + 1)) {
      if (
        !pool.every((other) => {
          const steps = Math.floor(Math.min(p.wait, other.wait) / rules.expandSeconds)
          return (
            Math.abs(p.rating - other.rating) <=
              Math.min(rules.maximumGap, rules.initialGap + steps * rules.gapStep) &&
            Math.abs(p.latency - other.latency) <=
              rules.initialLatencyGapMs + steps * rules.latencyStepMs &&
            !excluded.has(pair(p.account, other.account))
          )
        })
      )
        continue
      pool.push(p)
      if (pool.length === target) return pool.map((r) => r.account)
    }
  }
}
