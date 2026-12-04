// Read aggregates inside the live game image. No account identifiers or provider credentials are exported.
import { connectDatabase } from '/app/apps/server/dist/progression/schema.js'
import { identityConfig } from '/app/apps/server/dist/social/auth.js'

const sql = connectDatabase()
try {
  const providers = identityConfig(process.env)
  const [version] = await sql`select max(version) as version from schema_versions`
  const [accounts] = await sql`select count(*)::int as verified from identities i
    join profiles p on p.id=i.account left join social_players s on s.account=p.id
    where p.closed_at is null and not coalesce(s.restricted,false)`
  const lobby = await fetch('http://127.0.0.1:2567/lobby/rooms').then((r) => r.json())
  // A bounded, read-only acceptance check for the latest real Duel results.
  const [duels] =
    Number(version.version) >= 9
      ? await sql`with recent as (
          select id,a,b from ranked_matches where mode='ranked-duel' and phase='completed'
          order by ended_at desc limit 100
        ), settled as (
          select m.id,count(h.account) as outcomes,
            count(*) filter(where h.account in (m.a,m.b)) as roster_outcomes,
            count(*) filter(where h.reason='win') as wins,
            count(*) filter(where h.reason='loss') as losses,
            count(*) filter(where h.reason='draw') as draws
          from recent m left join competitive_history h on h.match_id=m.id and h.reason<>'reversal'
          group by m.id
        )
        select count(*)::int as checked, count(*) filter(where outcomes<>2 or roster_outcomes<>2
          or not ((wins=1 and losses=1) or draws=2))::int as inconsistent from settled`
      : []
  console.log(
    JSON.stringify({
      schema: version.version,
      verifiedAccounts: accounts.verified,
      recentCompletedDuels: duels ?? null,
      emailEnabled: !!providers.mail,
      googleEnabled: !!providers.google,
      region: process.env.ARENA_REGION,
      roomCapacity: Number(process.env.ROOM_CAPACITY),
      maxRooms: Number(process.env.MAX_ACTIVE_ROOMS),
      rankedDuel: lobby.rankedQueue === true,
      duo: lobby.duoQueue === true,
      survival: lobby.survivalQueue === true,
      directModes: lobby.competitiveModes ?? [],
      humans: lobby.humans,
      bots: lobby.bots,
      rewindMs: Number(process.env.LAG_COMPENSATION_MS ?? 0),
    }),
  )
} finally {
  await sql.end()
}
