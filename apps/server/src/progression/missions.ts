import { createHash } from 'node:crypto'
import {
  achievements,
  dayMs,
  eventMissionTemplate,
  loginRewards,
  missionName,
  missionRules,
  missionTemplates,
  seasonalChallenges,
  tierNames,
  type AchievementMetric,
  type GameMode,
  type MissionKind,
  type MissionObjective,
  type MissionTemplate,
  type SeasonDefinition,
  type Species,
  type WorldEventKind,
} from '@mutant-io/game-config'
import type {
  AchievementView,
  LoginRewardView,
  MissionBoard,
  MissionState,
  MissionView,
} from '@mutant-io/shared'
import type { TransactionSql } from 'postgres'
import { AccountError } from './contracts.js'
import { changeBalance } from './ledger.js'
import { awardXp } from './season-progress.js'
import { seasonAt, seasonById, seasonWeek, utcDay, type SeasonDb } from './season-calendar.js'

/**
 * Schema version 14. Assignments fix each mission's terms when first persisted. Claims, login
 * rewards and achievements are append only. Achievements may also come from ranked matches.
 */
export const missionSchema = `
alter table life_receipts add column counters integer, add column event_kinds text[];
create index life_account_end on life_receipts(account,ended_at);
create table mission_assignments (
 account uuid not null references profiles, kind text not null check(kind in ('daily','weekly','seasonal','event')),
 period text not null, mission text not null, name text not null, objective text not null, difficulty text not null,
 target integer not null check(target>0), xp integer not null check(xp>=0), coins integer not null check(coins>=0),
 modes text[] not null, species text, event_kind text, starts_at timestamptz not null, ends_at timestamptz not null,
 claim_until timestamptz not null, assigned_at timestamptz not null,
 primary key(account,kind,period,mission), check(starts_at<ends_at and ends_at<=claim_until)
);
create index mission_claim_window on mission_assignments(account,claim_until);
create trigger immutable_mission_assignments before update or delete or truncate on mission_assignments
 for each statement execute function reject_ledger_change();
create table mission_rewards (
 account uuid not null, kind text not null, period text not null, mission text not null,
 xp integer not null, coins integer not null, claimed_at timestamptz not null,
 primary key(account,kind,period,mission), foreign key(account,kind,period,mission) references mission_assignments
);
create trigger immutable_mission_rewards before update or delete or truncate on mission_rewards
 for each statement execute function reject_ledger_change();
create table login_claims (
 account uuid not null references profiles, day date not null, cycle_day smallint not null check(cycle_day between 1 and 7),
 coins integer not null check(coins>=0), claimed_at timestamptz not null, primary key(account,day)
);
create trigger immutable_login_claims before update or delete or truncate on login_claims
 for each statement execute function reject_ledger_change();
alter table achievement_unlocks drop constraint achievement_unlocks_source_event_fkey, alter column source_event type text;
`

export const weekStart = (at: Date) => {
  const day = Date.parse(utcDay(at))
  return new Date(day - ((new Date(day).getUTCDay() + 6) % 7) * dayMs)
}
const iso = (t: number) => new Date(t).toISOString()

interface Window {
  kind: MissionKind
  period: string
  startsAt: number
  endsAt: number
  claimUntil: number
}
export interface Assignment extends Window {
  mission: string
  name: string
  objective: MissionObjective
  difficulty: MissionTemplate['difficulty']
  target: number
  xp: number
  coins: number
  modes: GameMode[]
  species: Species | null
  eventKind: WorldEventKind | null
}

function windows(at: Date, season: SeasonDefinition | null) {
  const day = Date.parse(utcDay(at)),
    week = weekStart(at).getTime()
  const out: Window[] = [
    {
      kind: 'daily',
      period: utcDay(at),
      startsAt: day,
      endsAt: day + dayMs,
      claimUntil: day + dayMs + missionRules.dailyClaimHours * 3600000,
    },
    {
      kind: 'weekly',
      period: utcDay(new Date(week)),
      startsAt: week,
      endsAt: week + 7 * dayMs,
      claimUntil: week + (7 + missionRules.weeklyClaimDays) * dayMs,
    },
  ]
  if (season) {
    out.push({
      kind: 'seasonal',
      period: season.id,
      startsAt: Date.parse(season.startsAt),
      endsAt: Date.parse(season.endsAt),
      claimUntil: Date.parse(season.claimUntil),
    })
    if (season.rules.featuredEvents.length)
      out.push({
        kind: 'event',
        period: utcDay(new Date(week)),
        startsAt: week,
        endsAt: week + 7 * dayMs,
        claimUntil: week + (7 + missionRules.eventClaimDays) * dayMs,
      })
  }
  return out
}

