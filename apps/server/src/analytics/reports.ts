import type { Sql, TransactionSql } from 'postgres'
import { passTierAt, passTrack, type SeasonDefinition } from '@mutant-io/game-config'
import { playtestMask, type AnalyticsReport, type PaymentReportMode } from '@mutant-io/shared'
import { AccountError } from '../progression/contracts.js'
import { commerceReport } from './commerce.js'

export type ReportCohort = 'player' | 'internal'
export interface ReportRange {
  from: string
  to: string
  cohort: ReportCohort
  /** Which payment records the commerce section reads. Sandbox payments are never revenue. */
  payments: PaymentReportMode
}
const dayPattern = /^\d{4}-\d\d-\d\d$/
const dayMs = 86_400_000
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10)
const rate = (n: number, d: number) => (d > 0 ? Number((n / d).toFixed(4)) : null)
const num = (v: unknown) => Number(v ?? 0)
const nullable = (v: unknown) =>
  v === null || v === undefined ? null : Number(Number(v).toFixed(1))

/** Validates a dashboard range: UTC days, at most 400 days, ending no later than today. */
export function reportRange(query: URLSearchParams, now: Date): ReportRange {
  const today = isoDay(now.getTime())
  const to = query.get('to') ?? today
  const from = query.get('from') ?? isoDay(Date.parse(to) - 29 * dayMs)
  const cohort = query.get('cohort') ?? 'player'
  const payments = query.get('payments') ?? 'live'
  if (
    !dayPattern.test(from) ||
    !dayPattern.test(to) ||
    !Number.isFinite(Date.parse(from)) ||
    !Number.isFinite(Date.parse(to)) ||
    from > to ||
    to > today ||
    Date.parse(to) - Date.parse(from) > 400 * dayMs ||
    (cohort !== 'player' && cohort !== 'internal') ||
    (payments !== 'live' && payments !== 'sandbox')
  )
    throw new AccountError(
      400,
      'Choose a UTC date range of up to 400 days ending today or earlier.',
    )
  return { from, to, cohort, payments }
}

/**
 * Each account maps to one person. A guest who later signed in to an existing account counts as
 * that account. Closed accounts, opted-out accounts and the other cohort are excluded throughout.
 * Bots and sandbox play never have accounts, so they never appear.
 */
export function people(db: TransactionSql, cohort: ReportCohort) {
  return db`select p.id account, o.id person from profiles p
    left join analytics_aliases a on a.guest=p.id
    join profiles o on o.id=coalesce(a.account,p.id)
    where o.closed_at is null and not o.analytics_opt_out and o.analytics_cohort=${cohort}`
}

