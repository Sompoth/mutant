import { ratingTier } from '@mutant-io/game-config'
import type { Sql, TransactionSql } from 'postgres'
import { restrictedName } from '@mutant-io/shared'
import { seasonOverview } from '../progression/season-progress.js'
import { seasonalEventSummaries } from '../progression/seasonal-events.js'
import { digest } from '../progression/tokens.js'
import type {
  HistoryRow,
  LobbyAccount,
  LobbyOverview,
  PlayerCard,
  SocialMe,
} from '@mutant-io/shared'
import { AccountError } from '../progression/contracts.js'
import type { PostgresProgress } from '../progression/postgres.js'
import type { IdentityConfig } from './auth.js'
export const missing = () => new AccountError(404, 'Player or invitation is unavailable.')
export const denied = () => new AccountError(403, 'This action is unavailable.')
export const bad = (message: string) => new AccountError(400, message)
export function safeName(raw: unknown, handle = false) {
  if (typeof raw !== 'string') throw bad('Enter a valid name.')
  const name = raw.normalize('NFKC').trim()
  if (
    !(handle ? /^[a-z][a-z0-9_]{2,19}$/ : /^[A-Za-z0-9][A-Za-z0-9 _-]{1,22}[A-Za-z0-9]$/).test(name)
  )
    throw bad(
      handle
        ? 'Use 3–20 lowercase letters, numbers or underscores.'
        : 'Use 3–24 letters, numbers, spaces, underscores or hyphens.',
    )
  if (restrictedName(name)) throw bad('Choose a different name.')
  return name
}
export function card(row: Record<string, unknown>): PlayerCard {
  return {
    username: row.username as string | null,
    label: String(row.label),
    avatar: String(row.avatar),
  }
}
export async function ensurePlayer(sql: Sql | TransactionSql, owner: string) {
  await sql`insert into social_players(account) select id from profiles where id=${owner} and closed_at is null on conflict do nothing`
}
export async function targetFor(
  tx: Sql | TransactionSql,
  owner: string,
  name: unknown,
  includeBlocked = false,
) {
  if (typeof name !== 'string' || !/^[a-z][a-z0-9_]{2,19}$/.test(name)) throw missing()
  const [p] =
    await tx`select p.* from social_players p where username=${name} and not p.restricted and (${includeBlocked} or not exists
   (select 1 from blocks where (actor=${owner} and target=p.account) or (actor=p.account and target=${owner})))`
  if (!p) throw missing()
  return p
}
export async function friends(tx: Sql | TransactionSql, a: string, b: string) {
  return Boolean(
    (
      await tx`select 1 from relations where a=least(${a}::uuid,${b}::uuid) and b=greatest(${a}::uuid,${b}::uuid) and accepted`
    ).length,
  )
}
export class Profiles {
  constructor(
    readonly repo: PostgresProgress,
    readonly config: IdentityConfig,
  ) {}
  get sql() {
    return this.repo.sql
  }
  async lobbyAccount(
    secret: string | undefined,
    detail = false,
  ): Promise<LobbyAccount | LobbyOverview> {
    const guest = { duel: null, clans: this.config.clans }
    const hasCookie = !!secret && /^[a-f0-9]{64}$/.test(secret)
    if (!detail && !hasCookie) return guest
    await this.repo.ready()
    return this.sql.begin('isolation level repeatable read read only', async (tx) => {
      const { rules: settings } = await this.repo.rankings.displayRules(tx)
      const at = this.repo.clock()
      const empty: LobbyOverview = {
        ...guest,
        season: settings.season,
        placements: 0,
        placementTarget: settings.placementMatches,
        ...(detail
          ? {
              seasonalEvents: await seasonalEventSummaries(tx, at, this.repo.availableModes),
              serverTime: at.toISOString(),
            }
          : {}),
        player: null,
        progress: null,
      }
      const anonymous = async () =>
        detail ? { ...empty, seasons: await seasonOverview(tx, at) } : guest
      if (!hasCookie) return anonymous()
      const [session] =
        await tx`select s.account,s.authenticated_at,sp.username,sp.label,sp.avatar,r.rating,r.wins+r.losses+r.draws games
        from guest_sessions s join profiles p on p.id=s.account left join social_players sp on sp.account=p.id
        left join competitive_ratings r on r.account=s.account and r.mode='ranked-duel' and r.season=${settings.season}
        where s.digest=${digest(secret!)} and s.expires_at>now() and p.closed_at is null`
      if (!session) return anonymous()
      const rating =
        session.rating ??
        (session.authenticated_at
          ? await this.repo.rankings.initialRating(
              tx,
              session.account,
              'ranked-duel',
              settings.season,
              settings.startingRating,
            )
          : settings.startingRating)
      const games = session.games ?? 0
      const duel = session.authenticated_at
        ? { rating, rank: ratingTier(rating, games, settings) }
        : null
      if (!detail) return { ...guest, duel }
      const { day, level, xp, coins, crystals, equipped, missions, login } =
        await this.repo.accountProgress(tx, session.account)
      return {
        ...empty,
        seasons: await seasonOverview(tx, at, session.account, xp),
        duel,
        placements: duel ? Math.min(games, settings.placementMatches) : 0,
        player: session.label ? card(session) : null,
        progress: { day, level, xp, coins, crystals, equipped, missions, login },
      }
    })
  }
  async me(owner: string): Promise<SocialMe> {
    await ensurePlayer(this.sql, owner)
    const [p] = await this
      .sql`select p.*,i.account is not null as registered,i.google_sub is not null as google from social_players p left join identities i using(account) where p.account=${owner}`
    if (!p) throw missing()
    return {
      ...card(p),
      visibility: p.visibility,
      show_presence: p.show_presence,
      accept_requests: p.accept_requests,
      registered: p.registered,
      google: p.google,
      clans: this.config.clans,
      emailEnabled: !!this.config.mail,
      googleEnabled: !!this.config.google,
    }
  }
  async edit(owner: string, d: Record<string, unknown>) {
    const username = safeName(d.username, true),
      label = safeName(d.label)
    if (
      !['public', 'friends', 'private'].includes(String(d.visibility)) ||
      !['protoform', 'vesicle', 'phage'].includes(String(d.avatar)) ||
      typeof d.show_presence !== 'boolean' ||
      typeof d.accept_requests !== 'boolean'
    )
      throw bad('Check your profile settings.')
    try {
      const changed = await this
        .sql`update social_players set username=${username},label=${label},avatar=${String(d.avatar)},visibility=${String(d.visibility)},
       show_presence=${d.show_presence},accept_requests=${d.accept_requests} where account=${owner} and (username is null or username=${username}) returning account`
      if (!changed.length) throw new AccountError(409, 'Your claimed username is permanent.')
    } catch (e) {
      if ((e as { code?: string }).code === '23505')
        throw new AccountError(409, 'That username is unavailable.')
      throw e
    }
  }
  async search(owner: string, query: string) {
    query = query.trim().replace(/^@/, '').toLowerCase()
    if (!/^[a-z][a-z0-9_]{1,19}$/.test(query)) return []
    // Public profiles match by prefix. Any player who accepts requests matches by exact username,
    // so a private profile can still be found by someone who knows the name.
    return (
      await this
        .sql`select username,label,avatar from social_players p where not restricted and account<>${owner}
        and ((visibility='public' and starts_with(username,${query})) or (username=${query} and accept_requests))
        and not exists(select 1 from blocks where (actor=p.account and target=${owner}) or (target=p.account and actor=${owner}))
        order by username<>${query},username limit 20`
    ).map(card)
  }
  async history(owner: string, mode: string | null, cursor: string | null, take = 12) {
    mode = mode || null
    if (mode && mode !== 'public' && mode !== 'private') throw bad('Unknown match mode.')
    if (cursor && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(cursor))
      throw bad('Invalid history cursor.')
    const page = await this.sql<
      HistoryRow[]
    >`select id,mode,ended_at,seconds,peak,humans,bots,rank,species,mutations,abilities,ability_casts,cause,coins,xp
      from match_history h where account=${owner} and (${mode}::text is null or mode=${mode}) and (${cursor}::uuid is null or (ended_at,id)<(select ended_at,id from match_history where account=${owner} and id=${cursor}))
      order by ended_at desc,id desc limit ${take + 1}`
    return {
      rows: page
        .slice(0, take)
        .map((r) => ({ ...r, ended_at: new Date(r.ended_at).toISOString() })),
      next: page.length > take ? page[take - 1]!.id : null,
    }
  }
  async profile(owner: string, username: string | null) {
    const p = username
      ? await targetFor(this.sql, owner, username)
      : (await this.sql`select * from social_players where account=${owner}`)[0]
    if (
      !p ||
      (owner !== p.account &&
        p.visibility !== 'public' &&
        !(p.visibility === 'friends' && (await friends(this.sql, owner, p.account))))
    )
      throw missing()
    const { rules: settings } = await this.repo.rankings.displayRules(this.sql)
    const [profile, likes, recent, standing] = await Promise.all([
      this.repo.publicStats(p.account),
      this
        .sql`select form from life_receipts,unnest(species) form where account=${p.account} group by form order by count(*) desc,form limit 1`,
      this.history(p.account, 'public', null, 4),
      this
        .sql`select rating,wins+losses+draws games from competitive_ratings where account=${p.account} and mode='ranked-duel' and season=${settings.season}`,
    ])
    return {
      ...(standing[0]
        ? {
            competitive: {
              season: settings.season,
              rating: standing[0].rating,
              games: standing[0].games,
              rank: ratingTier(standing[0].rating, standing[0].games, settings),
            },
          }
        : {}),
      player: card(p),
      level: profile.level,
      xp: profile.xp,
      stats: profile.stats,
      achievements: profile.achievements,
      equipped: profile.equipped,
      favorite: likes[0]?.form ?? null,
      recent: recent.rows,
    }
  }
}