/** Stable picks: the same account and window always draw the same templates. */
function shuffle<T>(items: readonly T[], seed: string) {
  return items
    .map((item, i) => ({
      item,
      key: createHash('sha256')
        .update(seed + '/' + i)
        .digest()
        .readUInt32BE(0),
    }))
    .sort((a, b) => a.key - b.key)
    .map((entry) => entry.item)
}

function assign(
  account: string,
  w: Window,
  template: MissionTemplate,
  available: ReadonlySet<GameMode>,
  eventKind: WorldEventKind | null = null,
): Assignment {
  return {
    ...w,
    mission: template.id,
    name: missionName(template, eventKind),
    objective: template.objective,
    difficulty: template.difficulty,
    target: template.target,
    xp: template.xp,
    coins: template.coins,
    modes: template.modes.filter((m) => available.has(m)),
    species: template.species ?? null,
    eventKind,
  }
}

/**
 * Proposes the missions for every open window. Newness counts public lives that ended before the
 * window opened, so a proposal stays the same for the whole window.
 */
async function propose(
  tx: SeasonDb,
  account: string,
  at: Date,
  available: ReadonlySet<GameMode>,
  season: SeasonDefinition | null,
  kinds: ReadonlySet<MissionKind>,
) {
  const assignable = (t: MissionTemplate) => t.modes.some((m) => available.has(m))
  const out: Assignment[] = []
  for (const w of windows(at, season)) {
    if (!kinds.has(w.kind)) continue
    const seed = account + '/' + w.kind + '/' + w.period
    if (w.kind === 'daily') {
      const [lives, legacy] = await Promise.all([
        tx`select count(*)::int n from life_receipts where account=${account} and ended_at<${new Date(w.startsAt)}`,
        tx`select mission from mission_claims where account=${account} and day=${w.period}`,
      ])
      const fresh = Number(lives[0]!.n) < missionRules.newPlayerLives
      // A mission claimed through the pre-10.4 daily list keeps its claim for the rest of that day.
      const pool = shuffle(
        missionTemplates.filter(
          (t) => t.kind === 'daily' && assignable(t) && !legacy.some((row) => row.mission === t.id),
        ),
        seed,
      )
      const mix = fresh
        ? Array<MissionTemplate['difficulty']>(missionRules.dailyCount.newPlayer).fill('easy')
        : missionRules.regularMix.slice(0, missionRules.dailyCount.regular)
      const chosen: MissionTemplate[] = []
      for (const difficulty of mix) {
        const pick =
          pool.find((t) => t.difficulty === difficulty && !chosen.includes(t)) ??
          (fresh ? undefined : pool.find((t) => !chosen.includes(t)))
        if (pick) chosen.push(pick)
      }
      out.push(...chosen.map((t) => assign(account, w, t, available)))
    } else if (w.kind === 'weekly') {
      const pool = shuffle(
        missionTemplates.filter((t) => t.kind === 'weekly' && assignable(t)),
        seed,
      )
      out.push(
        ...pool.slice(0, missionRules.weeklyCount).map((t) => assign(account, w, t, available)),
      )
    } else if (w.kind === 'seasonal') {
      out.push(
        ...seasonalChallenges.filter(assignable).map((t) => assign(account, w, t, available)),
      )
    } else if (season && assignable(eventMissionTemplate)) {
      const featured = season.rules.featuredEvents
      const kind = featured[seasonWeek(season, new Date(w.startsAt)) % featured.length]!
      out.push(assign(account, w, eventMissionTemplate, available, kind))
    }
  }
  return out
}

