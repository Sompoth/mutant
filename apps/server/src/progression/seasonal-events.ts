import type { TransactionSql } from 'postgres'
import {
  cosmeticsById,
  dayMs,
  earnedDesigns,
  rankedMetrics,
  seasonDefaults,
  seasonalEventLimits as limits,
  seasonalEventTemplates,
  seasonalMetrics,
  seasonalThemes,
  worldEventKinds,
  xpLevel,
  type GameMode,
  type SeasonalArenaRules,
  type SeasonalEventDefinition,
  type SeasonalMetric,
  type SeasonalTheme,
} from '@mutant-io/game-config'
import type {
  SeasonalEventBoard,
  SeasonalEventSummary,
  SeasonalEventView,
  SeasonalObjectiveView,
} from '@mutant-io/shared'
import { AccountError } from './contracts.js'
import { changeBalance } from './ledger.js'
import { seasonAt, type SeasonDb } from './season-calendar.js'
import { awardXp } from './season-progress.js'

/**
 * Schema version 16 (with the ranked season tables). Event definitions are immutable once
 * scheduled. Claims are append-only, one per account, event and reward. Life receipts gain the
 * host counters that event objectives read.
 */
export const seasonalEventSchema = `
create table seasonal_events (
 id text primary key check(id ~ '^[a-z0-9][a-z0-9-]{1,39}$'), starts_at timestamptz not null,
 ends_at timestamptz not null, definition jsonb not null, check(starts_at<ends_at)
);
create index seasonal_event_window on seasonal_events(ends_at,starts_at);
create trigger immutable_seasonal_events before update or delete or truncate on seasonal_events
 for each statement execute function reject_ledger_change();
create table seasonal_event_claims (
 account uuid not null references profiles, event text not null references seasonal_events, reward text not null,
 xp integer not null check(xp>=0), coins integer not null check(coins>=0), items text[] not null,
 claimed_at timestamptz not null, primary key(account,event,reward)
);
create trigger immutable_seasonal_event_claims before update or delete or truncate on seasonal_event_claims
 for each statement execute function reject_ledger_change();
alter table life_receipts add column gold integer, add column boss_hits integer, add column void_seconds integer;
`

const id = /^[a-z0-9][a-z0-9-]{1,39}$/
const iso = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/
const nat = (v: unknown, min: number, max: number) =>
  Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max
const text = (v: unknown, max: number) =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= max
const knownModes: readonly GameMode[] = [
  'endless',
  'ranked-duel',
  'ranked-survival',
  'duo-battle',
  'team-wars',
]
const rankedModes = knownModes.filter((m) => m !== 'endless')

