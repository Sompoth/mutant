import type { Sql, TransactionSql } from 'postgres'
import {
  duelRatingChange,
  survivalRatingChange,
  survivalRules,
  simulationConfig,
  ratingTier,
  tierNames,
  type RankedSettings,
} from '@mutant-io/game-config'
import type { RankedMode, RankedProfile, RankedBoard } from '@mutant-io/shared'
import { AccountError, type CompetitiveReceipt } from '../progression/contracts.js'
import { seasonAt, seasonById, type SeasonDb } from '../progression/season-calendar.js'
import { awardXp, rankedXp, reverseMatchXp } from '../progression/season-progress.js'
import { unlockAchievements } from '../progression/missions.js'
import { readRankedSettings } from './config.js'

export const uuid = (v: unknown): v is string =>
  typeof v === 'string' && /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(v)
export const unavailable = () => new AccountError(409, 'This ranked assignment has ended.')
const asTime = (v: Date | string) => new Date(v).toISOString()
export async function eligibility(
  sql: Sql | TransactionSql,
  account: string,
  binding: string,
  mode: RankedMode = 'ranked-duel',
) {
  const [p] =
    await sql`select p.closed_at,s.restricted,exists(select 1 from guest_sessions g where g.account=p.id and g.digest=${binding} and g.authenticated_at is not null and g.expires_at>now()) as verified,
  (select ceil(extract(epoch from hold_until-now()))::integer from ranked_matches where withdrawn=p.id and hold_until>now() order by hold_until desc limit 1) as cooldown,
  (exists(select 1 from ranked_team_seats where account=p.id and hold_until>now()) or exists(select 1 from survival_seats where account=p.id and hold_until>now())) as team_hold,
  (select count(*) from group_members me join group_members peer on me.group_id=peer.group_id where me.account=p.id and me.kind='party')::int as party
  from profiles p left join social_players s on s.account=p.id where p.id=${account}`
  if (!p || p.closed_at || p.restricted) return 'This account is ineligible for ranked play.'
  if (!p.verified) return 'Sign in to a verified account to queue.'
  if (p.cooldown)
    return 'You left a confirmed duel before it started. Queue again in ' + p.cooldown + 's.'
  if (p.team_hold) return 'You left a confirmed match. Try again after the cooldown.'
  if (mode === 'duo-battle' && p.party > 2) return 'Duo Battle accepts parties of up to two.'
  if (mode !== 'duo-battle' && p.party > 1)
    return 'Leave your multiplayer party to queue for solo competition.'
  return null
}
type Standing = { rating: number; wins: number; losses: number; draws: number }
const games = (r: Standing) => r.wins + r.losses + r.draws
export class SeasonalRatings {
  constructor(
    readonly sql: Sql,
    readonly settings: RankedSettings = readRankedSettings(),
    readonly now = () => new Date(),
  ) {}
  async calendarRules(db: SeasonDb) {
    const season = await seasonAt(db, this.now())
    return season ? { ...this.settings, season: season.id } : null
  }
  async displayRules(db: SeasonDb) {
    const active = await this.calendarRules(db)
    if (active) return { rules: active, active: true }
    const [past] =
      await db`select id from seasons where ends_at<=${this.now()} order by ends_at desc limit 1`
    return { rules: { ...this.settings, season: past?.id ?? this.settings.season }, active: false }
  }
  async initialRating(
    db: SeasonDb,
    account: string,
    mode: RankedMode,
    season: string,
    starting: number,
  ) {
    const [r] =
      await db`select prior.rating, (s.definition->'rules'->'ranked'->>'carryPercent')::int carry
      from seasons s cross join lateral (select r.rating from competitive_ratings r join seasons prev on prev.id=r.season where r.account=${account} and r.mode=${mode} and r.wins+r.losses+r.draws>0 and prev.ends_at<=s.starts_at order by prev.ends_at desc limit 1) prior where s.id=${season}`
    return r ? starting + Math.round(((r.rating - starting) * r.carry) / 100) : starting
  }
  async profile(
    account: string,
    binding: string,
    mode: RankedMode,
    region: string,
  ): Promise<RankedProfile> {
    const { rules: s, active } = await this.displayRules(this.sql)
    const [rows, history, denial] = await this.sql.begin(
      'isolation level repeatable read read only',
      (tx) =>
        Promise.all([
          tx<
            Standing[]
          >`select rating,wins,losses,draws from competitive_ratings where account=${account} and mode=${mode} and season=${s.season}`,
          tx`select h.*,s.place,case when s.place is not null then (select count(*)::int from survival_seats field where field.match_id=h.match_id) end as field,coalesce(award.xp,0) as xp
            from competitive_history h left join survival_seats s using(match_id,account)
            left join survival_awards award on award.match_id=h.match_id and award.account=h.account and not award.reversed
            where h.account=${account} and h.mode=${mode} and h.season=${s.season} order by h.seq desc limit 12`,
          eligibility(tx, account, binding, mode),
        ]),
    )
    const row = rows[0] ?? {
      rating: await this.initialRating(this.sql, account, mode, s.season, s.startingRating),
      wins: 0,
      losses: 0,
      draws: 0,
    }
    const n = games(row),
      rank = ratingTier(row.rating, n, s),
      next = s.rankFloors.findIndex((f) => row.rating < f)
    return {
      ...row,
      season: s.season,
      mode,
      region,
      rank,
      placements: Math.min(n, s.placementMatches),
      placementTarget: s.placementMatches,
      nextRank: next < 0 ? null : tierNames[next + 1]!,
      nextRating: next < 0 ? null : s.rankFloors[next]!,
      floor: s.rankFloors.filter((f) => f <= row.rating).at(-1) ?? 0,
      history: history.map((h) => ({
        id: String(h.seq),
        reason: h.reason,
        ...(h.place && h.reason !== 'reversal'
          ? { placement: { place: h.place, field: h.field, xp: h.xp } }
          : {}),
        before: h.before_rating,
        after: h.after_rating,
        at: asTime(h.at),
        fromTier: h.from_tier,
        toTier: h.to_tier,
      })),
      eligible: active && !denial,
      eligibility: active ? denial : 'The ranked season is closed.',
    }
  }
  async board(
    viewer: string,
    mode: RankedMode,
    page: number,
    scope: 'public' | 'friends',
  ): Promise<RankedBoard> {
    const { rules: s } = await this.displayRules(this.sql),
      offset = (page - 1) * s.pageSize
    const rows = await this
      .sql`select r.rating,r.wins,r.losses,r.draws,p.label,p.username from competitive_ratings r join social_players p on p.account=r.account join profiles a on a.id=r.account
    where r.mode=${mode} and r.season=${s.season} and r.wins+r.losses+r.draws>=${s.placementMatches} and not p.restricted and a.closed_at is null
    and (p.account=${viewer} or (p.visibility='public' and ${scope}='public') or (p.visibility in ('friends','public') and ${scope}='friends' and exists(select 1 from relations f where f.a=least(r.account,${viewer}::uuid) and f.b=greatest(r.account,${viewer}::uuid) and f.accepted)))
    and not exists(select 1 from blocks b where (b.actor=${viewer} and b.target=r.account) or (b.target=${viewer} and b.actor=r.account))
    order by r.rating desc,r.account limit ${s.pageSize + 1} offset ${offset}`
    return {
      season: s.season,
      page,
      hasMore: rows.length > s.pageSize,
      rows: rows.slice(0, s.pageSize).map((r, i) => ({
        place: offset + i + 1,
        name: r.label,
        username: r.username,
        rating: r.rating,
        rank: ratingTier(r.rating, s.placementMatches, s),
        wins: r.wins,
      })),
    }
  }
  async settle(receipt: CompetitiveReceipt) {
    if (
      (receipt.kind !== 'duel' && receipt.kind !== 'duo' && receipt.kind !== 'survival') ||
      !uuid(receipt.id) ||
      (receipt.kind !== 'survival' &&
        (!Array.isArray(receipt.accounts) ||
          receipt.accounts.length !== 2 ||
          !receipt.accounts.every(uuid) ||
          ![0, 0.5, 1].includes(receipt.firstScore))) ||
      !Number.isFinite(receipt.endedAtMs)
    )
      return
    if (
      receipt.resultReason !== undefined &&
      !['elimination', 'time-limit', 'forfeit'].includes(receipt.resultReason)
    )
      return
    const placements = new Map<string, number>(),
      forfeits = new Set<string>()
    if (receipt.kind === 'survival') {
      if (
        (receipt.resultReason !== 'elimination' && receipt.resultReason !== 'forfeit') ||
        !Number.isSafeInteger(receipt.playedTicks) ||
        receipt.playedTicks < 1 ||
        !Array.isArray(receipt.placements) ||
        receipt.placements.length < survivalRules.minimumPlayers ||
        receipt.placements.length > survivalRules.maximumPlayers
      )
        return
      for (const p of receipt.placements) {
        if (
          !p ||
          !uuid(p.account) ||
          typeof p.forfeited !== 'boolean' ||
          !Number.isInteger(p.place) ||
          placements.has(p.account)
        )
          return
        placements.set(p.account, p.place)
        if (p.forfeited) forfeits.add(p.account)
      }
      const places = [...placements.values()]
      if (places.some((p) => p !== 1 + places.filter((v) => v < p).length)) return
    }
    const [a, b] = receipt.kind === 'survival' ? [undefined, undefined] : receipt.accounts
    await this.sql.begin(async (tx) => {
      const [m] = await tx`select * from ranked_matches where id=${receipt.id} for update`
      if (
        !m ||
        m.mode !==
          (receipt.kind === 'survival'
            ? 'ranked-survival'
            : receipt.kind === 'duo'
              ? 'duo-battle'
              : 'ranked-duel') ||
        m.season !== receipt.season ||
        (receipt.kind !== 'survival' && a === b) ||
        (receipt.kind === 'duel' && (![m.a, m.b].includes(a) || ![m.a, m.b].includes(b)))
      )
        return
      const timely =
        receipt.endedAtMs! >= new Date(m.played_at).getTime() &&
        receipt.endedAtMs! <= new Date(m.deadline).getTime()
      if (
        !m.played_at ||
        !timely ||
        (m.phase !== 'playing' && !(m.phase === 'void' && m.reason === 'host-expired'))
      )
        return
      const s = m.rules as RankedSettings
      let sides: readonly (readonly string[])[] = a && b ? [[a], [b]] : []
      if (receipt.kind === 'survival') {
        const seats = await tx`select account from survival_seats where match_id=${m.id}`
        if (seats.length !== placements.size || seats.some((r) => !placements.has(r.account)))
          return
        sides = seats.map((r) => [r.account as string])
      }
      if (receipt.kind === 'duo') {
        const teams = receipt.teams
        if (
          !Array.isArray(teams) ||
          teams.length !== 2 ||
          teams.some((t) => !Array.isArray(t) || t.length !== 2 || !t.every(uuid)) ||
          new Set(teams.flat()).size !== 4
        )
          return
        const seats = await tx`select account,side from ranked_team_seats where match_id=${m.id}`
        if (
          !teams[0]!.includes(a!) ||
          !teams[1]!.includes(b!) ||
          seats.length !== 4 ||
          seats.some((r) => !teams[r.side - 1]?.includes(r.account))
        )
          return
        sides = teams
      }
      const accounts = sides.flat()
      const owners =
        await tx`select id,closed_at from profiles where id in ${tx(accounts)} order by id for update`
      const closed = new Set(owners.filter((p) => p.closed_at).map((p) => p.id))
      const season = await seasonById(tx, m.season)
      for (const account of accounts) {
        const initial = await this.initialRating(tx, account, m.mode, m.season, s.startingRating)
        await tx`insert into competitive_ratings(account,mode,season,rating) values(${account},${m.mode},${m.season},coalesce((select rating from ranked_queue where account=${account} and match_id=${m.id}),${initial})) on conflict do nothing`
      }
      const rows = await tx<
        (Standing & { account: string })[]
      >`select account,rating,wins,losses,draws from competitive_ratings where mode=${m.mode} and season=${m.season} and account in ${tx(accounts)} order by account for update`
      const means = sides.map(
        (team) =>
          rows.filter((r) => team.includes(r.account)).reduce((n, r) => n + r.rating, 0) /
          team.length,
      )
      const field = rows.map((r) => ({
        account: r.account,
        rating: r.rating,
        place: placements.get(r.account) ?? 0,
      }))
      for (const row of rows) {
        const first = sides[0]!.includes(row.account)
        const place = placements.get(row.account) ?? 0
        const peers = field.filter((p) => p.account !== row.account)
        const tied = peers.filter((p) => p.place === place).length
        const score = (
          receipt.kind === 'survival'
            ? place === 1
              ? tied
                ? 0.5
                : 1
              : 0
            : first
              ? receipt.firstScore
              : 1 - receipt.firstScore
        ) as 0 | 0.5 | 1
        const { k, delta } =
          receipt.kind === 'survival'
            ? survivalRatingChange({ rating: row.rating, place }, peers, games(row), s)
            : duelRatingChange(means[first ? 0 : 1]!, means[first ? 1 : 0]!, games(row), score, s)
        if (receipt.kind === 'survival') {
          await tx`update survival_seats set place=${place} where match_id=${m.id} and account=${row.account}`
          if (
            receipt.resultReason === 'elimination' &&
            !closed.has(row.account) &&
            !forfeits.has(row.account) &&
            receipt.playedTicks >=
              survivalRules.rewardMinimumSeconds * simulationConfig.ticksPerSecond &&
            receipt.endedAtMs - new Date(m.played_at).getTime() >=
              survivalRules.rewardMinimumSeconds * 1000 &&
            place + tied / 2 <= field.length / 4
          ) {
            const added =
              await tx`insert into survival_awards(match_id,account,day,xp) values(${m.id},${row.account},${new Date(receipt.endedAtMs).toISOString().slice(0, 10)},${survivalRules.dailyPlacementXp}) on conflict do nothing returning xp`
            if (added.length)
              await awardXp(
                tx,
                row.account,
                season,
                'survival-placement',
                m.id,
                new Date(receipt.endedAtMs),
                survivalRules.dailyPlacementXp,
              )
          }
        }
        if (
          season &&
          !closed.has(row.account) &&
          (receipt.resultReason === 'elimination' || receipt.resultReason === 'time-limit') &&
          !forfeits.has(row.account) &&
          Number.isSafeInteger(receipt.playedTicks) &&
          (receipt.playedTicks ?? 0) >=
            season.rules.ranked.minimumSeconds * simulationConfig.ticksPerSecond &&
          receipt.endedAtMs! - new Date(m.played_at).getTime() >=
            season.rules.ranked.minimumSeconds * 1000
        )
          await rankedXp(tx, row.account, season, m.id, score === 1, new Date(receipt.endedAtMs!))
        const reason = score === 1 ? 'win' : score === 0 ? 'loss' : 'draw',
          after = row.rating + delta
        await tx`update competitive_ratings set rating=${after}, wins=wins+${Number(score === 1)}, losses=losses+${Number(score === 0)},draws=draws+${Number(score === 0.5)} where mode=${m.mode} and season=${m.season} and account=${row.account}`
        await tx`insert into competitive_history(match_id,account,mode,season,reason,before_rating,after_rating,from_tier,to_tier,k)
         values(${m.id},${row.account},${m.mode},${m.season},${reason},${row.rating},${after},${ratingTier(row.rating, games(row), s)},${ratingTier(after, games(row) + 1, s)},${k})`
        if (!closed.has(row.account))
          await unlockAchievements(tx, row.account, m.id, new Date(receipt.endedAtMs!))
      }
      await tx`update ranked_matches set phase='completed',ended_at=${new Date(receipt.endedAtMs!)},result_reason=${receipt.resultReason ?? null},departure=${receipt.kind === 'survival' ? null : (receipt.departure ?? null)} where id=${m.id}`
      await tx`delete from ranked_queue where match_id=${m.id}`
    })
  }
  async invalidate(id: string, reason: string) {
    if (!uuid(id) || !reason.trim() || reason.length > 160)
      throw new AccountError(400, 'Supply a match UUID and a reason of up to 160 characters.')
    return this.sql.begin(async (tx) => {
      const [m] = await tx`select * from ranked_matches where id=${id} for update`
      if (!m) throw new AccountError(404, 'Unknown match.')
      if (m.phase === 'void' && m.reason !== 'host-expired') return false
      if (m.phase === 'completed') {
        await tx`select id from profiles where id in (select account from competitive_history where match_id=${id}) order by id for update`
        if (m.mode === 'ranked-survival')
          await tx`update survival_awards set reversed=true where match_id=${id}`
        const rows =
          await tx`select h.*,r.rating,r.wins+r.losses+r.draws as games from competitive_history h join competitive_ratings r using(account,mode,season) where h.match_id=${id} and h.reason<>'reversal' order by h.account for update of r`
        for (const r of rows) {
          await reverseMatchXp(tx, r.account, id, this.now())
          const after = r.rating - (r.after_rating - r.before_rating),
            s = m.rules as RankedSettings
          await tx`update competitive_ratings set rating=${after},wins=wins-${Number(r.reason === 'win')},losses=losses-${Number(r.reason === 'loss')},draws=draws-${Number(r.reason === 'draw')} where account=${r.account} and mode=${r.mode} and season=${r.season}`
          await tx`insert into competitive_history(match_id,account,mode,season,reason,before_rating,after_rating,from_tier,to_tier,k) values(${id},${r.account},${r.mode},${r.season},'reversal',${r.rating},${after},${ratingTier(r.rating, r.games, s)},${ratingTier(after, r.games - 1, s)},0)`
        }
      }
      await tx`update ranked_matches set phase='void',reason=${'invalidated: ' + reason.trim()},ended_at=now() where id=${id}`
      await tx`delete from ranked_queue where match_id=${id}`
      return true
    })
  }
}