const fromRow = (r: Record<string, unknown>): Assignment => ({
  kind: r.kind as MissionKind,
  period: String(r.period),
  mission: String(r.mission),
  name: String(r.name),
  objective: r.objective as MissionObjective,
  difficulty: r.difficulty as MissionTemplate['difficulty'],
  target: Number(r.target),
  xp: Number(r.xp),
  coins: Number(r.coins),
  modes: r.modes as GameMode[],
  species: (r.species as Species | null) ?? null,
  eventKind: (r.event_kind as WorldEventKind | null) ?? null,
  startsAt: new Date(r.starts_at as string).getTime(),
  endsAt: new Date(r.ends_at as string).getTime(),
  claimUntil: new Date(r.claim_until as string).getTime(),
})

/**
 * Current missions. With `persist`, a window without stored missions stores its proposal. Callers
 * that persist hold the profile lock, so one set is stored for each window.
 */
export async function currentMissions(
  tx: SeasonDb,
  account: string,
  at: Date,
  available: ReadonlySet<GameMode>,
  persist: boolean,
) {
  const season = await seasonAt(tx, at)
  const open = windows(at, season)
  const stored = (
    await tx`select * from mission_assignments where account=${account} and starts_at<=${at} and ends_at>${at}`
  ).map(fromRow)
  const missing = new Set(
    open
      .filter((w) => !stored.some((a) => a.kind === w.kind && a.period === w.period))
      .map((w) => w.kind),
  )
  if (!missing.size) return stored
  const proposed = await propose(tx, account, at, available, season, missing)
  if (persist && proposed.length)
    await (tx as TransactionSql)`insert into mission_assignments ${(tx as TransactionSql)(
      proposed.map((a) => ({
        account,
        kind: a.kind,
        period: a.period,
        mission: a.mission,
        name: a.name,
        objective: a.objective,
        difficulty: a.difficulty,
        target: a.target,
        xp: a.xp,
        coins: a.coins,
        modes: a.modes,
        species: a.species,
        event_kind: a.eventKind,
        starts_at: new Date(a.startsAt),
        ends_at: new Date(a.endsAt),
        claim_until: new Date(a.claimUntil),
        assigned_at: at,
      })),
    )} on conflict do nothing`
  return [...stored, ...proposed]
}

interface WindowStats {
  food: number
  absorb: number
  survive: number
  evolve: number
  abilities: number
  counters: number
  events: number
  peak: number
  species: Map<string, number>
  eventKinds: Map<string, number>
  ranked: { mode: string; win: boolean }[]
}
async function windowStats(
  tx: SeasonDb,
  account: string,
  from: number,
  to: number,
): Promise<WindowStats> {
  const start = new Date(from),
    end = new Date(to)
  const [[life], species, kinds, ranked] = await Promise.all([
    tx`select coalesce(sum(food),0)::int food,coalesce(sum(coalesce(credited_humans,humans)+bots),0)::int absorb,
      coalesce(sum(coalesce(active_seconds,seconds)),0)::int survive,count(*) filter(where cardinality(species)>0)::int evolve,
      coalesce(sum(ability_casts),0)::int abilities,coalesce(sum(counters),0)::int counters,coalesce(sum(events),0)::int events,
      coalesce(max(peak),0)::int peak from life_receipts where account=${account} and ended_at>=${start} and ended_at<${end}`,
    tx`select s,count(*)::int n from life_receipts,unnest(species) s where account=${account} and ended_at>=${start} and ended_at<${end} group by s`,
    tx`select k,count(*)::int n from life_receipts,unnest(event_kinds) k where account=${account} and ended_at>=${start} and ended_at<${end} group by k`,
    // Qualified ranked finishes. A reversed match no longer counts.
    tx`select h.mode,h.reason='win' win from xp_events x join competitive_history h on h.account=x.account and h.match_id::text=x.source_event and h.reason<>'reversal'
      where x.account=${account} and x.reason='ranked-match' and x.occurred_at>=${start} and x.occurred_at<${end}
      and not exists(select 1 from competitive_history r where r.match_id=h.match_id and r.account=h.account and r.reason='reversal')`,
  ])
  return {
    food: Number(life!.food),
    absorb: Number(life!.absorb),
    survive: Number(life!.survive),
    evolve: Number(life!.evolve),
    abilities: Number(life!.abilities),
    counters: Number(life!.counters),
    events: Number(life!.events),
    peak: Number(life!.peak),
    species: new Map(species.map((r) => [String(r.s), Number(r.n)])),
    eventKinds: new Map(kinds.map((r) => [String(r.k), Number(r.n)])),
    ranked: ranked.map((r) => ({ mode: String(r.mode), win: !!r.win })),
  }
}
export function objectiveProgress(a: Assignment, s: WindowStats) {
  const life = a.modes.includes('endless')
  switch (a.objective) {
    case 'ranked-complete':
      return s.ranked.filter((r) => a.modes.includes(r.mode as GameMode)).length
    case 'ranked-win':
      return s.ranked.filter((r) => r.win && a.modes.includes(r.mode as GameMode)).length
    case 'evolve-species':
      return life && a.species ? (s.species.get(a.species) ?? 0) : 0
    case 'evolution-paths':
      return life ? s.species.size : 0
    case 'event-kind':
      return life && a.eventKind ? (s.eventKinds.get(a.eventKind) ?? 0) : 0
    default:
      return life ? s[a.objective] : 0
  }
}

