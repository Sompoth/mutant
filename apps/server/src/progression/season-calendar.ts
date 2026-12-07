import {
  cosmeticsById,
  dayMs,
  genesisSeason,
  isWorldEventKind,
  seasonStatus,
  validPassRules,
  type SeasonDefinition,
} from '@mutant-io/game-config'
import type { SeasonSummary } from '@mutant-io/shared'
import type { Sql, TransactionSql } from 'postgres'
import { AccountError } from './contracts.js'

export type SeasonDb = Sql | TransactionSql
export const utcDay = (date: Date) => date.toISOString().slice(0, 10)
export function initialSeason(
  now: Date,
  id: string,
  configuredStart = process.env.GENESIS_START_UTC,
  definitionJson = process.env.GENESIS_SEASON_JSON,
) {
  if (definitionJson) {
    const definition: SeasonDefinition = JSON.parse(definitionJson)
    if (configuredStart || !validSeason(definition) || definition.id !== id)
      throw Error(
        'GENESIS_SEASON_JSON must define the bootstrap season ID and its complete UTC schedule. Omit GENESIS_START_UTC when using JSON.',
      )
    return definition
  }
  const start = configuredStart ?? utcDay(now) + 'T00:00:00.000Z'
  if (!utcInstant(start)) throw Error('GENESIS_START_UTC requires a UTC timestamp ending in Z.')
  return genesisSeason(new Date(start), id)
}
function utcInstant(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(v) &&
    Number.isFinite(Date.parse(v)) &&
    new Date(v).toISOString().slice(0, 19) === v.slice(0, 19)
  )
}
const key = (s: unknown) => typeof s === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(s)
const nat = (v: unknown, min = 0, max = 1_000_000) =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max
const title = (s: unknown, max: number) => typeof s === 'string' && !!s.trim() && s.length <= max
function validSeason(s: SeasonDefinition) {
  if (
    !s ||
    !key(s.id) ||
    s.id === 'preseason' ||
    !title(s.name, 80) ||
    !title(s.description, 500) ||
    !title(s.theme, 80)
  )
    return false
  const dates = [s.upcomingAt, s.startsAt, s.endingAt, s.endsAt, s.claimUntil]
  if (!dates.every(utcInstant)) return false
  const [up, start, ending, end, claim] = dates.map(Date.parse) as [
    number,
    number,
    number,
    number,
    number,
  ]
  if (
    !(up <= start && start <= ending && ending <= end && start < end && end <= claim) ||
    end - start > 366 * dayMs ||
    claim - end > 366 * dayMs
  )
    return false
  const r = s.rules,
    pass = r?.battlePass,
    rank = r?.ranked
  if (
    !r ||
    !pass ||
    !rank ||
    typeof pass.trackXp !== 'boolean' ||
    !nat(pass.first, 1) ||
    !nat(pass.increment) ||
    !nat(pass.tiers, 1, 1000) ||
    !nat(pass.percent, 0, 1000) ||
    !validPassRules(pass) ||
    !nat(r.seasonalXpPercent, 0, 1000) ||
    !nat(rank.carryPercent, 0, 100) ||
    !nat(rank.minimumSeconds, 1) ||
    !nat(rank.completionXp) ||
    !nat(rank.victoryXp) ||
    !nat(rank.dailyXp) ||
    !nat(rank.rewardGames, 1) ||
    !nat(rank.rewardWins, 1, rank.rewardGames) ||
    !nat(rank.rewardCoins)
  )
    return false
  if (
    !Array.isArray(r.milestones) ||
    r.milestones.length > 50 ||
    !Array.isArray(r.weeklyMissions) ||
    r.weeklyMissions.length > 12 ||
    !Array.isArray(r.featuredEvents) ||
    !r.featuredEvents.every(isWorldEventKind) ||
    !Array.isArray(r.catalog) ||
    !r.catalog.every((id) => cosmeticsById.has(id))
  )
    return false
  return (
    r.milestones.every(
      (m, i) =>
        m &&
        key(m.id) &&
        title(m.name, 80) &&
        nat(m.coins) &&
        nat(m.xp, 1) &&
        (!i || r.milestones[i - 1]!.xp < m.xp),
    ) &&
    r.weeklyMissions.every(
      (m) =>
        m &&
        key(m.id) &&
        title(m.name, 80) &&
        ['food', 'humans', 'objectives'].includes(m.metric) &&
        nat(m.target, 1) &&
        nat(m.xp) &&
        nat(m.coins),
    ) &&
    new Set(r.milestones.map((m) => m.id)).size === r.milestones.length &&
    new Set(r.weeklyMissions.map((m) => m.id)).size === r.weeklyMissions.length
  )
}
/** Operator-only, insert-only. PostgreSQL excludes overlapping active windows, even across two hosts. */
export async function scheduleSeason(db: SeasonDb, s: SeasonDefinition, notBefore?: Date) {
  if (!validSeason(s)) throw new AccountError(400, 'Invalid season definition or UTC schedule.')
  if (notBefore && Date.parse(s.startsAt) < notBefore.getTime())
    throw new AccountError(409, 'Schedule the season before its UTC start.')
  await db`insert into seasons(id,starts_at,ends_at,claim_until,definition) values(${s.id},${s.startsAt},${s.endsAt},${s.claimUntil},${db.json(JSON.parse(JSON.stringify(s)))})`
}
export async function seasonAt(db: SeasonDb, at: Date): Promise<SeasonDefinition | null> {
  const [row] =
    await db`select definition from seasons where starts_at<=${at} and ends_at>${at} order by starts_at desc limit 1`
  return row?.definition ?? null
}
export async function seasonById(db: SeasonDb, id: string): Promise<SeasonDefinition | null> {
  const [row] = await db`select definition from seasons where id=${id}`
  return row?.definition ?? null
}
export const summary = (s: SeasonDefinition, at: Date): SeasonSummary => ({
  id: s.id,
  name: s.name,
  description: s.description,
  theme: s.theme,
  startsAt: s.startsAt,
  endsAt: s.endsAt,
  claimUntil: s.claimUntil,
  featuredEvents: s.rules.featuredEvents,
  status: seasonStatus(s, at.getTime()),
})
export function seasonWeek(s: SeasonDefinition, at: Date) {
  return Math.max(
    0,
    Math.floor(
      (Math.min(at.getTime(), Date.parse(s.endsAt) - 1) - Date.parse(s.startsAt)) / (7 * dayMs),
    ),
  )
}
