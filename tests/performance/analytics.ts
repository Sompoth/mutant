/**
 * Measures product analytics overhead. Run with `pnpm profile:analytics [--ticks=6000] [--seed=1701]
 * [--events=50000]`. Needs the local database (`pnpm db:up`).
 *
 * 1. Enqueue: the cost of `record()`, which is all a room tick or request ever pays.
 * 2. Tick: a seeded public arena with the standard AI population. Every AI organism is observed
 *    as if it were a seated account, the worst case for one room. Compares the step alone with the
 *    step plus `SeatAnalytics.observe` for every seat.
 * 3. Storage: batch flush time, then one dashboard report over a populated isolated schema.
 */
import { randomUUID } from 'node:crypto'
import { cpus, totalmem } from 'node:os'
import { botConfig, simulationConfig } from '@mutant-io/game-config'
import type { PlayerInput } from '@mutant-io/simulation'
import { publicWorld } from '../../apps/server/src/arena-room.js'
import { BotPopulation } from '../../apps/server/src/bots/population.js'
import { AnalyticsCollector } from '../../apps/server/src/analytics/collector.js'
import { analyticsReport, reportRange } from '../../apps/server/src/analytics/reports.js'
import { commerceReport } from '../../apps/server/src/analytics/commerce.js'
import { SeatAnalytics } from '../../apps/server/src/analytics/seat.js'
import { PostgresProgress } from '../../apps/server/src/progression/postgres.js'
import { connectDatabase, localDatabase } from '../../apps/server/src/progression/schema.js'

function argument(name: string, fallback: number) {
  const raw = process.argv.find((v) => v.startsWith('--' + name + '='))?.slice(name.length + 3)
  const value = raw === undefined ? fallback : Number(raw)
  if (!Number.isInteger(value) || value <= 0) throw Error('Invalid --' + name)
  return value
}
const ticks = argument('ticks', 6000),
  seed = argument('seed', 1701),
  eventCount = argument('events', 50_000),
  paymentCount = argument('payments', 5_000)
const quantile = (values: number[], q: number) => {
  const s = [...values].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0
}
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / Math.max(1, values.length)
const round = (v: number, digits = 4) => Number(v.toFixed(digits))

// The in-memory side never touches the database: no flush timer fires during the run.
const memoryOnly = () =>
  new AnalyticsCollector({} as never, () => new Date(), {
    flushMs: 3_600_000,
    batch: Number.MAX_SAFE_INTEGER,
    capacity: Number.MAX_SAFE_INTEGER,
  })

// 1. Enqueue.
const enqueue = (() => {
  const c = memoryOnly(),
    account = randomUUID(),
    n = 200_000
  for (let i = 0; i < 10_000; i++) c.record({ name: 'respawn', account, mode: 'endless' })
  const start = performance.now()
  for (let i = 0; i < n; i++) c.record({ name: 'respawn', account, mode: 'endless', value: i })
  const ms = performance.now() - start
  return { events: n, nsPerEvent: round((ms * 1e6) / n, 1) }
})()

// 2. Tick overhead, same seed and inputs for both runs.
function run(observe: boolean) {
  const world = publicWorld(seed),
    population = new BotPopulation(world, botConfig.targetPopulation, 'normal')
  const collector = memoryOnly()
  const seats = new Map<number, SeatAnalytics>()
  const inputs = new Map<number, PlayerInput>()
  const step: number[] = [],
    observeMs: number[] = []
  for (let tick = 0; tick < ticks; tick++) {
    inputs.clear()
    population.control([], inputs)
    const t0 = performance.now()
    world.step(inputs)
    const t1 = performance.now()
    step.push(t1 - t0)
    if (!observe) continue
    for (const { player } of population.members.values()) {
      let seat = seats.get(player.id)
      if (!seat) {
        seat = new SeatAnalytics(collector, randomUUID(), 'endless', world)
        seats.set(player.id, seat)
      }
      seat.observe(world, player, (id) => population.members.has(id))
    }
    observeMs.push(performance.now() - t1)
  }
  return { step, observeMs, recorded: collector.pending, seats: seats.size }
}
const base = run(false),
  measured = run(true)
const tick = {
  ticks,
  seconds: ticks / simulationConfig.ticksPerSecond,
  observedSeats: measured.seats,
  stepMeanMs: round(mean(base.step)),
  stepP95Ms: round(quantile(base.step, 0.95)),
  observeMeanMs: round(mean(measured.observeMs)),
  observeP95Ms: round(quantile(measured.observeMs, 0.95)),
  observeMaxMs: round(Math.max(...measured.observeMs)),
  observeShareOfStep: round(mean(measured.observeMs) / mean(base.step), 4),
  eventsQueued: measured.recorded,
}