export async function analyticsReport(
  sql: Sql,
  r: ReportRange,
  now: Date,
  queue: AnalyticsReport['server']['analyticsQueue'],
  environment: AnalyticsReport['range']['environment'],
): Promise<AnalyticsReport> {
  const today = isoDay(now.getTime())
  const lastComplete = r.to < today ? r.to : isoDay(Date.parse(today) - dayMs)
  const from = r.from,
    to = r.to,
    end = isoDay(Date.parse(to) + dayMs)
  return sql.begin('isolation level repeatable read read only', async (db) => {
    const P = () => people(db, r.cohort)
    const [recorded] = await db`with x as (${P()})
      select count(*)::int n from analytics_events e join x on x.account=e.account where e.day between ${from} and ${to}`

    // Activity. A person's first day is the creation day of their earliest account.
    const created = () => db`select x.person, min((p.created_at at time zone 'UTC')::date) as day
      from (${P()}) x join profiles p on p.id=x.account group by x.person`
    const days = await db`with c as (${created()}),
      act as (select distinct x.person, e.day from analytics_events e join (${P()}) x on x.account=e.account
        where e.name='active_day' and e.day between ${from} and ${to})
      select to_char(a.day,'YYYY-MM-DD') as day, count(*)::int active,
        (count(*) filter (where c.day=a.day))::int as new, (count(*) filter (where c.day<a.day))::int as returning
      from act a join c using(person) group by a.day order by a.day`
    const windowActive = async (span: number) => {
      const start = isoDay(Date.parse(lastComplete) - (span - 1) * dayMs)
      const [w] =
        await db`select count(distinct x.person)::int n from analytics_events e join (${P()}) x on x.account=e.account
        where e.name='active_day' and e.day between ${start} and ${lastComplete}`
      return num(w?.n)
    }
    const hasActivity = days.length > 0
    const [totals] = await db`with c as (${created()}),
      act as (select distinct x.person, e.day from analytics_events e join (${P()}) x on x.account=e.account
        where e.name='active_day' and e.day between ${from} and ${to})
      select (count(distinct a.person) filter (where c.day between ${from} and ${to}))::int as new,
        (count(distinct a.person) filter (where c.day<a.day))::int as returning
      from act a join c using(person)`

    // Cohort retention. Day N counts a person active exactly N UTC days after their first day.
    const [start] =
      await db`select to_char(min(day),'YYYY-MM-DD') as day from analytics_events where name='active_day'`
    const cohorts = start?.day
      ? await db`with c as (${created()}),
          act as (select distinct x.person, e.day from analytics_events e join (${P()}) x on x.account=e.account where e.name='active_day')
          select to_char(c.day,'YYYY-MM-DD') as day, count(*)::int size,
            (count(*) filter (where exists(select 1 from act a where a.person=c.person and a.day=c.day+1)))::int d1,
            (count(*) filter (where exists(select 1 from act a where a.person=c.person and a.day=c.day+7)))::int d7,
            (count(*) filter (where exists(select 1 from act a where a.person=c.person and a.day=c.day+30)))::int d30
          from c where c.day between ${from > start.day ? from : start.day} and ${to}
            and exists(select 1 from act a where a.person=c.person and a.day=c.day)
          group by c.day order by c.day`
      : []
    const matured = (day: string, n: number) => isoDay(Date.parse(day) + n * dayMs) <= lastComplete
    const overall = (key: 'd1' | 'd7' | 'd30', n: number) => {
      const eligible = cohorts.filter((c) => matured(c.day, n))
      const retained = eligible.reduce((s, c) => s + num(c[key]), 0),
        size = eligible.reduce((s, c) => s + num(c.size), 0)
      return { retained, eligible: size, rate: rate(retained, size) }
    }

    // Gameplay sessions: from a first seat in a room to the final departure.
    const sessionDays = await db`select to_char(e.day,'YYYY-MM-DD') as day, count(*)::int sessions,
        percentile_cont(0.5) within group (order by e.value) median, avg(e.value) mean
      from analytics_events e join (${P()}) x on x.account=e.account
      where e.name='session_completed' and e.day between ${from} and ${to} group by e.day order by e.day`
    const [session] =
      await db`select count(*)::int n, percentile_cont(0.5) within group (order by e.value) median, avg(e.value) mean
      from analytics_events e join (${P()}) x on x.account=e.account where e.name='session_completed' and e.day between ${from} and ${to}`

    // New players in the range and the first milestones they reached at any later time.
    const steps = [
      'first_game_joined',
      'first_food',
      'first_absorb',
      'first_split',
      'first_evolution',
      'first_death',
      'respawn',
      'account_registered',
    ]
    const funnelRows = await db`with c as (${created()}), x as (${P()}),
      newcomers as (select person from c where c.day between ${from} and ${to}
        and exists(select 1 from analytics_events e join x on x.account=e.account where x.person=c.person and e.name='active_day'))
      select s.name, (select count(*) from newcomers n where exists(select 1 from analytics_events e join x on x.account=e.account
        where x.person=n.person and e.name=s.name))::int players
      from unnest(${steps}::text[]) s(name)`
    const [newcomers] = await db`with c as (${created()}), x as (${P()})
      select count(*)::int n from c where c.day between ${from} and ${to}
        and exists(select 1 from analytics_events e join x on x.account=e.account where x.person=c.person and e.name='active_day')`
    const [registration] = await db`with c as (${created()}), x as (${P()})
      select count(*)::int guests, (count(*) filter (where exists(select 1 from identities i where i.account=c.person)
        or exists(select 1 from analytics_events e join x on x.account=e.account where x.person=c.person and e.name='account_registered')))::int registered
      from c where c.day between ${from} and ${to}
        and exists(select 1 from analytics_events e join x on x.account=e.account where x.person=c.person and e.name='guest_session_created')`
    const [firstMatch] = await db`with c as (${created()}), x as (${P()}),
      joined as (select distinct x.person from analytics_events e join x on x.account=e.account
        join c on c.person=x.person where e.name='first_game_joined' and c.day between ${from} and ${to})
      select count(*)::int joined, (count(*) filter (where exists(select 1 from analytics_events e join x on x.account=e.account
        where x.person=j.person and e.name='life_completed')))::int completed from joined j`
    const [respawn] =
      await db`select (count(*) filter (where e.name='life_completed' and e.detail='absorbed'))::int deaths,
        (count(*) filter (where e.name='respawn'))::int respawns
      from analytics_events e join (${P()}) x on x.account=e.account where e.day between ${from} and ${to}`

    // Ranked. Completed results come from the authoritative competitive history.
    const [ranked] = await db`with x as (${P()})
      select (count(distinct x.person) filter (where e.name='active_day'))::int active,
        (count(distinct x.person) filter (where e.name='ranked_queue_entered'))::int participants,
        (count(*) filter (where e.name='ranked_queue_entered'))::int entered,
        (count(*) filter (where e.name='ranked_match_found'))::int found,
        (count(*) filter (where e.name='ranked_queue_left' and e.detail='queued'))::int left_queue,
        (count(*) filter (where e.name='ranked_queue_left' and e.detail='declined'))::int declined
      from analytics_events e join x on x.account=e.account where e.day between ${from} and ${to}`
    const [wait] = await db`with x as (${P()})
      select percentile_cont(0.5) within group (order by extract(epoch from f.at-q.at)) median
      from analytics_events f join x on x.account=f.account
      cross join lateral (select q.at from analytics_events q where q.account=f.account and q.name='ranked_queue_entered'
        and q.at<=f.at order by q.at desc limit 1) q
      where f.name='ranked_match_found' and f.day between ${from} and ${to}`
    const rankedModes = await db`with x as (${P()})
      select h.mode, count(distinct h.match_id)::int matches from competitive_history h join x on x.account=h.account
      where h.reason in ('win','loss','draw') and h.at>=${from}::date and h.at<${end}::date
        and not exists(select 1 from competitive_history v where v.match_id=h.match_id and v.account=h.account and v.reason='reversal')
      group by h.mode order by matches desc`

    const modes =
      await db`select e.mode, count(*)::int sessions, count(distinct x.person)::int players, coalesce(sum(e.value),0)::bigint seconds
      from analytics_events e join (${P()}) x on x.account=e.account
      where e.name='session_completed' and e.day between ${from} and ${to} group by e.mode order by sessions desc`

    // Missions assigned in the range. Complete means claimed, or announced by a room inside the window.
    const [missions] = await db`with x as (${P()})
      select count(*)::int assigned,
        (count(*) filter (where r.account is not null or exists(select 1 from analytics_events e where e.account=a.account
          and e.name='mission_completed' and e.detail=a.name and e.at>=a.starts_at and e.at<a.ends_at)))::int completed,
        (count(*) filter (where r.account is not null))::int claimed
      from mission_assignments a join x on x.account=a.account
      left join mission_rewards r on r.account=a.account and r.kind=a.kind and r.period=a.period and r.mission=a.mission
      where a.starts_at>=${from}::date and a.starts_at<${end}::date`
    const [missionViews] =
      await db`select count(distinct x.person)::int n from analytics_events e join (${P()}) x on x.account=e.account
      where e.name='mission_viewed' and e.day between ${from} and ${to}`

    // Battle Pass for the season live at the end of the range.
    const [season] =
      await db`select definition from seasons where starts_at<${end}::date and ends_at>${to}::date order by starts_at desc limit 1`
    const [pass] = await db`with x as (${P()})
      select (count(distinct x.person) filter (where e.name='active_day'))::int active,
        (count(distinct x.person) filter (where e.name='battle_pass_viewed'))::int viewers,
        (count(distinct x.person) filter (where e.name='battle_pass_tier_unlocked'))::int unlockers,
        (count(distinct x.person) filter (where e.name in ('battle_pass_viewed','battle_pass_tier_unlocked')))::int engaged
      from analytics_events e join x on x.account=e.account where e.day between ${from} and ${to}`
    const tierCounts = new Map<number, number>()
    if (season) {
      const def = season.definition as SeasonDefinition
      const track = passTrack(def)
      const rows = await db`with x as (${P()})
        select x.person, max(s.pass_xp)::bigint xp from player_seasons s join x on x.account=s.account
        where s.season=${def.id} group by x.person`
      for (const row of rows) {
        const tier = passTierAt(track, num(row.xp))
        tierCounts.set(tier, (tierCounts.get(tier) ?? 0) + 1)
      }
    }

    // Shop. Views and previews are browser reports. Purchases are the authoritative records.
    const [shop] = await db`with x as (${P()}),
      viewers as (select distinct x.person from analytics_events e join x on x.account=e.account where e.name='shop_viewed' and e.day between ${from} and ${to}),
      buyers as (select distinct x.person from cosmetic_purchases c join x on x.account=c.account where c.purchased_at>=${from}::date and c.purchased_at<${end}::date)
      select (select count(*) from viewers)::int viewers, (select count(*) from buyers)::int buyers,
        (select count(*) from viewers v join buyers b using(person))::int converted,
        (select count(distinct x.person) from analytics_events e join x on x.account=e.account where e.name='cosmetic_previewed' and e.day between ${from} and ${to})::int previewers`
    const purchases = await db`select c.item, count(*)::int purchases,
        coalesce(sum(c.price) filter (where c.currency='coins'),0)::int coins, coalesce(sum(c.price) filter (where c.currency='crystals'),0)::int crystals
      from cosmetic_purchases c join (${P()}) x on x.account=c.account
      where c.purchased_at>=${from}::date and c.purchased_at<${end}::date group by c.item order by purchases desc, c.item limit 50`
    const equipped =
      await db`select q.item, count(distinct x.person)::int players from equipment q join (${P()}) x on x.account=q.account
      group by q.item order by players desc, q.item limit 50`

    // Economy: every ledger entry in the range, by currency and reason.
    const flows =
      await db`select l.currency, l.reason, coalesce(sum(l.amount) filter (where l.amount>0),0)::bigint credits,
        coalesce(-sum(l.amount) filter (where l.amount<0),0)::bigint debits, count(*)::int entries
      from currency_ledger l join (${P()}) x on x.account=l.account
      where l.recorded_at>=${from}::date and l.recorded_at<${end}::date group by l.currency, l.reason order by l.currency, credits desc, debits desc`
    const balances =
      await db`with x as (select distinct person from (${P()}) y), b as (select p.coins, p.crystals from profiles p join x on x.person=p.id)
      select 'coins' currency, coalesce(sum(coins),0)::bigint total, (count(*) filter (where coins>0))::int holders,
        percentile_cont(0.5) within group (order by coins) filter (where coins>0) median from b
      union all select 'crystals', coalesce(sum(crystals),0)::bigint, (count(*) filter (where crystals>0))::int,
        percentile_cont(0.5) within group (order by crystals) filter (where crystals>0) from b`

    const commerce = await commerceReport(db, r.cohort, r.payments, from, to, end, now)

    const samples =
      await db`select at, rooms, players, tick_p95, snapshot_p95, loop_p95, rss_mib from analytics_server_samples
      where at>=${from}::date and at<${end}::date order by at`

    // The anonymous visit funnel keeps 30 days and has no account. Internal visits are automation.
    const [visits] =
      await db`select count(*)::int visits, (count(*) filter (where seen & ${playtestMask('returning')} <> 0))::int as returning
      from playtest_visits where day between ${from} and ${to} and cohort=${r.cohort === 'player' ? 'public' : 'internal'}`

    const funnelCount = (name: string) => num(funnelRows.find((f) => f.name === name)?.players)
    return {
      range: { from, to, cohort: r.cohort, lastCompleteDay: lastComplete, environment },
      generatedAt: now.toISOString(),
      recordedEvents: num(recorded?.n),
      active: {
        days: days.map((d) => ({
          day: d.day,
          active: d.active,
          new: d.new,
          returning: d.returning,
        })),
        dau: hasActivity ? num(days.find((d) => d.day === lastComplete)?.active) : null,
        wau: hasActivity ? await windowActive(7) : null,
        mau: hasActivity ? await windowActive(30) : null,
        newPlayers: num(totals?.new),
        returningPlayers: num(totals?.returning),
      },
      retention: {
        cohorts: cohorts.map((c) => ({
          day: c.day,
          size: c.size,
          d1: matured(c.day, 1) ? c.d1 : null,
          d7: matured(c.day, 7) ? c.d7 : null,
          d30: matured(c.day, 30) ? c.d30 : null,
        })),
        overall: { d1: overall('d1', 1), d7: overall('d7', 7), d30: overall('d30', 30) },
      },
      sessions: {
        days: sessionDays.map((d) => ({
          day: d.day,
          sessions: d.sessions,
          medianSeconds: nullable(d.median),
          meanSeconds: nullable(d.mean),
        })),
        count: num(session?.n),
        meanSeconds: nullable(session?.mean),
        medianSeconds: nullable(session?.median),
      },
      funnel: [
        { step: 'new_player', players: num(newcomers?.n) },
        ...steps.map((s) => ({ step: s, players: funnelCount(s) })),
      ],
      registration: {
        guests: num(registration?.guests),
        registered: num(registration?.registered),
        rate: rate(num(registration?.registered), num(registration?.guests)),
      },
      firstMatch: {
        joined: num(firstMatch?.joined),
        completed: num(firstMatch?.completed),
        rate: rate(num(firstMatch?.completed), num(firstMatch?.joined)),
      },
      respawn: {
        deaths: num(respawn?.deaths),
        respawns: num(respawn?.respawns),
        rate: rate(num(respawn?.respawns), num(respawn?.deaths)),
      },
      ranked: {
        active: num(ranked?.active),
        participants: num(ranked?.participants),
        participation: rate(num(ranked?.participants), num(ranked?.active)),
        entered: num(ranked?.entered),
        found: num(ranked?.found),
        left: num(ranked?.left_queue),
        declined: num(ranked?.declined),
        abandonment: rate(num(ranked?.left_queue), num(ranked?.entered)),
        completed: rankedModes.reduce((s, m) => s + num(m.matches), 0),
        medianWaitSeconds: nullable(wait?.median),
        modes: rankedModes.map((m) => ({ mode: m.mode, matches: m.matches })),
      },
      modes: modes.map((m) => ({
        mode: m.mode ?? 'unknown',
        sessions: m.sessions,
        players: m.players,
        seconds: num(m.seconds),
      })),
      missions: {
        assigned: num(missions?.assigned),
        completed: num(missions?.completed),
        claimed: num(missions?.claimed),
        completionRate: rate(num(missions?.completed), num(missions?.assigned)),
        claimRate: rate(num(missions?.claimed), num(missions?.assigned)),
        viewers: num(missionViews?.n),
      },
      battlePass: {
        season: season ? (season.definition as SeasonDefinition).id : null,
        active: num(pass?.active),
        viewers: num(pass?.viewers),
        unlockers: num(pass?.unlockers),
        engagement: rate(num(pass?.engaged), num(pass?.active)),
        tiers: [...tierCounts]
          .sort((a, b) => a[0] - b[0])
          .map(([tier, players]) => ({ tier, players })),
      },
      shop: {
        viewers: num(shop?.viewers),
        buyers: num(shop?.buyers),
        conversion: rate(num(shop?.converted), num(shop?.viewers)),
        previewers: num(shop?.previewers),
        purchases: purchases.map((p) => ({
          item: p.item,
          purchases: p.purchases,
          coins: p.coins,
          crystals: p.crystals,
        })),
        equipped: equipped.map((q) => ({ item: q.item, players: q.players })),
      },
      commerce,
      economy: {
        flows: flows.map((f) => ({
          currency: f.currency,
          reason: f.reason,
          credits: num(f.credits),
          debits: num(f.debits),
          entries: f.entries,
        })),
        balances: balances.map((b) => ({
          currency: b.currency,
          total: num(b.total),
          holders: b.holders,
          median: nullable(b.median),
        })),
      },
      server: {
        samples: samples.map((s) => ({
          at: new Date(s.at).toISOString(),
          rooms: s.rooms,
          players: s.players,
          tickP95Ms: nullable(s.tick_p95),
          snapshotP95Ms: nullable(s.snapshot_p95),
          loopP95Ms: nullable(s.loop_p95),
          rssMiB: s.rss_mib,
        })),
        analyticsQueue: queue,
      },
      landing: num(visits?.visits)
        ? { visits: num(visits?.visits), returning: num(visits?.returning), consented: true }
        : null,
    }
  })
}

