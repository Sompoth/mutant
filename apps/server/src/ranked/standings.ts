import type { Sql } from 'postgres'
import type { StandingsBoard, StandingsKind } from '@mutant-io/shared'
import { seasonAt, utcDay } from '../progression/season-calendar.js'

/** Casual standings refresh at most this often per board and server. */
const cacheMs = 30_000
const topRows = 50
const privateName = 'Private player'

interface Ranking {
  period: string | null
  rows: {
    account: string
    /** The profile's label. Shown to others only when `named`. */
    label: string
    named: boolean
    username: string | null
    value: number
    place: number
  }[]
  /** Every listed score, highest first. Places come from these by binary search. */
  values: number[]
}

/**
 * Season XP and today's biggest organism, both earned in ordinary play. Every open, unrestricted
 * account is placed; only public profiles are named. A viewer always sees their own place.
 */
export class Standings {
  private readonly cache = new Map<string, { at: number; ranking: Promise<Ranking> }>()
  constructor(
    private readonly sql: Sql,
    private readonly now = () => new Date(),
  ) {}

  /** `viewer` is null for a visitor without a session: the board, without a place of their own. */
  async board(viewer: string | null, kind: StandingsKind, limit: number): Promise<StandingsBoard> {
    const at = this.now()
    const season = kind === 'season' ? await seasonAt(this.sql, at) : null
    const key = kind === 'season' ? season?.id : utcDay(at)
    if (!key) return { board: kind, period: null, rows: [], you: null }
    const [ranking, own, blocked] = await Promise.all([
      this.ranking(kind, key, kind === 'season' ? season!.name : key),
      !viewer
        ? []
        : kind === 'season'
          ? this
              .sql`select xp::float8 as value from player_seasons where account=${viewer} and season=${key} and xp>0`
          : this
              .sql`select max(peak)::float8 as value from life_receipts where account=${viewer} and day=${key} having max(peak)>0`,
      !viewer
        ? []
        : this
            .sql`select case when actor=${viewer} then target else actor end as other from blocks where actor=${viewer} or target=${viewer}`,
    ])
    const hidden = new Set(blocked.map((b) => b.other as string))
    const value = own[0] ? Number(own[0].value) : null
    return {
      board: kind,
      period: ranking.period,
      rows: ranking.rows
        .filter((r) => !hidden.has(r.account))
        .slice(0, limit)
        .map((r) => ({
          place: r.place,
          name: r.named || r.account === viewer ? r.label : privateName,
          username: r.named ? r.username : null,
          value: r.value,
          you: r.account === viewer,
        })),
      you: value === null ? null : { place: 1 + above(ranking.values, value), value },
    }
  }

  private ranking(kind: StandingsKind, key: string, period: string) {
    const id = kind + '/' + key,
      cached = this.cache.get(id),
      at = Date.now()
    if (cached && at - cached.at < cacheMs) return cached.ranking
    for (const [k, v] of this.cache) if (at - v.at >= cacheMs) this.cache.delete(k)
    const ranking = this.load(kind, key, period)
    this.cache.set(id, { at, ranking })
    ranking.catch(() => this.cache.delete(id))
    return ranking
  }

  private async load(kind: StandingsKind, key: string, period: string): Promise<Ranking> {
    const scores =
      kind === 'season'
        ? this
            .sql`select account, xp::float8 as value from player_seasons where season=${key} and xp>0`
        : this
            .sql`select account, max(peak)::float8 as value from life_receipts where day=${key} group by account having max(peak)>0`
    // Private profiles keep their place but not their name. Restricted and closed accounts leave.
    const rows = await this.sql`with scores as (${scores})
      select s.account, s.value, coalesce(p.visibility,'private')='public' as named, p.label, p.username
      from scores s left join social_players p on p.account=s.account join profiles a on a.id=s.account
      where not coalesce(p.restricted,false) and a.closed_at is null
      order by s.value desc, s.account`
    const values = rows.map((r) => Number(r.value))
    return {
      period,
      values,
      rows: rows.slice(0, topRows).map((r, i) => ({
        account: r.account as string,
        label: (r.label as string | null) ?? privateName,
        named: r.named as boolean,
        username: (r.username as string | null) ?? null,
        value: values[i]!,
        place: 1 + above(values, values[i]!),
      })),
    }
  }
}

/** How many of the descending `values` are strictly greater than `value`. */
function above(values: number[], value: number) {
  let lo = 0,
    hi = values.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (values[mid]! > value) lo = mid + 1
    else hi = mid
  }
  return lo
}