/** Every field is checked, so a JSON file can schedule an event without a rebuild. */
export function validSeasonalEvent(e: SeasonalEventDefinition): string | null {
  if (!e || typeof e !== 'object') return 'An event definition must be an object.'
  if (!id.test(e.id)) return 'The ID must be 2–40 lowercase letters, digits or hyphens.'
  if (!text(e.name, 40) || !text(e.description, 200) || !text(e.announcement, 160))
    return 'Name, description and announcement are required.'
  if (!seasonalThemes.includes(e.theme)) return 'Unknown theme.'
  if (!iso.test(e.startsAt) || !iso.test(e.endsAt)) return 'Dates must be UTC and end in Z.'
  const span = Date.parse(e.endsAt) - Date.parse(e.startsAt)
  if (!(span > 0) || span > limits.maximumDays * dayMs)
    return 'An event lasts up to ' + limits.maximumDays + ' days.'
  if (
    !Array.isArray(e.modes) ||
    !e.modes.length ||
    new Set(e.modes).size !== e.modes.length ||
    e.modes.some((m) => !knownModes.includes(m))
  )
    return 'List one or more supported modes.'
  const endless = e.modes.includes('endless'),
    ranked = e.modes.some((m) => (rankedModes as readonly GameMode[]).includes(m))
  if (endless && ranked) return 'An event covers either public Endless or ranked modes.'
  if (
    !e.eligibility ||
    !nat(e.eligibility.minimumLevel, 1, 500) ||
    typeof e.eligibility.verifiedAccount !== 'boolean'
  )
    return 'Eligibility needs a minimum level and a verified-account flag.'
  if (ranked && !e.eligibility.verifiedAccount) return 'Ranked events require verified accounts.'
  if (e.arena !== undefined) {
    // Ranked fairness: arena modifiers exist only in public Endless.
    if (!endless) return 'Arena modifiers apply only to public Endless.'
    const a = e.arena
    if (
      !Array.isArray(a.featured) ||
      !a.featured.length ||
      a.featured.length > worldEventKinds.length ||
      new Set(a.featured).size !== a.featured.length ||
      a.featured.some((k) => !worldEventKinds.includes(k)) ||
      typeof a.intervalScale !== 'number' ||
      !(a.intervalScale >= 0.5 && a.intervalScale <= 2) ||
      (a.voidMotes !== undefined && typeof a.voidMotes !== 'boolean') ||
      (a.voidMotes && !a.featured.includes('black-hole'))
    )
      return 'Arena rules need featured event kinds and an interval scale from 0.5 to 2.'
  }
  const objectives = e.objectives
  if (
    !Array.isArray(objectives) ||
    !objectives.length ||
    objectives.length > limits.maximumObjectives ||
    new Set(objectives.map((o) => o.id)).size !== objectives.length
  )
    return 'List one to ' + limits.maximumObjectives + ' objectives with unique IDs.'
  for (const o of objectives) {
    if (
      !id.test(o.id) ||
      o.id === 'completion' ||
      !text(o.name, 80) ||
      !seasonalMetrics.includes(o.metric) ||
      !nat(o.target, 1, 100_000) ||
      !nat(o.xp, 0, limits.maximumXp) ||
      !nat(o.coins, 0, limits.maximumCoins)
    )
      return 'Objective ' + String(o?.id) + ' is invalid.'
    if (
      (o.metric === 'event') !== (o.kind !== undefined) ||
      (o.kind && !worldEventKinds.includes(o.kind))
    )
      return 'Only event objectives name an arena event kind.'
    if (rankedMetrics.includes(o.metric) ? !ranked : !endless)
      return 'Objective ' + o.id + ' does not match the event modes.'
  }
  const c = e.completion
  if (
    !c ||
    !nat(c.required, 1, objectives.length) ||
    !nat(c.xp, 0, limits.maximumXp) ||
    !nat(c.coins, 0, limits.maximumCoins) ||
    !Array.isArray(c.items) ||
    c.items.some((i) => !earnedDesigns.some((d) => d.id === i && d.source === 'event'))
  )
    return 'Completion needs a required count, rewards and earned event designs.'
  if (
    !Array.isArray(e.cosmetics) ||
    e.cosmetics.length > 8 ||
    e.cosmetics.some((i) => !cosmeticsById.has(i))
  )
    return 'Associated cosmetics must exist.'
  if (
    !Array.isArray(e.rules) ||
    !e.rules.length ||
    e.rules.length > 8 ||
    e.rules.some((r) => !text(r, 200))
  )
    return 'List one to eight rules.'
  return null
}

/**
 * Stores a definition. A repeated identical schedule is a no-op. Only one event may change the
 * arena at a time, so overlapping arena events are refused.
 */
export async function scheduleSeasonalEvent(db: SeasonDb, e: SeasonalEventDefinition) {
  const problem = validSeasonalEvent(e)
  if (problem) throw new AccountError(400, problem)
  // jsonb equality ignores key order, so an identical file read back in any order is a no-op.
  const [existing] =
    await db`select definition=${db.json(e as never)}::jsonb same from seasonal_events where id=${e.id}`
  if (existing) {
    if (existing.same) return false
    throw new AccountError(409, 'Event ' + e.id + ' is already scheduled with other settings.')
  }
  if (e.arena) {
    const clash =
      await db`select id from seasonal_events where definition ? 'arena' and starts_at<${e.endsAt} and ends_at>${e.startsAt} limit 1`
    if (clash.length)
      throw new AccountError(409, 'Arena event ' + clash[0]!.id + ' already runs in that window.')
  }
  await db`insert into seasonal_events(id,starts_at,ends_at,definition) values(${e.id},${e.startsAt},${e.endsAt},${db.json(e as never)})`
  return true
}

/** Version 16 seeds the earned designs and the four initial events from the next UTC day. */
export async function seedSeasonalEvents(tx: TransactionSql, at: Date) {
  const rows = earnedDesigns.map((d) => ({
    id: d.id,
    slot: d.slot,
    rarity: d.rarity,
    price: 0,
    currency: 'pass',
  }))
  await tx`insert into cosmetic_catalog ${tx(rows, 'id', 'slot', 'rarity', 'price', 'currency')} on conflict do nothing`
  const start = new Date(Math.floor(at.getTime() / dayMs) * dayMs + dayMs)
  for (const e of seasonalEventTemplates(start)) await scheduleSeasonalEvent(tx, e)
}

const claimUntil = (e: SeasonalEventDefinition) =>
  new Date(Date.parse(e.endsAt) + limits.claimGraceHours * 3_600_000)

