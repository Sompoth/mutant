import {
  missionTemplates,
  dayMs,
  passTierAt,
  passTrack,
  seasonDefaults,
  xpLevel,
  type SeasonDefinition,
} from '@mutant-io/game-config'
import type { PlayerSeasonView, SeasonOverview, SeasonRewardView } from '@mutant-io/shared'
import type { TransactionSql } from 'postgres'
import { AccountError } from './contracts.js'
import { changeBalance } from './ledger.js'
import { archivedPasses } from './battle-pass.js'
import { rankedRewardsFor } from '../ranked/season-rewards.js'
import { recordInTransaction } from '../analytics/collector.js'
import {
  seasonAt,
  seasonById,
  seasonWeek,
  summary,
  utcDay,
  type SeasonDb,
} from './season-calendar.js'

/** Caller holds the profile lock. The journal, cached season totals and source receipt commit together. */
async function journal(
  tx: TransactionSql,
  account: string,
  season: string | null,
  reason: string,
  source: string,
  at: Date,
  xp: number,
  seasonal: number,
  pass: number,
) {
  // A qualifying ranked finish still counts toward the season reward after the daily XP cap.
  if (!xp && !seasonal && !pass && reason !== 'ranked-match') return
  const inserted =
    await tx`insert into xp_events(account,season,reason,source_event,idempotency_key,occurred_at,permanent,seasonal,pass)
    values(${account},${season},${reason},${source},${reason + '/' + source},${at},${xp},${seasonal},${pass}) on conflict do nothing returning entry`
  if (inserted.length && season && (seasonal || pass)) {
    if (seasonal < 0 || pass < 0)
      await tx`update player_seasons set xp=xp+${seasonal},pass_xp=pass_xp+${pass} where account=${account} and season=${season}`
    else {
      const [total] =
        await tx`insert into player_seasons(account,season,xp,pass_xp) values(${account},${season},${seasonal},${pass})
      on conflict(account,season) do update set xp=player_seasons.xp+excluded.xp,pass_xp=player_seasons.pass_xp+excluded.pass_xp returning pass_xp`
      return Number(total!.pass_xp)
    }
  }
}
export function awardXp(
  tx: TransactionSql,
  account: string,
  s: SeasonDefinition | null,
  reason: string,
  source: string,
  at: Date,
  xp: number,
) {
  const seasonal = s ? Math.floor((xp * s.rules.seasonalXpPercent) / 100) : 0
  const pass = s?.rules.battlePass.trackXp ? Math.floor((xp * s.rules.battlePass.percent) / 100) : 0
  return journal(tx, account, s?.id ?? null, reason, source, at, xp, seasonal, pass).then(
    async (total) => {
      if (!s || !pass || total === undefined) return
      // Each Battle Pass tier this award crossed, recorded once in the same transaction.
      const track = passTrack(s),
        before = passTierAt(track, total - pass),
        after = passTierAt(track, total)
      for (let tier = before + 1; tier <= after; tier++)
        await recordInTransaction(
          tx,
          {
            name: 'battle_pass_tier_unlocked',
            account,
            key: 'battle_pass_tier_unlocked/' + account + '/' + s.id + '/' + tier,
            detail: s.id,
            value: tier,
            at,
          },
          at,
        )
    },
  )
}
export async function reverseMatchXp(tx: TransactionSql, account: string, id: string, at: Date) {
  const grants =
    await tx`select * from xp_events where account=${account} and source_event=${id} and reason in ('ranked-match','survival-placement')`
  for (const g of grants)
    await journal(
      tx,
      account,
      g.season,
      'reverse-' + g.reason,
      id,
      at,
      -g.permanent,
      -g.seasonal,
      -g.pass,
    )
}
export async function rankedXp(
  tx: TransactionSql,
  account: string,
  season: SeasonDefinition,
  id: string,
  won: boolean,
  at: Date,
) {
  const rank = season.rules.ranked,
    start = utcDay(at)
  const [day] =
    await tx`select coalesce(sum(permanent),0) as used from xp_events where account=${account} and reason='ranked-match' and occurred_at>=${start}::date and occurred_at<${start}::date+1`
  const xp = Math.max(
    0,
    Math.min(rank.completionXp + (won ? rank.victoryXp : 0), rank.dailyXp - Number(day!.used)),
  )
  await awardXp(tx, account, season, 'ranked-match', id, at, xp)
}
export async function recordWeek(
  tx: TransactionSql,
  account: string,
  s: SeasonDefinition,
  at: Date,
  food: number,
  humans: number,
  objectives: number,
) {
  if (!food && !humans && !objectives) return
  await tx`insert into season_weeks(account,season,week,food,humans,objectives) values(${account},${s.id},${seasonWeek(s, at)},${food},${humans},${objectives})
    on conflict(account,season,week) do update set food=season_weeks.food+excluded.food,humans=season_weeks.humans+excluded.humans,objectives=season_weeks.objectives+excluded.objectives`
}
export async function payDaily(
  tx: TransactionSql,
  account: string,
  day: string,
  id: string,
  at: Date,
  season: SeasonDefinition | null,
  xp: number,
  coins: number,
) {
  const saved =
    await tx`insert into mission_claims(account,day,mission,xp) values(${account},${day},${id},${xp}) on conflict do nothing returning mission`
  if (!saved.length) return
  const source = day + '/' + id
  await awardXp(tx, account, season, 'mission', source, at, xp)
  await changeBalance(tx, account, 'coins', coins, 'mission', source)
}
async function playerView(
  db: SeasonDb,
  s: SeasonDefinition,
  account: string,
  at: Date,
): Promise<PlayerSeasonView> {
  const [totals, weeks, claims, ranked, dailies] = await Promise.all([
    db`select xp,pass_xp from player_seasons where account=${account} and season=${s.id}`,
    db`select week,food,humans,objectives from season_weeks where account=${account} and season=${s.id} order by week desc`,
    db`select reward from season_claims where account=${account} and season=${s.id}`,
    db`select count(*) filter(where h.reason='win')::int wins,count(*)::int games from xp_events x
      join competitive_history h on h.account=x.account and h.season=x.season and h.match_id::text=x.source_event and h.reason<>'reversal'
      join ranked_matches m on m.id=h.match_id and m.phase='completed'
      where x.account=${account} and x.season=${s.id} and x.reason='ranked-match'`,
    db`select e.day::text as "day",e.mission,e.xp,e.coins from daily_earnings e where account=${account} and season=${s.id} and not exists(select 1 from mission_claims c where (c.account,c.day,c.mission)=(e.account,e.day,e.mission)) order by day,e.mission limit 10`,
  ])
  const xp = Number(totals[0]?.xp ?? 0),
    passXp = Number(totals[0]?.pass_xp ?? 0)
  const week = seasonWeek(s, at),
    rewards: SeasonRewardView[] = []
  const claimed = new Set(claims.map((r) => r.reward)),
    open = at.getTime() >= Date.parse(s.startsAt) && at.getTime() < Date.parse(s.claimUntil)
  function reward(
    key: string,
    name: string,
    kind: SeasonRewardView['kind'],
    count: number,
    target: number,
    bonusXp: number,
    coins: number,
    allowed = true,
  ) {
    rewards.push({
      key,
      name,
      kind,
      progress: Math.min(count, target),
      target,
      xp: bonusXp,
      coins,
      claimed: claimed.has(key),
      eligible: allowed && open && count >= target && !claimed.has(key),
    })
  }
  for (const m of s.rules.milestones)
    reward('milestone/' + m.id, m.name, 'milestone', xp, m.xp, 0, m.coins)
  const seenWeeks = weeks.map((w) => w.week as number)
  if (!seenWeeks.includes(week)) seenWeeks.unshift(week)
  for (const w of seenWeeks) {
    const data = weeks.find((r) => r.week === w)
    for (const m of s.rules.weeklyMissions) {
      const count = Number(data?.[m.metric] ?? 0)
      if (w === week || count >= m.target)
        reward(
          'week/' + w + '/' + m.id,
          'Week ' + (w + 1) + ' · ' + m.name,
          'weekly',
          count,
          m.target,
          m.xp,
          m.coins,
        )
    }
  }
  for (const earned of dailies)
    reward(
      'daily/' + earned.day + '/' + earned.mission,
      earned.day +
        ' · ' +
        (missionTemplates.find((m) => m.kind === 'daily' && m.id === earned.mission)?.name ??
          earned.mission),
      'daily',
      1,
      1,
      earned.xp,
      earned.coins,
    )
  const r = s.rules.ranked,
    finished = at.getTime() >= Date.parse(s.endsAt)
  reward(
    'ranked/season',
    'Ranked finish · ' + r.rewardWins + ' wins and ' + r.rewardGames + ' matches',
    'ranked',
    Number(ranked[0]!.wins),
    r.rewardWins,
    0,
    r.rewardCoins,
    finished && Number(ranked[0]!.games) >= r.rewardGames,
  )
  const next = s.rules.milestones.find((m) => m.xp > xp)
  return {
    season: summary(s, at),
    xp,
    passXp,
    passTier: passTierAt(passTrack(s), passXp),
    nextMilestone: next ? { name: next.name, xp: next.xp } : null,
    rewards,
  }
}
export async function seasonOverview(
  tx: TransactionSql,
  at: Date,
  account?: string,
  permanentXp?: number,
): Promise<SeasonOverview> {
  const [active, future, past, grace] = await Promise.all([
    seasonAt(tx, at),
    tx`select definition from seasons where starts_at>${at} order by starts_at limit 1`,
    tx`select definition from seasons where ends_at<=${at} order by ends_at desc limit 1`,
    account
      ? tx`select definition from seasons s where ends_at<=${at} and claim_until>${at} and
      (exists(select 1 from player_seasons where account=${account} and season=s.id) or exists(select 1 from daily_earnings where account=${account} and season=s.id) or exists(select 1 from season_weeks where account=${account} and season=s.id) or exists(select 1 from competitive_ratings where account=${account} and season=s.id)) order by ends_at desc`
      : [],
  ])
  const upcoming = future[0]?.definition as SeasonDefinition | undefined,
    previous = past[0]?.definition as SeasonDefinition | undefined
  const nextMidnight = Date.parse(utcDay(at)) + dayMs
  const boundaries = [
    nextMidnight,
    ...[active, upcoming, previous].flatMap((s) =>
      s ? [s.upcomingAt, s.startsAt, s.endingAt, s.endsAt, s.claimUntil].map(Date.parse) : [],
    ),
  ]
  if (active)
    boundaries.push(Date.parse(active.startsAt) + (seasonWeek(active, at) + 1) * 7 * dayMs)
  return {
    serverTime: at.toISOString(),
    refreshAt: new Date(Math.min(...boundaries.filter((t) => t > at.getTime()))).toISOString(),
    active: active ? summary(active, at) : null,
    upcoming: upcoming ? summary(upcoming, at) : null,
    previous: previous ? summary(previous, at) : null,
    accountLevel:
      permanentXp !== undefined ? xpLevel(permanentXp, seasonDefaults.accountCurve) : null,
    current: active && account ? await playerView(tx, active, account, at) : null,
    claimableSeasons: account
      ? await Promise.all(grace.map((row) => playerView(tx, row.definition, account, at)))
      : [],
  }
}
export async function claimSeasonReward(
  tx: TransactionSql,
  account: string,
  id: string,
  key: string,
  at: Date,
) {
  const s = await seasonById(tx, id)
  if (!s) throw new AccountError(404, 'Unknown season.')
  const dailyKey = /^daily\/(\d{4}-\d\d-\d\d)\/([a-z]+)$/.exec(key)
  if (dailyKey) {
    const [, day, mission] = dailyKey
    const [entry] =
      await tx`select e.xp,e.coins,c.mission is not null claimed from daily_earnings e left join mission_claims c using(account,day,mission) where e.account=${account} and e.day::text=${day!} and e.mission=${mission!} and e.season=${id}`
    if (entry?.claimed) return
    if (!entry || at.getTime() < Date.parse(s.startsAt) || at.getTime() >= Date.parse(s.claimUntil))
      throw new AccountError(409, 'This season reward is unavailable.')
    await payDaily(tx, account, day!, mission!, at, s, entry.xp, entry.coins)
    return
  }
  const view = await playerView(tx, s, account, at),
    reward = view.rewards.find((r) => r.key === key)
  if (reward?.claimed) return
  if (!reward?.eligible) throw new AccountError(409, 'This season reward is unavailable.')
  const source = s.id + '/' + key
  const rows =
    await tx`insert into season_claims(account,season,reward,source_event,xp,coins,claimed_at) values(${account},${s.id},${key},${source},${reward.xp},${reward.coins},${at}) on conflict do nothing returning reward`
  if (!rows.length) return
  await awardXp(tx, account, s, 'season-claim', source, at, reward.xp)
  await changeBalance(tx, account, 'coins', reward.coins, 'season-claim', source)
}

