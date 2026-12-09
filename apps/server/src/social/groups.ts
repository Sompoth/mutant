import { randomUUID } from 'node:crypto'
import { lockCompetitiveQueue } from '../ranked/duo.js'
import type { Sql, TransactionSql } from 'postgres'
import type { GroupKind, GroupView } from '@mutant-io/shared'
import { AccountError } from '../progression/contracts.js'
import { bad, card, denied, friends, missing, safeName, targetFor } from './profiles.js'
import { notice, PresenceBook } from './friends.js'
import { defaultClanName } from '@mutant-io/game-config'
import {
  buyClanLogo,
  clanArt,
  chosenClanName,
  logoCredits,
  selectClanLogo,
  uploadClanLogo,
  validLogoPng,
} from './clan-identity.js'

export function groupId(raw: unknown) {
  if (typeof raw !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(raw))
    throw missing()
  return raw
}
export class Groups {
  constructor(
    readonly sql: Sql,
    readonly presence: PresenceBook,
    readonly clans: boolean,
  ) {}
  check(kind: unknown): GroupKind {
    if (kind === 'party' || (kind === 'clan' && this.clans)) return kind
    throw missing()
  }
  async list(owner: string, kind: GroupKind): Promise<GroupView | null> {
    if (kind === 'clan' && !this.clans) return null
    const [group] = await this
      .sql`select g.*,m.role from social_groups g join group_members m on g.id=m.group_id where m.account=${owner} and g.kind=${kind}`
    if (!group) return null
    const members = await this
      .sql`select p.*,(m.ready and m.ready_until>now()) is true as ready,m.role,exists(select 1 from blocks where (actor=${owner} and target=p.account) or (actor=p.account and target=${owner})) blocked
   from group_members m join social_players p using(account) where group_id=${group.id} order by m.joined_at,m.account`
    const applications =
      group.role === 'member'
        ? []
        : await this
            .sql`select p.* from group_offers o join social_players p on p.account=o.target where o.group_id=${group.id} and application and expires_at>now()`
    const [stats] =
      kind === 'party'
        ? []
        : await this
            .sql`select count(l.id)::int as matches,coalesce(sum(l.humans+l.bots),0)::int as absorbed from group_members m join life_receipts l using(account) where m.group_id=${group.id}`
    const identity =
      kind === 'clan'
        ? {
            number: Number(group.number),
            logo: group.logo ?? null,
            customLogo:
              (
                await this
                  .sql`select id from clan_custom_logos where id=${group.custom_logo} and banned_at is null`
              )[0]?.id ?? null,
            ownedLogos: (
              await this.sql`select logo from clan_logos where clan=${group.id} order by logo`
            ).map((l) => String(l.logo)),
            logoCredits: await logoCredits(this.sql, owner),
            logoArt: (await clanArt(this.sql, group.id)).map(({ id, label, price }) => ({
              id,
              label,
              price,
            })),
          }
        : {}
    return {
      id: group.id,
      kind,
      name: group.name,
      ...identity,
      members: members.map((m) => ({
        ...card(m),
        ready: m.ready,
        role: m.role,
        presence: this.presence.status(m.account, m.show_presence && !m.blocked),
      })),
      applications: applications.map(card),
      stats: stats ? { matches: stats.matches, absorbed: stats.absorbed } : null,
    }
  }
  async eligible(group: string, account: string) {
    const rows = await this.sql`select 1 from group_members m join social_players p using(account)
      where m.group_id=${group} and m.kind='party' and m.account=${account} and not p.restricted
      and not exists(select 1 from blocks b join group_members other on (b.actor=m.account and b.target=other.account)
      or (b.target=m.account and b.actor=other.account) where other.group_id=m.group_id)`
    return rows.length > 0
  }
  async offers(owner: string) {
    return this
      .sql`select g.id,g.kind,g.name,p.username as sender,o.application from group_offers o join social_groups g on o.group_id=g.id
   join social_players p on p.account=o.sender where o.target=${owner} and o.expires_at>now() and (g.kind='party' or ${this.clans}) order by o.expires_at desc limit 40`
  }
  async search(owner: string, q: string) {
    this.check('clan')
    if (
      !/^#?[A-Za-z0-9 _-]{1,24}$/.test(q) ||
      q.replace('#', '').length < (/^#?\d+$/.test(q) ? 1 : 2)
    )
      return []
    const number = /^#?(\d{1,9})$/.exec(q)?.[1]
    return this
      .sql`select g.id,g.name,g.number,(select count(*)::int from group_members where group_id=g.id) as members from social_groups g
    where kind='clan' and (starts_with(lower(name),lower(${q})) or g.number=${number ? Number(number) : null}) and not exists(select 1 from group_members m join blocks b on (b.actor=${owner} and b.target=m.account) or (b.target=${owner} and b.actor=m.account) where m.group_id=g.id) order by g.name limit 20`
  }
  private async admit(tx: TransactionSql, group: string, kind: GroupKind, owner: string) {
    if (kind === 'party') {
      const assigned =
        await tx`select 1 from ranked_queue q join ranked_matches m on m.id=q.match_id
        where (q.account=${owner} or q.account in (select account from group_members where group_id=${group}))
        and m.phase in ('ready','creating','reserved','playing') and m.deadline>now() limit 1`
      if (assigned.length)
        throw new AccountError(
          409,
          'Finish or decline the competitive match before changing the party roster.',
        )
    }
    const [size] = await tx`select count(*)::int as n from group_members where group_id=${group}`
    if (size!.n >= (kind === 'party' ? 4 : 40)) throw new AccountError(409, 'This group is full.')
    if (
      (
        await tx`select 1 from group_members m join blocks b on (b.actor=${owner} and b.target=m.account) or (b.target=${owner} and b.actor=m.account) where group_id=${group} limit 1`
      ).length
    )
      throw denied()
    await tx`insert into group_members(group_id,kind,account,role) values(${group},${kind},${owner},'member')`
    await tx`delete from group_offers where target=${owner} and group_id in(select id from social_groups where kind=${kind})`
  }
  async mutate(owner: string, rawKind: unknown, action: string, d: Record<string, unknown>) {
    const kind = this.check(rawKind)
    try {
      return await this.sql.begin(async (tx) => {
        if (kind === 'party' && ['create', 'accept', 'leave', 'disband', 'remove'].includes(action))
          await lockCompetitiveQueue(tx)
        const [self] =
          await tx`select username from social_players where account=${owner} for update`
        if (!self?.username) throw bad('Choose a username in your profile first.')
        let [current] =
          await tx`select * from group_members where kind=${kind} and account=${owner}`
        if (action === 'create') {
          if (current) throw denied()
          const id = randomUUID()
          if (kind === 'clan') {
            // Without a chosen name the clan is called after its number.
            const [{ number }] = (await tx`select nextval('clan_numbers')::int as number`) as [
              { number: number },
            ]
            const name =
              d.name === undefined || d.name === null || d.name === ''
                ? defaultClanName(number)
                : chosenClanName(safeName(d.name), number)
            await tx`insert into social_groups(id,kind,name,number) values(${id},${kind},${name},${number})`
          } else await tx`insert into social_groups(id,kind) values(${id},${kind})`
          await tx`insert into group_members(kind,group_id,account,role) values(${kind},${id},${owner},'leader')`
          return id
        }
        const id = groupId(d.group ?? current?.group_id)
        if (
          !(await tx`select 1 from social_groups where id=${id} and kind=${kind} for update`).length
        )
          throw missing()
        ;[current] = await tx`select * from group_members where kind=${kind} and account=${owner}`
        if (action === 'accept' || action === 'decline') {
          const [offer] =
            await tx`delete from group_offers where group_id=${id} and target=${owner} and not application and expires_at>now() returning sender`
          if (!offer) throw missing()
          if (action === 'accept') {
            if (current) throw denied()
            await this.admit(tx, id, kind, owner)
          }
          return id
        }
        if (action === 'apply' && kind === 'clan') {
          if (current) throw denied()
          if (
            (
              await tx`select 1 from group_members m join blocks b on (b.actor=m.account and b.target=${owner}) or (b.target=m.account and b.actor=${owner}) where m.group_id=${id}`
            ).length
          )
            throw denied()
          await tx`insert into group_offers(group_id,target,sender,application,expires_at) values(${id},${owner},${owner},true,now()+interval '2 days') on conflict do nothing`
          return id
        }
        if (!current || current.group_id !== id) throw denied()
        if (action === 'ready' && kind === 'party' && typeof d.ready === 'boolean') {
          await tx`update group_members set ready=${d.ready},ready_until=case when ${d.ready} then now()+interval '3 minutes' end where group_id=${id} and account=${owner}`
        } else if (action === 'leave') {
          await tx`delete from group_members where group_id=${id} and account=${owner}`
          if (current.role === 'leader') {
            const next =
              await tx`update group_members set role='leader' where group_id=${id} and account=(select account from group_members where group_id=${id} order by joined_at,account limit 1) returning account`
            if (!next.length) await tx`delete from social_groups where id=${id}`
          }
        } else if (action === 'disband' && current.role === 'leader') {
          await tx`delete from social_groups where id=${id}`
        } else if (kind === 'clan' && current.role === 'leader' && action === 'rename') {
          const [{ number }] = (await tx`select number from social_groups where id=${id}`) as [
            { number: number },
          ]
          await tx`update social_groups set name=${chosenClanName(safeName(d.name), number)} where id=${id}`
        } else if (kind === 'clan' && current.role === 'leader' && action === 'buy-logo') {
          await buyClanLogo(tx, id, owner, d.logo)
        } else if (kind === 'clan' && current.role === 'leader' && action === 'set-logo') {
          await selectClanLogo(tx, id, d.logo ?? null)
        } else if (kind === 'clan' && current.role === 'leader' && action === 'clear-custom-logo') {
          await tx`update social_groups set custom_logo=null where id=${id}`
        } else if (kind === 'clan' && current.role === 'leader' && action === 'upload-logo') {
          await uploadClanLogo(tx, id, owner, validLogoPng(d.image))
        } else {
          if (current.role === 'member') throw denied()
          const peer = await targetFor(tx, owner, d.username),
            target = peer.account
          if (target === owner) throw denied()
          if (action === 'invite') {
            // Parties are among friends; a clan can recruit anyone who accepts requests.
            if (!peer.accept_requests)
              throw new AccountError(403, '@' + peer.username + ' does not accept invitations.')
            if (kind === 'party' && !(await friends(tx, owner, target)))
              throw new AccountError(
                403,
                'Only friends can join your party. Send @' +
                  peer.username +
                  ' a friend request first.',
              )
            if (
              (await tx`select 1 from group_members where kind=${kind} and account=${target}`)
                .length
            )
              throw new AccountError(409, '@' + peer.username + ' is already in a ' + kind + '.')
            const saved =
              await tx`insert into group_offers(group_id,target,sender,application,expires_at) values(${id},${target},${owner},false,now()+interval '1 day') on conflict(group_id,target) do update set sender=excluded.sender,application=false,expires_at=excluded.expires_at where group_offers.expires_at<=now() returning target`
            if (saved.length) await notice(tx, target, owner, kind + '-invite')
          } else if (action === 'approve' || action === 'reject') {
            const [offer] =
              await tx`delete from group_offers where group_id=${id} and target=${target} and application and expires_at>now() returning target`
            if (!offer) throw missing()
            if (action === 'approve') await this.admit(tx, id, kind, target)
          } else {
            const [m] =
              await tx`select role from group_members where group_id=${id} and account=${target}`
            if (!m || m.role === 'leader') throw denied()
            if (action === 'remove' && (current.role === 'leader' || m.role === 'member'))
              await tx`delete from group_members where group_id=${id} and account=${target}`
            else if (action === 'transfer' && current.role === 'leader') {
              await tx`update group_members set role='member' where group_id=${id} and account=${owner}`
              await tx`update group_members set role='leader' where group_id=${id} and account=${target}`
            } else if (
              (action === 'promote' || action === 'demote') &&
              kind === 'clan' &&
              current.role === 'leader'
            ) {
              await tx`update group_members set role=${action === 'promote' ? 'officer' : 'member'} where group_id=${id} and account=${target}`
            } else throw denied()
          }
        }
        return id
      })
    } catch (e) {
      if ((e as { code?: string }).code === '23505')
        throw new AccountError(409, 'That name or membership is already in use.')
      throw e
    }
  }
  async launch(
    owner: string,
    reserve: (
      id: string,
      accounts: string[],
    ) => Promise<{ publish(): void; cancel(): void } | void>,
  ) {
    let reservation: { publish(): void; cancel(): void } | undefined
    try {
      await this.sql.begin(async (tx) => {
        const [g] =
          await tx`select s.id from social_groups s join group_members m on m.group_id=s.id where m.account=${owner} and m.kind='party' and m.role='leader' for update of s`
        if (!g) throw denied()
        const roster =
          await tx`select account,(ready and ready_until>now()) is true as ready from group_members where group_id=${g.id} order by joined_at,account`
        if (
          roster.length < 2 ||
          roster.some((m) => !m.ready || this.presence.status(m.account, true) !== 'online')
        )
          throw bad('Everyone must be online in the lobby and ready.')
        if (
          (
            await tx`select 1 from blocks join group_members a on a.account=actor join group_members b on b.account=target where a.group_id=${g.id} and b.group_id=${g.id} limit 1`
          ).length
        )
          throw denied()
        reservation =
          (await reserve(
            g.id,
            roster.map((m) => String(m.account)),
          )) || undefined
        await tx`update group_members set ready=false,ready_until=null where group_id=${g.id}`
      })
    } catch (e) {
      reservation?.cancel()
      throw e
    }
    reservation?.publish()
  }
}