/** Progress for each assignment, reading each distinct window once. */
async function measure(tx: SeasonDb, account: string, list: Assignment[]) {
  const cache = new Map<string, Promise<WindowStats>>()
  return Promise.all(
    list.map(async (a) => {
      const key = a.startsAt + '/' + a.endsAt
      if (!cache.has(key)) cache.set(key, windowStats(tx, account, a.startsAt, a.endsAt))
      return { a, progress: objectiveProgress(a, await cache.get(key)!) }
    }),
  )
}

const missionKey = (a: Pick<Assignment, 'kind' | 'period' | 'mission'>) =>
  a.kind + '/' + a.period + '/' + a.mission

function view(a: Assignment, progress: number, claimed: boolean, at: number): MissionView {
  const done = progress >= a.target
  const state: MissionState = claimed
    ? 'claimed'
    : at >= a.claimUntil || (!done && at >= a.endsAt)
      ? 'expired'
      : done
        ? 'complete'
        : 'active'
  return {
    key: missionKey(a),
    kind: a.kind,
    period: a.period,
    mission: a.mission,
    name: a.name,
    objective: a.objective,
    difficulty: a.difficulty,
    progress: Math.min(progress, a.target),
    target: a.target,
    xp: a.xp,
    coins: a.coins,
    modes: a.modes,
    startsAt: iso(a.startsAt),
    endsAt: iso(a.endsAt),
    claimUntil: iso(a.claimUntil),
    state,
  }
}

async function claimedKeys(tx: SeasonDb, account: string, since: Date) {
  const rows =
    await tx`select kind,period,mission from mission_rewards r where account=${account} and exists(select 1 from mission_assignments a
      where (a.account,a.kind,a.period,a.mission)=(r.account,r.kind,r.period,r.mission) and a.claim_until>${since})`
  return new Set(rows.map((r) => r.kind + '/' + r.period + '/' + r.mission))
}

/** Completed missions from closed windows that are still inside their claim period. */
async function unclaimedPast(tx: SeasonDb, account: string, at: Date) {
  const rows = (
    await tx`select * from mission_assignments a where account=${account} and ends_at<=${at} and claim_until>${at}
      and not exists(select 1 from mission_rewards r where (r.account,r.kind,r.period,r.mission)=(a.account,a.kind,a.period,a.mission))
      order by ends_at desc,kind,mission limit 24`
  ).map(fromRow)
  return (await measure(tx, account, rows)).filter((m) => m.progress >= m.a.target)
}

export async function dailyMissionViews(
  tx: SeasonDb,
  account: string,
  at: Date,
  available: ReadonlySet<GameMode>,
) {
  const daily = (await currentMissions(tx, account, at, available, false)).filter(
    (a) => a.kind === 'daily',
  )
  const claimed = await claimedKeys(tx, account, at)
  return (await measure(tx, account, daily)).map((m) =>
    view(m.a, m.progress, claimed.has(missionKey(m.a)), at.getTime()),
  )
}

