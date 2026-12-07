import type { IncomingMessage, ServerResponse } from 'node:http'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import type { Sql } from 'postgres'
import { playtestEvents, validPlaytestVisit } from '@mutant-io/shared'
import type { LobbyDirectory } from './lobby.js'

class Timings {
  private samples = new Float64Array(600)
  count = 0
  record(ms: number) {
    this.samples[this.count++ % this.samples.length] = ms
  }
  summary() {
    const sorted = this.samples.slice(0, Math.min(this.count, this.samples.length)).sort()
    return {
      count: this.count,
      window: sorted.length,
      p95Ms: sorted.length ? Number(sorted[Math.ceil(sorted.length * 0.95) - 1]!.toFixed(3)) : null,
    }
  }
}

export class Operations {
  readonly ticks = new Timings()
  readonly snapshots = new Timings()
  readonly counts = {
    joins: 0,
    rejectedJoins: 0,
    reconnectRequests: 0,
    reconnectWindows: 0,
    reconnected: 0,
    expired: 0,
    httpErrors: 0,
    economyFailures: 0,
    receiptRetries: 0,
  }
  private readonly loop = monitorEventLoopDelay({ resolution: 10 })
  private readonly loopTimer: ReturnType<typeof setInterval>
  private lastLoop: { samples: number; p95Ms: number; maxMs: number } | null = null
  private probe: Promise<boolean> | undefined
  private probeAt = 0
  private pruneAt = 0
  private interval = 0
  private reports = 0
  constructor(
    private sql: Sql,
    private migrate: () => Promise<void>,
  ) {
    this.loop.enable()
    this.loopTimer = setInterval(() => {
      if (this.loop.count)
        this.lastLoop = {
          samples: this.loop.count,
          p95Ms: Number((this.loop.percentile(95) / 1e6).toFixed(3)),
          maxMs: Number((this.loop.max / 1e6).toFixed(3)),
        }
      this.loop.reset()
    }, 5000)
    this.loopTimer.unref()
  }
  /** Event-loop p95 of the last complete five-second window, for persisted server samples. */
  get loopP95Ms() {
    return this.lastLoop?.p95Ms ?? null
  }
  close() {
    clearInterval(this.loopTimer)
    this.loop.disable()
  }

  log(event: string, fields: Record<string, number | string> = {}) {
    console.info(JSON.stringify({ time: new Date().toISOString(), event, ...fields }))
  }
  rejected(reason: string) {
    if (++this.counts.rejectedJoins === 1 || this.counts.rejectedJoins % 100 === 0)
      this.log('join_rejected', { reason, count: this.counts.rejectedJoins })
  }
  ready() {
    const now = Date.now()
    if (!this.probe || now >= this.probeAt) {
      this.probeAt = now + 3000
      this.probe = this.migrate()
        .then(async () => {
          const rows = await this.sql`select 1 from schema_versions where version=2`
          return rows.length === 1
        })
        .catch(() => false)
    }
    return this.probe
  }
  async handle(path: string, req: IncomingMessage, res: ServerResponse, lobby: LobbyDirectory) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    if (path === '/ready') {
      if (req.method !== 'GET' && req.method !== 'HEAD')
        return res.writeHead(405, { Allow: 'GET, HEAD' }).end()
      const ready = await this.ready()
      return res
        .writeHead(ready ? 200 : 503)
        .end(JSON.stringify({ status: ready ? 'ready' : 'unavailable' }))
    }
    if (path === '/ops/metrics') {
      if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? ''))
        return res.writeHead(404).end()
      if (req.method !== 'GET') return res.writeHead(405, { Allow: 'GET' }).end()
      const aggregates = await this.sql<
        { cohort: string; seen: number; visits: number; seconds: number }[]
      >`select cohort, seen, count(*)::int as visits, sum(seconds)::float8 as seconds from playtest_visits
          where day >= current_date - 29 group by cohort, seen`.catch(() => null)
      const funnel = (cohort: string) => {
        const rows = aggregates?.filter((row) => row.cohort === cohort) ?? []
        return {
          sessions: rows.reduce((n, row) => n + row.visits, 0),
          visibleSeconds: rows.reduce((n, row) => n + row.seconds, 0),
          events: Object.fromEntries(
            playtestEvents.map((name, i) => [
              name,
              rows.reduce((n, row) => n + (row.seen & (1 << i) ? row.visits : 0), 0),
            ]),
          ),
        }
      }
      return res.end(
        JSON.stringify({
          uptimeSeconds: Math.floor(process.uptime()),
          rssBytes: process.memoryUsage().rss,
          ...lobby.occupancy(),
          counts: this.counts,
          simulation: this.ticks.summary(),
          snapshot: this.snapshots.summary(),
          eventLoop: this.lastLoop,
          playtest30Days: aggregates
            ? { public: funnel('public'), internal: funnel('internal') }
            : null,
        }),
      )
    }
    if (req.method !== 'POST') return res.writeHead(405, { Allow: 'POST' }).end()
    if (req.headers.dnt === '1' || req.headers['sec-gpc'] === '1') return res.writeHead(204).end()
    if (
      req.headers['x-mutant-request'] !== '1' ||
      !req.headers['content-type']?.startsWith('application/json')
    )
      return res.writeHead(403).end()
    const now = Date.now()
    if (now >= this.interval) {
      this.interval = now + 1000
      this.reports = 0
    }
    if (++this.reports > 40) return res.writeHead(429).end()
    let size = 0
    const parts: Buffer[] = []
    for await (const data of req) {
      const chunk = Buffer.from(data as Uint8Array)
      size += chunk.length
      if (size > 1024) return res.writeHead(413).end()
      parts.push(chunk)
    }
    let value: unknown
    try {
      value = JSON.parse(Buffer.concat(parts).toString())
    } catch {
      return res.writeHead(400).end()
    }
    if (!validPlaytestVisit(value)) return res.writeHead(400).end()
    await this.sql`insert into playtest_visits(id, cohort, seen, seconds)
      values(${value.id},${value.cohort},${value.seen},${value.seconds})
      on conflict(id) do update set seen=playtest_visits.seen | excluded.seen,
      seconds=greatest(playtest_visits.seconds,excluded.seconds) where playtest_visits.cohort=excluded.cohort`
    if (now >= this.pruneAt) {
      this.pruneAt = now + 86400000
      await this.sql`delete from playtest_visits where day < current_date - 29`
    }
    return res.writeHead(204).end()
  }
}