/** The arena modifiers live now, if any. Read by public Endless rooms. */
export async function activeArenaEvent(
  db: SeasonDb,
  at: Date,
): Promise<{
  id: string
  name: string
  theme: SeasonalTheme
  announcement: string
  arena: SeasonalArenaRules
} | null> {
  const [row] =
    await db`select definition from seasonal_events where definition ? 'arena' and starts_at<=${at} and ends_at>${at} order by starts_at limit 1`
  if (!row) return null
  const e = row.definition as SeasonalEventDefinition
  return { id: e.id, name: e.name, theme: e.theme, announcement: e.announcement, arena: e.arena! }
}

/** Events that are live, start within two weeks, or are still in their claim period. */
async function visible(db: SeasonDb, at: Date) {
  const rows =
    await db`select definition from seasonal_events where ends_at>${new Date(at.getTime() - limits.claimGraceHours * 3_600_000)} and starts_at<=${new Date(at.getTime() + 14 * dayMs)} order by starts_at,id`
  return rows.map((r) => r.definition as SeasonalEventDefinition)
}
function summary(
  e: SeasonalEventDefinition,
  at: Date,
  available: ReadonlySet<GameMode>,
): SeasonalEventSummary {
  const t = at.getTime()
  return {
    id: e.id,
    name: e.name,
    theme: e.theme,
    description: e.description,
    announcement: e.announcement,
    startsAt: e.startsAt,
    endsAt: e.endsAt,
    claimUntil: claimUntil(e).toISOString(),
    status: t < Date.parse(e.startsAt) ? 'upcoming' : t < Date.parse(e.endsAt) ? 'active' : 'ended',
    modes: e.modes.map((mode) => ({ mode, playable: available.has(mode) })),
    featured: e.arena?.featured ?? [],
  }
}
export async function seasonalEventSummaries(
  db: SeasonDb,
  at: Date,
  available: ReadonlySet<GameMode>,
) {
  return (await visible(db, at)).map((e) => summary(e, at, available))
}

/** Authoritative totals inside the event window. Nothing here comes from a client. */
async function metrics(db: SeasonDb, account: string, e: SeasonalEventDefinition) {
  const out = new Map<string, number>()
  const start = e.startsAt,
    end = e.endsAt
  if (e.modes.includes('endless')) {
    const [life] =
      await db`select coalesce(sum(gold),0)::int gold, coalesce(sum(boss_hits),0)::int boss, coalesce(sum(void_seconds),0)::int void,
      (count(*) filter (where coalesce(active_seconds,seconds)>=${limits.minimumActiveSeconds}))::int lives
      from life_receipts where account=${account} and ended_at>=${start} and ended_at<${end}`
    out.set('gold', life!.gold).set('boss-hits', life!.boss).set('void-seconds', life!.void)
    out.set('lives', life!.lives)
    const kinds =
      await db`select k, count(*)::int n from life_receipts, unnest(event_kinds) k where account=${account} and ended_at>=${start} and ended_at<${end} group by k`
    for (const k of kinds) out.set('event/' + k.k, k.n)
  } else {
    const [r] =
      await db`select (count(*) filter (where reason in ('win','loss','draw')))::int matches, (count(*) filter (where reason='win'))::int wins, coalesce(max(after_rating),0)::int peak
      from competitive_history h where account=${account} and mode in ${db(e.modes)} and at>=${start} and at<${end} and reason<>'reversal'
      and not exists(select 1 from competitive_history v where v.match_id=h.match_id and v.account=h.account and v.reason='reversal')`
    out.set('ranked-matches', r!.matches).set('ranked-wins', r!.wins).set('ranked-rating', r!.peak)
  }
  return out
}
const metricKey = (m: SeasonalMetric, kind?: string) => (m === 'event' ? 'event/' + kind : m)

async function ineligibility(db: SeasonDb, account: string, e: SeasonalEventDefinition) {
  const [p] =
    await db`select (select coalesce(sum(permanent),0)::bigint from xp_events where account=${account}) xp,
    exists(select 1 from identities where account=${account}) verified`
  const level = xpLevel(Number(p?.xp ?? 0), seasonDefaults.accountCurve).level
  if (e.eligibility.verifiedAccount && !p?.verified)
    return 'Sign in to a verified account to take part.'
  if (level < e.eligibility.minimumLevel)
    return 'Reach account level ' + e.eligibility.minimumLevel + ' to take part.'
  return null
}