export async function loginView(tx: SeasonDb, account: string, at: Date): Promise<LoginRewardView> {
  const day = utcDay(at)
  const [last] =
    await tx`select day::text as day,cycle_day from login_claims where account=${account} order by day desc limit 1`
  const today = !!last && last.day >= day
  const done = !last ? 0 : today ? Number(last.cycle_day) : Number(last.cycle_day) % 7
  return {
    day,
    cycleDay: today ? done : done + 1,
    claimedToday: today,
    rewards: loginRewards.map((coins, i) => ({ day: i + 1, coins, claimed: i < done })),
    resetsAt: iso(Date.parse(day) + dayMs),
  }
}

/** One reward per server UTC day. The request carries no date, so a client clock cannot repeat it. */
export async function claimLogin(tx: TransactionSql, account: string, at: Date) {
  const day = utcDay(at)
  // A claim dated today or later, for instance after a host clock correction, closes today.
  const [existing] = await tx`select 1 from login_claims where account=${account} and day>=${day}`
  if (existing) return
  const [last] =
    await tx`select cycle_day from login_claims where account=${account} order by day desc limit 1`
  const cycle = last ? (Number(last.cycle_day) % 7) + 1 : 1,
    coins = loginRewards[cycle - 1]!
  await tx`insert into login_claims(account,day,cycle_day,coins,claimed_at) values(${account},${day},${cycle},${coins},${at})`
  await changeBalance(tx, account, 'coins', coins, 'login-reward', day)
}

/** Mission rewards count toward the season in which the window closed, while its claims are open. */
async function rewardSeason(tx: SeasonDb, a: Assignment, at: Date) {
  const s =
    a.kind === 'seasonal'
      ? await seasonById(tx, a.period)
      : await seasonAt(tx, new Date(Math.min(at.getTime(), a.endsAt - 1)))
  return s && at.getTime() < Date.parse(s.claimUntil) ? s : null
}

async function pay(tx: TransactionSql, account: string, a: Assignment, at: Date) {
  const saved =
    await tx`insert into mission_rewards(account,kind,period,mission,xp,coins,claimed_at) values(${account},${a.kind},${a.period},${a.mission},${a.xp},${a.coins},${at}) on conflict do nothing returning mission`
  if (!saved.length) return false
  const source = missionKey(a)
  await awardXp(tx, account, await rewardSeason(tx, a, at), 'mission', source, at, a.xp)
  await changeBalance(tx, account, 'coins', a.coins, 'mission', source)
  return true
}

/** Caller holds the profile lock. Repeating a claim changes nothing. */
export async function claimMission(
  tx: TransactionSql,
  account: string,
  key: string,
  at: Date,
  available: ReadonlySet<GameMode>,
) {
  await currentMissions(tx, account, at, available, true)
  const parts = /^(daily|weekly|seasonal|event)\/([A-Za-z0-9._-]{1,40})\/([a-z0-9-]{1,40})$/.exec(
    key,
  )
  if (!parts) throw new AccountError(400, 'Unknown mission.')
  const [row] =
    await tx`select * from mission_assignments where account=${account} and kind=${parts[1]!} and period=${parts[2]!} and mission=${parts[3]!}`
  if (!row) throw new AccountError(404, 'Unknown mission.')
  const a = fromRow(row)
  if (
    (
      await tx`select 1 from mission_rewards where account=${account} and kind=${a.kind} and period=${a.period} and mission=${a.mission}`
    ).length
  )
    return
  if (at.getTime() >= a.claimUntil) throw new AccountError(409, 'This mission has expired.')
  const [measured] = await measure(tx, account, [a])
  if (measured!.progress < a.target) throw new AccountError(409, 'Mission is still in progress.')
  await pay(tx, account, a, at)
}

/** Claims every completed mission in its claim period, current and past, in one transaction. */
export async function claimAllMissions(
  tx: TransactionSql,
  account: string,
  at: Date,
  available: ReadonlySet<GameMode>,
) {
  const current = await currentMissions(tx, account, at, available, true)
  const claimed = await claimedKeys(tx, account, at)
  const done = (await measure(tx, account, current)).filter(
    (m) => m.progress >= m.a.target && !claimed.has(missionKey(m.a)),
  )
  let count = 0
  for (const m of [...done, ...(await unclaimedPast(tx, account, at))])
    if (await pay(tx, account, m.a, at)) count++
  return count
}

