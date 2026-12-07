import { randomUUID } from 'node:crypto'
import type { Sql, TransactionSql } from 'postgres'
import type { AnalyticsEvent } from '@mutant-io/shared'

/** Schema version 17. Product analytics, kept apart from the ledger and gameplay tables. */
export const analyticsSchema = `
alter table profiles add column analytics_opt_out boolean not null default false,
 add column analytics_cohort text not null default 'player' check(analytics_cohort in ('player','internal'));
create table analytics_events (
 key text primary key, name text not null, account uuid references profiles, at timestamptz not null,
 day date not null, mode text, detail text, value integer
);
create index analytics_day on analytics_events(day,name);
create index analytics_account on analytics_events(account,day);
create table analytics_aliases (
 guest uuid primary key references profiles, account uuid not null references profiles, at timestamptz not null,
 check(guest<>account)
);
create index analytics_alias_account on analytics_aliases(account);
create table analytics_server_samples (
 at timestamptz primary key, rooms integer not null, players integer not null, tick_p95 real, snapshot_p95 real,
 loop_p95 real, rss_mib integer not null
);
`

/** Raw rows are kept 400 days, enough for a year-over-year Day 30 cohort. Samples, 90 days. */
export const analyticsRetention = Object.freeze({ eventDays: 400, sampleDays: 90 })

export interface ServerEvent {
  name: Exclude<
    AnalyticsEvent,
    'landing_visit' | 'ranked_match_completed' | 'reward_claimed' | 'cosmetic_purchased'
  >
  account?: string | null
  /** Deduplication key. Omit for a unique occurrence, or use `once()` for a per-account first. */
  key?: string
  at?: Date
  mode?: string
  detail?: string
  value?: number
}
type Row = {
  key: string
  name: string
  account: string | null
  at: string
  mode: string | null
  detail: string | null
  value: number | null
}

const utcDay = (at: Date) => at.toISOString().slice(0, 10)
/** A per-account event that can only ever be recorded once, such as `first_split`. */
export const once = (name: string, account: string) => name + '/' + account

function row(e: ServerEvent, at: Date): Row {
  return {
    key: e.key ?? randomUUID(),
    name: e.name,
    account: e.account ?? null,
    at: (e.at ?? at).toISOString(),
    mode: e.mode?.slice(0, 40) ?? null,
    detail: e.detail?.slice(0, 80) ?? null,
    value:
      e.value === undefined
        ? null
        : Math.max(-2_000_000_000, Math.min(2_000_000_000, Math.round(e.value))),
  }
}

/**
 * Inserts a batch in one statement. Rows of closed or opted-out accounts are dropped here, so a
 * late flush after a deletion or an opt-out writes nothing. A repeated key is a no-op.
 */
async function insert(db: Sql | TransactionSql, rows: Row[]) {
  const saved = await db`insert into analytics_events(key,name,account,at,day,mode,detail,value)
    select x.key,x.name,x.account,x.at,(x.at at time zone 'UTC')::date,x.mode,x.detail,x.value
    from jsonb_to_recordset(${db.json(rows as never)}::jsonb) as x(key text,name text,account uuid,at timestamptz,mode text,detail text,value integer)
    left join profiles p on p.id=x.account
    where x.account is null or (p.id is not null and p.closed_at is null and not p.analytics_opt_out)
    on conflict(key) do nothing returning key,name`
  // An active day of an account created on an earlier UTC day is a returning day.
  const active = saved.filter((r) => r.name === 'active_day')
  if (active.length)
    await db`insert into analytics_events(key,name,account,at,day)
      select 'returning_player/'||e.account||'/'||e.day,'returning_player',e.account,e.at,e.day
      from analytics_events e join profiles p on p.id=e.account
      where e.key in ${db(active.map((r) => String(r.key)))}
        and (p.created_at at time zone 'UTC')::date<e.day
      on conflict(key) do nothing`
  return saved.length
}

/** For facts written inside an existing transaction. The row commits or rolls back with it. */
export function recordInTransaction(tx: TransactionSql, e: ServerEvent, at = new Date()) {
  return insert(tx, [row(e, at)])
}

/**
 * Server events from rooms, queues and request handlers. `record` only appends to memory, so
 * a room tick never waits on the database. Batches flush on a timer or at the batch size.
 */
