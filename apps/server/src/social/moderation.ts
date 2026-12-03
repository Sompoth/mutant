import type { Sql } from 'postgres'
import { bad, missing } from './profiles.js'
import { groupId } from './groups.js'
/** Operator-only access via the server container. No browser moderation credentials. */
export async function reviewReports(sql: Sql, command: string, id?: string) {
  if (command === 'list')
    return sql`select r.id,p.username,r.reason,r.day from player_reports r left join social_players p on p.account=r.target where r.status='open' order by r.day,r.id limit 100`
  if (!['dismiss', 'restrict', 'restore'].includes(command))
    throw bad('Use list, dismiss, restrict or restore.')
  const report = groupId(id)
  return sql.begin(async (tx) => {
    const [r] =
      await tx`update player_reports set status=${command},reviewed_at=now() where id=${report} and status=${command === 'restore' ? 'restrict' : 'open'} returning target`
    if (!r) throw missing()
    if (command === 'restrict') {
      await tx`update social_players set restricted=true,username=null,label='Field guest',avatar='protoform',visibility='private',show_presence=false,accept_requests=false where account=${r.target}`
      await tx`delete from group_offers where sender=${r.target} or target=${r.target}`
    }
    if (command === 'restore')
      await tx`update social_players set restricted=false where account=${r.target} and not exists(select 1 from player_reports where target=${r.target} and status='restrict')`
    return { id: report, status: command }
  })
}
