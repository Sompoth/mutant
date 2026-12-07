import type { Sql, TransactionSql } from 'postgres'
import { randomUUID } from 'node:crypto'
import type { Presence } from '@mutant-io/shared'
import { bad, card, denied, missing, targetFor } from './profiles.js'
import { recordInTransaction } from '../analytics/collector.js'
export interface RoomPresence {
  where(
    owner: string,
  ): { id: string; private: boolean; joinable: boolean; host: boolean } | undefined
}
export class PresenceBook {
  private seen = new Map<string, number>()
  private sweepAt = 0
  constructor(readonly rooms: RoomPresence) {}
  touch(owner: string) {
    const now = Date.now()
    if (now >= this.sweepAt) {
      this.sweepAt = now + 30000
      for (const [id, at] of this.seen) if (now - at > 60000) this.seen.delete(id)
    }
    if (this.seen.size < 4096 || this.seen.has(owner)) this.seen.set(owner, now)
  }
  forget(owner: string) {
    this.seen.delete(owner)
  }
  status(owner: string, show: boolean): Presence {
    if (!show) return 'hidden'
    if (this.rooms.where(owner)) return 'in-game'
    return (this.seen.get(owner) ?? 0) > Date.now() - 60000 ? 'online' : 'offline'
  }
}
export async function notice(tx: TransactionSql, to: string, actor: string, kind: string) {
  await tx`insert into social_notices(recipient,actor,kind) values(${to},${actor},${kind})`
  if (kind === 'friend-request' || kind.endsWith('-invite'))
    await recordInTransaction(tx, { name: 'friend_invited', account: actor, detail: kind })
  await tx`delete from social_notices where recipient=${to} and id<coalesce((select id from social_notices where recipient=${to} order by id desc offset 79 limit 1),0)`
}
export async function lockPair(tx: TransactionSql, a: string, b: string) {
  await tx`select account from social_players where account in (${a},${b}) order by account for update`
}
export class Friends {
  constructor(
    readonly sql: Sql,
    readonly presence: PresenceBook,
  ) {}
  async list(owner: string) {
    const rows = await this
      .sql`select p.*,r.accepted,r.requester from relations r join social_players p on p.account=case when r.a=${owner} then r.b else r.a end where ${owner} in(r.a,r.b) order by p.username`
    const blocked = await this
      .sql`select p.* from blocks b join social_players p on p.account=b.target where b.actor=${owner} order by p.username`
    const notices = await this
      .sql`select n.id::text,n.kind,p.username as actor,n.seen from social_notices n left join social_players p on p.account=n.actor where n.recipient=${owner} order by n.id desc limit 40`
    return {
      friends: rows
        .filter((r) => r.accepted)
        .map((r) => ({
          ...card(r),
          presence: this.presence.status(r.account, r.show_presence),
          joinable: r.show_presence && !!this.presence.rooms.where(r.account)?.joinable,
        })),
      incoming: rows.filter((r) => !r.accepted && r.requester !== owner).map(card),
      outgoing: rows.filter((r) => !r.accepted && r.requester === owner).map(card),
      blocked: blocked.map(card),
      notices,
    }
  }
  async action(owner: string, action: string, name: unknown, reason?: unknown) {
    return this.sql.begin(async (tx) => {
      const p = await targetFor(tx, owner, name, true),
        target = String(p.account)
      if (owner === target) throw bad('Choose another player.')
      await lockPair(tx, owner, target)
      const [self] = await tx`select username from social_players where account=${owner}`
      if (!self?.username) throw bad('Choose a username in your profile first.')
      const [a, b] = [owner, target].sort() as [string, string]
      const blocked =
        await tx`select actor from blocks where (actor=${a} and target=${b}) or (actor=${b} and target=${a})`
      if (action === 'block') {
        await tx`insert into blocks(actor,target) values(${owner},${target}) on conflict do nothing`
        await tx`delete from relations where a=${a} and b=${b}`
        await tx`delete from social_notices where (recipient=${a} and actor=${b}) or (recipient=${b} and actor=${a})`
        await tx`delete from group_offers where (target=${a} and sender=${b}) or (target=${b} and sender=${a})`
        return target
      }
      if (action === 'unblock') {
        await tx`delete from blocks where actor=${owner} and target=${target}`
        return
      }
      if (action === 'report') {
        if (
          !['impersonation', 'harassment', 'inappropriate-name', 'cheating'].includes(
            String(reason),
          )
        )
          throw bad('Choose a report reason.')
        await tx`insert into player_reports(id,actor,target,reason) values(${randomUUID()},${owner},${target},${String(reason)}) on conflict(actor,target,day) do nothing`
        return
      }
      if (blocked.length) throw missing()
      const [r] = await tx`select * from relations where a=${a} and b=${b}`
      if (action === 'request') {
        const [allow] = await tx`select accept_requests from social_players where account=${target}`
        if (!allow?.accept_requests) throw missing()
        if (r) return
        const [size] =
          await tx`select count(*)::int as n from relations where ${owner} in(a,b) or ${target} in(a,b)`
        if (size!.n >= 200) throw bad('Friend list is full.')
        await tx`insert into relations(a,b,requester) values(${a},${b},${owner})`
        await notice(tx, target, owner, 'friend-request')
      } else if (action === 'accept' && r && !r.accepted && r.requester === target) {
        await tx`update relations set accepted=true where a=${a} and b=${b}`
        await notice(tx, target, owner, 'friend-accepted')
      } else if (
        r &&
        ((action === 'cancel' && !r.accepted && r.requester === owner) ||
          (action === 'reject' && !r.accepted && r.requester === target) ||
          (action === 'remove' && r.accepted))
      ) {
        await tx`delete from relations where a=${a} and b=${b}`
        if (action === 'remove') return target
      } else throw denied()
    })
  }
}