/** Lifetime values for every achievement metric. */
async function metrics(tx: SeasonDb, account: string): Promise<Record<AchievementMetric, number>> {
  const [[life], [ranked]] = await Promise.all([
    tx`select coalesce(sum(food),0)::int food,coalesce(sum(coalesce(credited_humans,humans)+bots),0)::int absorbs,
      coalesce(sum(humans),0)::int humans,coalesce(max(seconds),0)::int "bestSeconds",coalesce(max(peak),0)::int peak,
      coalesce(max(best_multi),0)::int "bestMulti",coalesce(sum(counters),0)::int counters,coalesce(sum(events),0)::int events,
      coalesce(sum(escapes),0)::int escapes,coalesce(sum(cardinality(species)),0)::int evolutions
      from life_receipts where account=${account}`,
    tx`select count(*) filter(where h.reason='win')::int "rankedWins",coalesce(max(array_position(${tierNames as unknown as string[]}::text[],h.to_tier)),0)::int-1 "rankTier"
      from competitive_history h where h.account=${account} and h.reason<>'reversal'
      and not exists(select 1 from competitive_history r where r.match_id=h.match_id and r.account=h.account and r.reason='reversal')`,
  ])
  const m = { ...life, ...ranked } as Record<AchievementMetric, number>
  for (const key of Object.keys(m) as AchievementMetric[]) m[key] = Number(m[key])
  return m
}

/** Unlocks every achievement the account now meets. `source` is a life or match ID. */
export async function unlockAchievements(
  tx: TransactionSql,
  account: string,
  source: string,
  at: Date,
) {
  const unlocked = await tx`select achievement from achievement_unlocks where account=${account}`
  if (unlocked.length >= achievements.length) return []
  const values = await metrics(tx, account)
  const earned = achievements.filter(
    (a) => !unlocked.some((r) => r.achievement === a.id) && values[a.metric] >= a.target,
  )
  if (earned.length)
    await tx`insert into achievement_unlocks ${tx(earned.map((a) => ({ account, achievement: a.id, source_event: source, earned_at: at })))} on conflict do nothing`
  return earned.map((a) => a.id)
}

/** Version 14 dates newly defined achievements from the first qualifying receipt or match. */
export async function backfillAchievements(tx: TransactionSql) {
  const life = achievements
    .filter((a) => a.metric !== 'rankedWins' && a.metric !== 'rankTier')
    .map((a) => ({ id: a.id, metric: a.metric, target: a.target }))
  await tx`with running as (
    select account,id::text id,ended_at,sum(food) over life food,max(seconds) over life "bestSeconds",max(peak) over life peak,
      sum(humans) over life humans,sum(coalesce(credited_humans,humans)+bots) over life absorbs,sum(events) over life events,
      sum(coalesce(escapes,0)) over life escapes,max(coalesce(best_multi,0)) over life "bestMulti",
      sum(coalesce(counters,0)) over life counters,sum(cardinality(species)) over life evolutions
    from life_receipts window life as (partition by account order by ended_at,id rows unbounded preceding)
  ) insert into achievement_unlocks(account,achievement,source_event,earned_at)
    select distinct on(r.account,d.id) r.account,d.id,r.id,r.ended_at from running r
    cross join jsonb_to_recordset(${tx.json(life)}::jsonb) as d(id text,metric text,target int)
    where (to_jsonb(r)->>d.metric)::bigint>=d.target order by r.account,d.id,r.ended_at,r.id
    on conflict do nothing`
  const ranked = achievements
    .filter((a) => a.metric === 'rankedWins' || a.metric === 'rankTier')
    .map((a) => ({ id: a.id, metric: a.metric, target: a.target }))
  await tx`with running as (
    select account,match_id::text id,at,count(*) filter(where reason='win') over game "rankedWins",
      max(array_position(${tierNames as unknown as string[]}::text[],to_tier)) over game-1 "rankTier"
    from competitive_history h where reason<>'reversal'
      and not exists(select 1 from competitive_history r where r.match_id=h.match_id and r.account=h.account and r.reason='reversal')
    window game as (partition by account order by at,seq rows unbounded preceding)
  ) insert into achievement_unlocks(account,achievement,source_event,earned_at)
    select distinct on(r.account,d.id) r.account,d.id,r.id,r.at from running r
    cross join jsonb_to_recordset(${tx.json(ranked)}::jsonb) as d(id text,metric text,target int)
    where (to_jsonb(r)->>d.metric)::bigint>=d.target order by r.account,d.id,r.at,r.id
    on conflict do nothing`
}