export async function seasonArchive(
  tx: TransactionSql,
  account: string,
  at: Date,
  before: string | null,
): Promise<import('@mutant-io/shared').SeasonArchive> {
  if (
    before &&
    (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(before) ||
      !Number.isFinite(Date.parse(before)))
  )
    throw new AccountError(400, 'Invalid season cursor.')
  const page =
    await tx`select s.definition,p.xp,p.pass_xp from seasons s left join player_seasons p on p.season=s.id and p.account=${account}
    where s.ends_at<=${at} and (${before}::timestamptz is null or s.starts_at<${before}) and
    (p.account is not null or exists(select 1 from season_weeks w where w.season=s.id and w.account=${account}) or exists(select 1 from daily_earnings d where d.season=s.id and d.account=${account}) or exists(select 1 from competitive_ratings r where r.season=s.id and r.account=${account}))
    order by s.starts_at desc limit 6`
  const rows = page.slice(0, 5)
  if (!rows.length) return { rows: [], next: null }
  const ids = rows.map((r) => r.definition.id as string)
  const [ratings, passes, rewards] = await Promise.all([
    tx`select season,mode,rating,wins,losses,draws from competitive_ratings where account=${account} and season in ${tx(ids)} order by mode`,
    archivedPasses(tx, account, ids),
    rankedRewardsFor(tx, account, ids),
  ])
  return {
    rows: rows.map((r) => ({
      season: summary(r.definition, at),
      xp: Number(r.xp ?? 0),
      passXp: Number(r.pass_xp ?? 0),
      passTier: passTierAt(passTrack(r.definition), Number(r.pass_xp ?? 0)),
      passClaims: passes.get(r.definition.id)!.claims,
      premium: passes.get(r.definition.id)!.premium,
      rankings: ratings
        .filter((v) => v.season === r.definition.id)
        .map((v) => {
          const reward = rewards.find((w) => w.season === v.season && w.mode === v.mode)
          return {
            mode: v.mode,
            rating: v.rating,
            wins: v.wins,
            losses: v.losses,
            draws: v.draws,
            ...(reward
              ? {
                  reward: {
                    tier: reward.tier,
                    coins: reward.coins,
                    item: reward.item,
                    matches: reward.matches,
                    opponents: reward.opponents,
                  },
                }
              : {}),
          }
        }),
    })),
    next: page.length > rows.length ? rows.at(-1)!.definition.startsAt : null,
  }
}
