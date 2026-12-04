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
  console.log(
    JSON.stringify({
      schema: version.version,
      verifiedAccounts: accounts.verified,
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