/** CSV for one section. Cells are numbers or fixed identifiers, quoted when needed. */
export function reportCsv(report: AnalyticsReport, section: string): string {
  const table = (header: string[], rows: unknown[][]) =>
    [header, ...rows]
      .map((r) =>
        r
          .map((v) => {
            const s = v === null || v === undefined ? '' : String(v)
            // Neutralize spreadsheet formulas and quote separators.
            const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d/.test(s) ? "'" + s : s
            return /[",\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe
          })
          .join(','),
      )
      .join('\n') + '\n'
  switch (section) {
    case 'active':
      return table(
        ['day', 'active', 'new', 'returning'],
        report.active.days.map((d) => [d.day, d.active, d.new, d.returning]),
      )
    case 'retention':
      return table(
        ['cohort_day', 'size', 'd1_retained', 'd7_retained', 'd30_retained'],
        report.retention.cohorts.map((c) => [c.day, c.size, c.d1, c.d7, c.d30]),
      )
    case 'sessions':
      return table(
        ['day', 'sessions', 'median_seconds', 'mean_seconds'],
        report.sessions.days.map((d) => [d.day, d.sessions, d.medianSeconds, d.meanSeconds]),
      )
    case 'funnel':
      return table(
        ['step', 'players'],
        report.funnel.map((f) => [f.step, f.players]),
      )
    case 'ranked':
      return table(
        ['mode', 'completed_matches'],
        report.ranked.modes.map((m) => [m.mode, m.matches]),
      )
    case 'modes':
      return table(
        ['mode', 'sessions', 'players', 'seconds'],
        report.modes.map((m) => [m.mode, m.sessions, m.players, m.seconds]),
      )
    case 'missions':
      return table(
        ['assigned', 'completed', 'claimed', 'viewers'],
        [
          [
            report.missions.assigned,
            report.missions.completed,
            report.missions.claimed,
            report.missions.viewers,
          ],
        ],
      )
    case 'battle-pass':
      return table(
        ['tier', 'players'],
        report.battlePass.tiers.map((t) => [t.tier, t.players]),
      )
    case 'shop':
      return table(
        ['item', 'purchases', 'coins', 'crystals'],
        report.shop.purchases.map((p) => [p.item, p.purchases, p.coins, p.crystals]),
      )
    case 'commerce': {
      const c = report.commerce
      // One row per product, then a totals row; amounts are minor units, tax excluded.
      return table(
        [
          'payment_mode',
          'currency',
          'product',
          'payments',
          'payers',
          'gross_minor',
          'refunded_and_lost_minor',
          'net_minor',
        ],
        [
          ...c.products.map((p) => [
            c.mode,
            c.currency,
            p.product,
            p.payments,
            p.payers,
            p.grossMinor,
            p.refundedMinor,
            p.netMinor,
          ]),
          [
            c.mode,
            c.currency,
            'all',
            c.payments,
            c.payers,
            c.grossMinor,
            c.refundedMinor + c.chargebackMinor,
            c.netMinor,
          ],
        ],
      )
    }
    case 'economy':
      return table(
        ['currency', 'reason', 'credits', 'debits', 'entries'],
        report.economy.flows.map((f) => [f.currency, f.reason, f.credits, f.debits, f.entries]),
      )
    case 'server':
      return table(
        ['at', 'rooms', 'players', 'tick_p95_ms', 'snapshot_p95_ms', 'loop_p95_ms', 'rss_mib'],
        report.server.samples.map((s) => [
          s.at,
          s.rooms,
          s.players,
          s.tickP95Ms,
          s.snapshotP95Ms,
          s.loopP95Ms,
          s.rssMiB,
        ]),
      )
    default:
      throw new AccountError(404, 'Unknown report section.')
  }
}