// 3. Storage in an isolated schema.
const url = process.env.TEST_DATABASE_URL || localDatabase
const schema = 'profile_' + randomUUID().replaceAll('-', '')
const admin = connectDatabase(url)
await admin`create schema ${admin(schema)}`
const sql = connectDatabase(url, schema)
const storage = await (async () => {
  try {
    const repo = new PostgresProgress(sql)
    await repo.ready()
    await repo.analytics.close()
    const accounts: string[] = []
    for (let i = 0; i < 500; i++) accounts.push(await repo.authenticate(await repo.session()))
    const collector = new AnalyticsCollector(sql, () => new Date(), {
      flushMs: 3_600_000,
      batch: 500,
      capacity: eventCount + 1,
    })
    const names = [
      'game_joined',
      'session_completed',
      'respawn',
      'shop_viewed',
      'life_completed',
    ] as const
    const day = 86_400_000,
      now = Date.now()
    const flushes: number[] = []
    for (let i = 0; i < eventCount; i++) {
      const account = accounts[i % accounts.length]!
      const at = new Date(now - (i % 60) * day)
      if (i % 10 === 0)
        collector.record({
          name: 'active_day',
          account,
          at,
          key: `active_day/${account}/${at.toISOString().slice(0, 10)}`,
        })
      collector.record({
        name: names[i % names.length]!,
        account,
        at,
        mode: 'endless',
        value: i % 600,
      })
      if (collector.pending >= 500) {
        const t = performance.now()
        await collector.flush()
        flushes.push(performance.now() - t)
      }
    }
    await collector.close()
    // Verified payments for the commerce section: one order per account-day pattern over 60 days,
    // a tenth of them sandbox, with refunds on 5% and disputes on 1%.
    await sql`insert into payment_orders(id,account,product,entitlement_product,provider,mode,amount_minor,currency,status,payment_intent,created_at,updated_at,paid_at)
      select gen_random_uuid(), (${accounts}::uuid[])[1 + i % ${accounts.length}], 'crystals.pack-500', 'crystals.pack-500', 'stripe',
        case when i % 10 = 0 then 'sandbox' else 'live' end, 499, 'usd', 'fulfilled', 'pi_p' || i,
        now() - (i % 60) * interval '1 day', now() - (i % 60) * interval '1 day', now() - (i % 60) * interval '1 day'
      from generate_series(0, ${paymentCount - 1}) i`
    await sql`insert into payment_refunds(provider,mode,refund,order_id,payment_intent,amount_minor,currency,status,created_at,updated_at)
      select 'stripe', mode, 're_' || payment_intent, id, payment_intent, amount_minor, 'usd', 'succeeded', paid_at, paid_at
      from payment_orders where substr(payment_intent, 5)::int % 20 = 0`
    await sql`insert into payment_disputes(provider,mode,dispute,order_id,payment_intent,amount_minor,currency,status,reason,created_at,updated_at)
      select 'stripe', mode, 'dp_' || payment_intent, id, payment_intent, amount_minor, 'usd', 'lost', 'fraudulent', paid_at, paid_at
      from payment_orders where substr(payment_intent, 5)::int % 100 = 3`
    // Table statistics, as autovacuum keeps them on a populated database. Without them the planner
    // sees freshly loaded tables as empty and the report can exceed the statement timeout.
    await sql`analyze`
    const [count] = await sql<{ n: number }[]>`select count(*)::int n from analytics_events`
    const reports: number[] = [],
      commerce: number[] = []
    for (let i = 0; i < 3; i++) {
      const t = performance.now()
      await analyticsReport(
        sql,
        reportRange(new URLSearchParams({}), new Date()),
        new Date(),
        { ...collector.stats, pending: 0 },
        'development',
      )
      reports.push(performance.now() - t)
      const c = performance.now()
      await sql.begin('isolation level repeatable read read only', (db) => {
        const today = new Date().toISOString().slice(0, 10)
        const from = new Date(Date.now() - 29 * day).toISOString().slice(0, 10)
        const end = new Date(Date.now() + day).toISOString().slice(0, 10)
        return commerceReport(db, 'player', 'live', from, today, end, new Date())
      })
      commerce.push(performance.now() - c)
    }
    const [size] = await sql<
      { bytes: string }[]
    >`select pg_total_relation_size('analytics_events')::bigint bytes`
    const n = count!.n,
      bytes = size!.bytes
    return {
      rows: n,
      batchRows: 500,
      flushMeanMs: round(mean(flushes), 2),
      flushP95Ms: round(quantile(flushes, 0.95), 2),
      report30DayMs: reports.map((r) => round(r, 1)),
      paymentOrders: paymentCount,
      commerce30DayMs: commerce.map((r) => round(r, 1)),
      tableMiB: round(Number(bytes) / 1048576, 2),
      bytesPerRow: Math.round(Number(bytes) / n),
    }
  } finally {
    await sql.end()
    await admin`drop schema ${admin(schema)} cascade`
    await admin.end()
  }
})()

console.log(
  JSON.stringify(
    {
      environment: {
        node: process.version,
        cpu: cpus()[0]?.model,
        cores: cpus().length,
        memoryGiB: round(totalmem() / 2 ** 30, 1),
        seed,
      },
      enqueue,
      tick,
      storage,
    },
    null,
    2,
  ),
)