async function view(
  db: SeasonDb,
  account: string,
  e: SeasonalEventDefinition,
  at: Date,
  available: ReadonlySet<GameMode>,
): Promise<SeasonalEventView> {
  const base = summary(e, at, available)
  const [denied, values, claims] = await Promise.all([
    ineligibility(db, account, e),
    base.status === 'upcoming' ? new Map<string, number>() : metrics(db, account, e),
    db`select reward from seasonal_event_claims where account=${account} and event=${e.id}`,
  ])
  const claimed = new Set(claims.map((c) => String(c.reward)))
  const objectives: SeasonalObjectiveView[] = e.objectives.map((o) => {
    const progress = Math.min(o.target, values.get(metricKey(o.metric, o.kind)) ?? 0)
    return {
      id: o.id,
      name: o.name,
      metric: o.metric,
      progress,
      target: o.target,
      xp: o.xp,
      coins: o.coins,
      state: claimed.has(o.id)
        ? 'claimed'
        : progress >= o.target && !denied
          ? 'complete'
          : 'active',
    }
  })
  const done = objectives.filter((o) => o.state !== 'active').length
  return {
    ...base,
    rules: e.rules,
    cosmetics: e.cosmetics,
    eligibility: e.eligibility,
    ineligible: denied,
    objectives,
    completion: {
      required: e.completion.required,
      done,
      xp: e.completion.xp,
      coins: e.completion.coins,
      items: e.completion.items,
      state: claimed.has('completion')
        ? 'claimed'
        : done >= e.completion.required
          ? 'complete'
          : 'active',
    },
  }
}

export async function seasonalEventBoard(
  db: SeasonDb,
  account: string,
  at: Date,
  available: ReadonlySet<GameMode>,
): Promise<SeasonalEventBoard> {
  const events = await visible(db, at)
  return {
    serverTime: at.toISOString(),
    events: await Promise.all(events.map((e) => view(db, account, e, at, available))),
  }
}

/**
 * The caller holds the profile lock. `reward` null claims everything complete. Returns the number
 * of rewards paid. A repeated claim pays nothing.
 */
export async function claimSeasonalReward(
  tx: TransactionSql,
  account: string,
  eventId: string,
  reward: string | null,
  at: Date,
  available: ReadonlySet<GameMode>,
) {
  const [row] = await tx`select definition from seasonal_events where id=${eventId}`
  if (!row) throw new AccountError(404, 'Unknown event.')
  const e = row.definition as SeasonalEventDefinition
  if (at.getTime() < Date.parse(e.startsAt) || at.getTime() >= claimUntil(e).getTime())
    throw new AccountError(409, 'This event is not open for claims.')
  const v = await view(tx, account, e, at, available)
  if (v.ineligible) throw new AccountError(403, v.ineligible)
  const ready = [
    ...v.objectives
      .filter((o) => o.state === 'complete')
      .map((o) => ({ ...o, items: [] as string[] })),
    ...(v.completion.state === 'complete'
      ? [
          {
            id: 'completion',
            xp: v.completion.xp,
            coins: v.completion.coins,
            items: v.completion.items,
          },
        ]
      : []),
  ]
  const chosen = reward === null ? ready : ready.filter((r) => r.id === reward)
  if (reward !== null && !chosen.length) {
    if (v.objectives.some((o) => o.id === reward && o.state === 'claimed')) return 0
    if (reward === 'completion' && v.completion.state === 'claimed') return 0
    throw new AccountError(409, 'This event reward is not complete.')
  }
  const season = await seasonAt(tx, at)
  let paid = 0
  for (const r of chosen) {
    const saved =
      await tx`insert into seasonal_event_claims(account,event,reward,xp,coins,items,claimed_at)
      values(${account},${e.id},${r.id},${r.xp},${r.coins},${r.items}::text[],${at}) on conflict do nothing returning reward`
    if (!saved.length) continue
    const source = e.id + '/' + r.id
    await changeBalance(tx, account, 'coins', r.coins, 'seasonal-event', source)
    await awardXp(tx, account, season, 'seasonal-event', source, at, r.xp)
    for (const item of r.items)
      await tx`insert into inventory(account,item) values(${account},${item}) on conflict do nothing`
    paid++
  }
  return paid
}

/** Every claim has its ledger entry and XP journal entry. */
export async function reconcileSeasonalClaims(sql: SeasonDb) {
  return sql`select c.account,c.event,c.reward from seasonal_event_claims c
    where (c.coins>0 and not exists(select 1 from currency_ledger l where l.account=c.account and l.reason='seasonal-event' and l.source_event=c.event||'/'||c.reward and l.amount=c.coins))
    or (c.xp>0 and not exists(select 1 from xp_events x where x.account=c.account and x.reason='seasonal-event' and x.source_event=c.event||'/'||c.reward and x.permanent=c.xp))
    or exists(select 1 from unnest(c.items) i where not exists(select 1 from inventory v where v.account=c.account and v.item=i))`
}