export async function achievementViews(tx: SeasonDb, account: string): Promise<AchievementView[]> {
  const [values, rows] = await Promise.all([
    metrics(tx, account),
    tx`select achievement,earned_at from achievement_unlocks where account=${account}`,
  ])
  return achievements.map((a) => {
    const row = rows.find((r) => r.achievement === a.id)
    const hidden = !!a.hidden && !row
    return {
      id: a.id,
      category: a.category,
      name: hidden ? 'Hidden achievement' : a.name,
      description: hidden ? 'Keep playing to reveal this achievement.' : a.description,
      hidden: !!a.hidden,
      progress: hidden ? 0 : Math.min(Math.max(values[a.metric], 0), a.target),
      target: hidden ? 1 : a.target,
      earnedAt: row ? new Date(row.earned_at).toISOString() : null,
    }
  })
}

export async function missionBoard(
  tx: TransactionSql,
  account: string,
  at: Date,
  available: ReadonlySet<GameMode>,
): Promise<MissionBoard> {
  const current = await currentMissions(tx, account, at, available, true)
  const [measured, claimed, past, login, achieved] = await Promise.all([
    measure(tx, account, current),
    claimedKeys(tx, account, at),
    unclaimedPast(tx, account, at),
    loginView(tx, account, at),
    achievementViews(tx, account),
  ])
  const views = measured.map((m) =>
    view(m.a, m.progress, claimed.has(missionKey(m.a)), at.getTime()),
  )
  const order = { easy: 0, normal: 1, hard: 2 }
  const of = (kind: MissionKind) =>
    views
      .filter((v) => v.kind === kind)
      .sort((x, y) => order[x.difficulty] - order[y.difficulty] || x.key.localeCompare(y.key))
  return {
    serverTime: at.toISOString(),
    dailyResetsAt: iso(Date.parse(utcDay(at)) + dayMs),
    weeklyResetsAt: iso(weekStart(at).getTime() + 7 * dayMs),
    daily: of('daily'),
    weekly: of('weekly'),
    seasonal: of('seasonal'),
    event: of('event'),
    unclaimed: past.map((m) => view(m.a, m.progress, false, at.getTime())),
    login,
    achievements: achieved,
  }
}

/** What a room needs to announce completions during a life without writing to the database. */
export interface MissionBaseline {
  name: string
  objective: MissionObjective
  remaining: number
  species: Species | null
  eventKind: WorldEventKind | null
  /** Species already counted toward an evolution-paths mission in this window. */
  seen: Species[]
}
export async function missionBaseline(
  tx: SeasonDb,
  account: string,
  at: Date,
  available: ReadonlySet<GameMode>,
): Promise<MissionBaseline[]> {
  const current = (await currentMissions(tx, account, at, available, false)).filter((a) =>
    a.modes.includes('endless'),
  )
  const claimed = await claimedKeys(tx, account, at)
  const out: MissionBaseline[] = []
  const cache = new Map<string, Promise<WindowStats>>()
  for (const a of current) {
    if (claimed.has(missionKey(a))) continue
    const key = a.startsAt + '/' + a.endsAt
    if (!cache.has(key)) cache.set(key, windowStats(tx, account, a.startsAt, a.endsAt))
    const stats = await cache.get(key)!
    const progress = objectiveProgress(a, stats)
    if (progress >= a.target) continue
    out.push({
      name: a.name,
      objective: a.objective,
      // A one-life objective needs the whole target within the new life.
      remaining: a.objective === 'peak' ? a.target : a.target - progress,
      species: a.species,
      eventKind: a.eventKind,
      seen: a.objective === 'evolution-paths' ? ([...stats.species.keys()] as Species[]) : [],
    })
  }
  return out
}