export class AnalyticsCollector {
  private queue: Row[] = []
  private timer: ReturnType<typeof setInterval> | undefined
  private flushing: Promise<void> | undefined
  private activeDay = ''
  private activeSeen = new Set<string>()
  private prunedAt = 0
  readonly stats = {
    recorded: 0,
    dropped: 0,
    flushes: 0,
    failures: 0,
    lastFlushMs: null as number | null,
  }
  constructor(
    readonly sql: Sql,
    private now = () => new Date(),
    readonly settings = { flushMs: 2000, batch: 500, capacity: 10_000 },
  ) {
    this.timer = setInterval(() => void this.flush(), settings.flushMs)
    this.timer.unref()
  }
  record(e: ServerEvent) {
    if (this.queue.length >= this.settings.capacity) {
      // Storage is unavailable or far behind. Keep the newest rows and count the loss.
      this.queue.shift()
      this.stats.dropped++
    }
    this.queue.push(row(e, this.now()))
    if (this.queue.length >= this.settings.batch) void this.flush()
  }
  /** One `active_day` per account and UTC day. Memory holds only today's accounts. */
  active(account: string) {
    const at = this.now(),
      day = utcDay(at)
    if (day !== this.activeDay) {
      this.activeDay = day
      this.activeSeen.clear()
    }
    if (this.activeSeen.has(account)) return
    this.activeSeen.add(account)
    this.record({ name: 'active_day', account, key: 'active_day/' + account + '/' + day, at })
  }
  /** After an opt-out deleted today's row, a later opt-in records the day again. */
  forgetActive(account: string) {
    this.activeSeen.delete(account)
  }
  get pending() {
    return this.queue.length
  }
  flush(): Promise<void> {
    if (this.flushing) return this.flushing
    if (!this.queue.length) return Promise.resolve()
    const batch = this.queue.splice(0, this.settings.batch)
    const start = performance.now()
    this.flushing = insert(this.sql, batch)
      .then((n) => {
        this.stats.recorded += n
        this.stats.flushes++
        this.stats.lastFlushMs = Number((performance.now() - start).toFixed(2))
        return this.prune()
      })
      .catch(() => {
        // Put the batch back in order. A repeated key makes the retry safe.
        this.stats.failures++
        this.queue.unshift(...batch)
        const excess = this.queue.length - this.settings.capacity
        if (excess > 0) {
          this.queue.splice(0, excess)
          this.stats.dropped += excess
        }
      })
      .finally(() => {
        this.flushing = undefined
      })
    return this.flushing
  }
  private async prune() {
    const now = this.now().getTime()
    if (now < this.prunedAt) return
    this.prunedAt = now + 86_400_000
    await this
      .sql`delete from analytics_events where day < ${utcDay(this.now())}::date - ${analyticsRetention.eventDays}::int`
    await this
      .sql`delete from analytics_server_samples where at < ${this.now()}::timestamptz - ${analyticsRetention.sampleDays}::int * interval '1 day'`
  }
  sample(s: {
    rooms: number
    players: number
    tickP95: number | null
    snapshotP95: number | null
    loopP95: number | null
    rssBytes: number
  }) {
    return this
      .sql`insert into analytics_server_samples(at,rooms,players,tick_p95,snapshot_p95,loop_p95,rss_mib)
      values(${this.now()},${s.rooms},${s.players},${s.tickP95},${s.snapshotP95},${s.loopP95},${Math.round(s.rssBytes / 1048576)})
      on conflict(at) do nothing`.then(() => undefined)
  }
  /** Flushes until empty or until a flush fails. */
  async close() {
    clearInterval(this.timer)
    let before = -1
    while (this.queue.length && this.queue.length !== before) {
      before = this.queue.length
      await this.flush()
    }
    await this.flushing
  }
}

/**
 * Account deletion and opt-out: remove every product event of the account, including events of
 * earlier guests attributed to it, and the aliases themselves.
 */
export async function forgetAnalytics(tx: Sql | TransactionSql, account: string) {
  await tx`delete from analytics_events where account=${account}
    or account in (select guest from analytics_aliases where account=${account})`
  await tx`delete from analytics_aliases where guest=${account} or account=${account}`
}

/**
 * A guest session that signs in to an existing account. The guest's earlier activity belongs to
 * the same person, so reports attribute it to the account.
 */
export async function aliasGuest(tx: TransactionSql, previousDigest: string, account: string) {
  await tx`insert into analytics_aliases(guest,account,at)
    select s.account,${account},now() from guest_sessions s join profiles p on p.id=s.account
    where s.digest=${previousDigest} and s.account<>${account}
      and not exists(select 1 from identities i where i.account=s.account)
      and not p.analytics_opt_out
    on conflict(guest) do nothing`
}
