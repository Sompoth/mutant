/**
 * Account endpoint latency against PostgreSQL. Runs the real ProgressionService HTTP handler on an
 * isolated schema and an ephemeral port. Each wave has every account issue one request at once,
 * while room receipts are written concurrently, as a live arena would.
 *
 * Usage: tsx tests/performance/account-latency.ts [--accounts=50] [--rounds=5]
 */
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cosmeticCatalog as cosmetics } from '@mutant-io/game-config'
import {
  connectDatabase,
  localDatabase,
  reconcile,
} from '../../apps/server/src/progression/schema.js'
import { PostgresProgress } from '../../apps/server/src/progression/postgres.js'
import { ProgressionService } from '../../apps/server/src/progression/service.js'

const option = (name: string, fallback: number) =>
  Number(process.argv.find((v) => v.startsWith('--' + name + '='))?.split('=')[1] ?? fallback)
const accounts = option('accounts', 50)
const rounds = option('rounds', 5)
const url = process.env.TEST_DATABASE_URL || localDatabase
const schema = 'latency_' + randomUUID().replaceAll('-', '')
const admin = connectDatabase(url)
await admin`create schema ${admin(schema)}`
const sql = connectDatabase(url, schema)
const repo = new PostgresProgress(sql)
await repo.ready()
const directory = await mkdtemp(join(tmpdir(), 'mutant-latency-'))
const service = new ProgressionService(repo, directory, false)
const server = createServer((req, res) => void service.handle(req, res))
await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port

async function call(cookie: string | null, method: 'GET' | 'POST', path: string, body?: object) {
  const started = performance.now()
  const res = await fetch(origin + '/account/' + path, {
    method,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(method === 'POST' ? { 'content-type': 'application/json', 'x-mutant-request': '1' } : {}),
    },
    ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
  })
  const text = await res.text()
  return {
    ms: performance.now() - started,
    status: res.status,
    cookie: res.headers.get('set-cookie')?.split(';')[0] ?? null,
    data: text ? (JSON.parse(text) as Record<string, unknown>) : {},
  }
}
const samples = new Map<string, number[]>()
const failures = new Map<string, number>()
function note(
  name: string,
  r: { ms: number; status: number },
  ok: (s: number) => boolean = (s) => s === 200,
) {
  ;(samples.get(name) ?? samples.set(name, []).get(name)!).push(r.ms)
  if (!ok(r.status)) failures.set(name, (failures.get(name) ?? 0) + 1)
}
const cookies: string[] = []
const ids: string[] = []
for (let i = 0; i < accounts; i++) {
  const r = await call(null, 'POST', 'session')
  cookies.push(r.cookie!)
  ids.push(await repo.authenticate(r.cookie!.slice(r.cookie!.indexOf('=') + 1)))
}
let receipts = 0
async function lives(n: number) {
  await Promise.all(
    ids.slice(0, n).map((account, i) =>
      repo
        .record({
          id: randomUUID(),
          account,
          endedAt: new Date(),
          mode: 'public',
          seconds: 240 + i,
          activeSeconds: 220,
          food: 140,
          humans: 2,
          bots: 3,
          peak: 300,
          rank: 1 + (i % 5),
          events: 1,
          species: [],
        })
        .then(() => receipts++),
    ),
  )
}
await lives(accounts)
const reads = ['profile', 'battle-pass', 'missions', 'shop', 'events', 'seasons']
const cheapest = cosmetics
  .filter((c) => (c.currency ?? 'coins') === 'coins' && !c.source && c.price > 0)
  .sort((a, b) => a.price - b.price)
const started = performance.now()
for (let round = 0; round < rounds; round++) {
  for (const path of reads)
    await Promise.all([
      lives(Math.ceil(accounts / 5)),
      ...cookies.map((c) => call(c, 'GET', path).then((r) => note('GET ' + path, r))),
    ])
  // Writes: duplicates are expected to be refused with 409 after the first round.
  const settled = (s: number) => s === 200 || s === 409
  await Promise.all(
    cookies.map((c) =>
      call(c, 'POST', 'login-claim').then((r) => note('POST login-claim', r, settled)),
    ),
  )
  await Promise.all(
    cookies.map((c) =>
      call(c, 'POST', 'mission-claim-all').then((r) => note('POST mission-claim-all', r, settled)),
    ),
  )
  await Promise.all(
    cookies.map(async (c) => {
      const pass = await call(c, 'GET', 'battle-pass')
      const season = pass.data.season as { id?: string } | string | undefined
      const id = typeof season === 'string' ? season : season?.id
      return call(c, 'POST', 'pass-claim-all', { season: id }).then((r) =>
        note('POST pass-claim-all', r, settled),
      )
    }),
  )
  // Every account buys the same next design at once, then equips it.
  const item = cheapest[round % cheapest.length]!.id
  await Promise.all(
    cookies.map((c) =>
      call(c, 'POST', 'buy', { item }).then((r) =>
        note('POST buy', r, (s) => s === 200 || s === 402 || s === 409),
      ),
    ),
  )
  await Promise.all(
    cookies.map((c) =>
      call(c, 'POST', 'equip', { item }).then((r) =>
        note('POST equip', r, (s) => s === 200 || s === 403),
      ),
    ),
  )
}
const elapsed = (performance.now() - started) / 1000
const pct = (list: number[], p: number) =>
  [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor((list.length - 1) * p))]!
const report = {
  accounts,
  rounds,
  receipts,
  seconds: Number(elapsed.toFixed(1)),
  endpoints: Object.fromEntries(
    [...samples].map(([name, list]) => [
      name,
      {
        n: list.length,
        p50: Number(pct(list, 0.5).toFixed(1)),
        p95: Number(pct(list, 0.95).toFixed(1)),
        max: Number(Math.max(...list).toFixed(1)),
        unexpected: failures.get(name) ?? 0,
      },
    ]),
  ),
  ledgerMismatches: (await reconcile(sql)).length,
}
server.close()
await service.outbox.close()
await repo.analytics.close()
await sql.end()
await admin`drop schema ${admin(schema)} cascade`
await admin.end()
await rm(directory, { recursive: true, force: true })
console.log(JSON.stringify(report, null, 2))
