import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AnalyticsReport } from '@mutant-io/shared'
import { AnalyticsCollector, aliasGuest, once } from '../src/analytics/collector.js'
import { AnalyticsHttp, readAnalyticsOwners } from '../src/analytics/http.js'
import { analyticsReport, reportCsv, reportRange } from '../src/analytics/reports.js'
import { digest } from '../src/progression/tokens.js'
import { Identities } from '../src/social/auth.js'
import { testDatabase } from './database.js'

type Db = Awaited<ReturnType<typeof testDatabase>>
const queue = { recorded: 0, dropped: 0, flushes: 0, failures: 0, pending: 0, lastFlushMs: null }
const at = (day: string, hour = 12) => new Date(`${day}T${String(hour).padStart(2, '0')}:00:00Z`)

async function guest(db: Db, created?: string) {
  const secret = await db.repo.session()
  const account = await db.repo.authenticate(secret)
  if (created) await db.sql`update profiles set created_at=${at(created, 9)} where id=${account}`
  return { secret, account }
}
async function events(db: Db, account: string, name?: string) {
  return db.sql`select name, key, detail, value, to_char(day,'YYYY-MM-DD') as day from analytics_events
    where account=${account} ${name ? db.sql`and name=${name}` : db.sql``} order by at, key`
}
function activeOn(collector: AnalyticsCollector, account: string, day: string) {
  collector.record({
    name: 'active_day',
    account,
    key: `active_day/${account}/${day}`,
    at: at(day),
  })
}

describe('analytics collector', () => {
  let db: Db
  let now = new Date('2026-03-10T12:00:00Z')
  beforeAll(async () => {
    db = await testDatabase(() => now)
  })
  afterAll(async () => db?.close())

  it('deduplicates keyed events across repeated records, flushes and a collector restart', async () => {
    const { account } = await guest(db)
    const first = new AnalyticsCollector(db.sql, () => now, {
      flushMs: 60_000,
      batch: 500,
      capacity: 100,
    })
    for (let i = 0; i < 3; i++)
      first.record({ name: 'first_split', account, key: once('first_split', account) })
    // Recording only appends to memory. Nothing reaches PostgreSQL before a flush.
    expect(first.pending).toBe(3)
    expect(await events(db, account, 'first_split')).toHaveLength(0)
    await first.close()
    expect(first.pending).toBe(0)
    expect(first.stats.flushes).toBe(1)
    // One insert statement wrote the batch, and the conflict rule kept one row.
    expect(first.stats.recorded).toBe(1)

    // A new process replays the same fact. The stored row survives and is not repeated.
    const second = new AnalyticsCollector(db.sql, () => now, {
      flushMs: 60_000,
      batch: 500,
      capacity: 100,
    })
    second.record({ name: 'first_split', account, key: once('first_split', account) })
    second.record({ name: 'respawn', account, mode: 'endless' })
    second.record({ name: 'respawn', account, mode: 'endless' })
    await second.close()
    expect(await events(db, account, 'first_split')).toHaveLength(1)
    // Unkeyed occurrences are distinct facts.
    expect(await events(db, account, 'respawn')).toHaveLength(2)
  })

  it('records one active day per account and UTC day and derives returning players from the creation day', async () => {
    const fresh = await guest(db, '2026-03-10'),
      older = await guest(db, '2026-03-01')
    const c = new AnalyticsCollector(db.sql, () => now, {
      flushMs: 60_000,
      batch: 500,
      capacity: 100,
    })
    for (let i = 0; i < 4; i++) {
      c.active(fresh.account)
      c.active(older.account)
    }
    expect(c.pending).toBe(2)
    // Just before midnight and just after count as two UTC days.
    now = new Date('2026-03-10T23:59:59Z')
    c.active(older.account)
    now = new Date('2026-03-11T00:00:01Z')
    c.active(older.account)
    await c.close()
    now = new Date('2026-03-10T12:00:00Z')
    expect((await events(db, fresh.account, 'active_day')).map((e) => e.day)).toEqual([
      '2026-03-10',
    ])
    expect((await events(db, older.account, 'active_day')).map((e) => e.day)).toEqual([
      '2026-03-10',
      '2026-03-11',
    ])
    expect(await events(db, fresh.account, 'returning_player')).toHaveLength(0)
    expect((await events(db, older.account, 'returning_player')).map((e) => e.day)).toEqual([
      '2026-03-10',
      '2026-03-11',
    ])
  })

  it('drops events of opted-out and closed accounts, even when they were queued before the change', async () => {
    const out = await guest(db),
      closed = await guest(db),
      kept = await guest(db)
    const c = new AnalyticsCollector(db.sql, () => now, {
      flushMs: 60_000,
      batch: 500,
      capacity: 100,
    })
    for (const g of [out, closed, kept]) c.record({ name: 'shop_viewed', account: g.account })
    await db.sql`update profiles set analytics_opt_out=true where id=${out.account}`
    await db.sql`update profiles set closed_at=now() where id=${closed.account}`
    await c.close()
    expect(await events(db, out.account, 'shop_viewed')).toHaveLength(0)
    expect(await events(db, closed.account, 'shop_viewed')).toHaveLength(0)
    expect(await events(db, kept.account, 'shop_viewed')).toHaveLength(1)
  })

  it('bounds memory when storage falls behind and counts every dropped event', async () => {
    const { account } = await guest(db)
    const c = new AnalyticsCollector(db.sql, () => now, {
      flushMs: 60_000,
      batch: 1000,
      capacity: 5,
    })
    for (let i = 0; i < 8; i++) c.record({ name: 'respawn', account, value: i })
    expect(c.pending).toBe(5)
    expect(c.stats.dropped).toBe(3)
    await c.close()
    // The newest rows are kept.
    expect((await events(db, account, 'respawn')).map((e) => e.value).sort()).toEqual([
      3, 4, 5, 6, 7,
    ])
  })

  it('keeps a failed batch and writes it once storage returns', async () => {
    const { account } = await guest(db)
    let fail = true
    const flaky = ((...args: unknown[]) => {
      if (fail) return Promise.reject(Error('storage unavailable'))
      return (db.sql as unknown as (...a: unknown[]) => unknown)(...args)
    }) as unknown as typeof db.sql
    Object.assign(flaky, { json: db.sql.json })
    const c = new AnalyticsCollector(flaky, () => now, {
      flushMs: 60_000,
      batch: 500,
      capacity: 100,
    })
    c.record({ name: 'first_food', account, key: once('first_food', account) })
    await c.flush()
    expect(c.stats.failures).toBe(1)
    expect(c.pending).toBe(1)
    expect(await events(db, account, 'first_food')).toHaveLength(0)
    fail = false
    c.record({ name: 'first_food', account, key: once('first_food', account) })
    await c.close()
    expect(c.pending).toBe(0)
    expect(await events(db, account, 'first_food')).toHaveLength(1)
  })
})

describe('analytics reports', () => {
  let db: Db
  const now = new Date('2026-03-10T12:00:00Z')
  const range = (cohort: 'player' | 'internal' = 'player') =>
    reportRange(new URLSearchParams({ from: '2026-02-01', to: '2026-03-10', cohort }), now)
  let report: AnalyticsReport
  beforeAll(async () => {
    db = await testDatabase(() => now)
    const c = new AnalyticsCollector(db.sql, () => now, {
      flushMs: 60_000,
      batch: 500,
      capacity: 1000,
    })
    // Person A: first seen 1 March, back on day 1 and day 7.
    const a = await guest(db, '2026-03-01')
    for (const d of ['2026-03-01', '2026-03-02', '2026-03-08']) activeOn(c, a.account, d)
    // Person B: first seen 1 March, never back.
    const b = await guest(db, '2026-03-01')
    activeOn(c, b.account, '2026-03-01')
    // Person C: first seen 5 March and back the next day. Day 7 has not happened yet.
    const cc = await guest(db, '2026-03-05')
    for (const d of ['2026-03-05', '2026-03-06']) activeOn(c, cc.account, d)
    // Person D: first seen 1 February, back on day 1, day 30 and on the last complete day.
    const d = await guest(db, '2026-02-01')
    for (const day of ['2026-02-01', '2026-02-02', '2026-03-03', '2026-03-09'])
      activeOn(c, d.account, day)
    // An earlier guest of D that later signed in to D. It must count as D, not as a second person.
    const dGuest = await guest(db, '2026-02-01')
    activeOn(c, dGuest.account, '2026-02-01')
    await db.sql.begin((tx) => aliasGuest(tx, digest(dGuest.secret), d.account))
    // An internal test account is active every day. It must never appear in the player report.
    const internal = await guest(db, '2026-03-01')
    await db.sql`update profiles set analytics_cohort='internal' where id=${internal.account}`
    for (let i = 1; i <= 9; i++) activeOn(c, internal.account, `2026-03-0${i}`)
    // Sessions: two for A, one for C.
    c.record({
      name: 'session_completed',
      account: a.account,
      mode: 'endless',
      value: 60,
      at: at('2026-03-02'),
    })
    c.record({
      name: 'session_completed',
      account: a.account,
      mode: 'endless',
      value: 180,
      at: at('2026-03-08'),
    })
    c.record({
      name: 'session_completed',
      account: cc.account,
      mode: 'duel',
      value: 300,
      at: at('2026-03-05'),
    })
    c.record({
      name: 'session_completed',
      account: internal.account,
      mode: 'endless',
      value: 9999,
      at: at('2026-03-05'),
    })
    // Respawns: A died twice and respawned once.
    for (const day of ['2026-03-02', '2026-03-08'])
      c.record({
        name: 'life_completed',
        account: a.account,
        detail: 'absorbed',
        value: 30,
        at: at(day),
      })
    c.record({ name: 'respawn', account: a.account, at: at('2026-03-02', 13) })
    // Ranked: A queued twice, matched once, left once.
    c.record({
      name: 'ranked_queue_entered',
      account: a.account,
      at: new Date('2026-03-08T10:00:00Z'),
    })
    c.record({
      name: 'ranked_match_found',
      account: a.account,
      at: new Date('2026-03-08T10:00:42Z'),
    })
    c.record({
      name: 'ranked_queue_entered',
      account: a.account,
      at: new Date('2026-03-08T11:00:00Z'),
    })
    c.record({
      name: 'ranked_queue_left',
      account: a.account,
      detail: 'queued',
      at: new Date('2026-03-08T11:01:00Z'),
    })
    // Shop: A and B viewed, nobody bought.
    for (const p of [a, b])
      c.record({ name: 'shop_viewed', account: p.account, at: at('2026-03-02') })
    await c.close()
    report = await analyticsReport(db.sql, range(), now, queue, 'development')
  })
  afterAll(async () => db?.close())

  it('counts active players per day and over rolling windows ending on the last complete day', () => {
    expect(report.range).toMatchObject({
      lastCompleteDay: '2026-03-09',
      environment: 'development',
    })
    const day = (d: string) => report.active.days.find((x) => x.day === d)
    expect(day('2026-03-01')).toEqual({ day: '2026-03-01', active: 2, new: 2, returning: 0 })
    expect(day('2026-02-01')).toEqual({ day: '2026-02-01', active: 1, new: 1, returning: 0 })
    expect(day('2026-03-09')).toEqual({ day: '2026-03-09', active: 1, new: 0, returning: 1 })
    expect(report.active.dau).toBe(1)
    // 3–9 March: A, C and D.
    expect(report.active.wau).toBe(3)
    // 8 February–9 March: A, B, C and D. The internal account and D's guest add nobody.
    expect(report.active.mau).toBe(4)
    expect(report.active.newPlayers).toBe(4)
    expect(report.active.returningPlayers).toBe(3)
  })

  it('builds day 1, 7 and 30 cohorts and leaves immature cells empty', () => {
    expect(report.retention.cohorts).toEqual([
      { day: '2026-02-01', size: 1, d1: 1, d7: 0, d30: 1 },
      { day: '2026-03-01', size: 2, d1: 1, d7: 1, d30: null },
      { day: '2026-03-05', size: 1, d1: 1, d7: null, d30: null },
    ])
    expect(report.retention.overall).toEqual({
      d1: { retained: 3, eligible: 4, rate: 0.75 },
      d7: { retained: 1, eligible: 3, rate: 0.3333 },
      d30: { retained: 1, eligible: 1, rate: 1 },
    })
  })

  it('reports session lengths, respawn rate, ranked abandonment, modes and shop conversion', () => {
    expect(report.sessions).toMatchObject({ count: 3, medianSeconds: 180, meanSeconds: 180 })
    expect(report.respawn).toEqual({ deaths: 2, respawns: 1, rate: 0.5 })
    expect(report.ranked).toMatchObject({
      participants: 1,
      entered: 2,
      found: 1,
      left: 1,
      abandonment: 0.5,
      medianWaitSeconds: 42,
    })
    expect(report.modes).toEqual([
      { mode: 'endless', sessions: 2, players: 1, seconds: 240 },
      { mode: 'duel', sessions: 1, players: 1, seconds: 300 },
    ])
    expect(report.shop).toMatchObject({ viewers: 2, buyers: 0, conversion: 0 })
  })

  it('reports internal test traffic only in its own cohort', async () => {
    const internal = await analyticsReport(db.sql, range('internal'), now, queue, 'development')
    expect(internal.active.mau).toBe(1)
    expect(internal.sessions.count).toBe(1)
    expect(internal.retention.cohorts).toEqual([
      { day: '2026-03-01', size: 1, d1: 1, d7: 1, d30: null },
    ])
  })

  it('validates ranges and exports formula-safe CSV', () => {
    for (const q of [
      { from: '2026-03-11', to: '2026-03-10' },
      { to: '2026-03-11' },
      { from: '2024-01-01', to: '2026-03-10' },
      { cohort: 'bots' },
      { from: '2026-3-1' },
    ])
      expect(() => reportRange(new URLSearchParams(q), now)).toThrow('UTC date range')
    expect(reportCsv(report, 'retention').split('\n').slice(0, 3)).toEqual([
      'cohort_day,size,d1_retained,d7_retained,d30_retained',
      '2026-02-01,1,1,0,1',
      '2026-03-01,2,1,1,',
    ])
    const hostile = {
      ...report,
      modes: [{ mode: '=HYPERLINK("x")', sessions: 1, players: 1, seconds: -5 }],
    }
    expect(reportCsv(hostile, 'modes').split('\n')[1]).toBe(`"'=HYPERLINK(""x"")",1,1,-5`)
    expect(() => reportCsv(report, 'nope')).toThrow()
  })
})

describe('analytics HTTP, identity and deletion', () => {
  let db: Db, auth: Identities, server: Server, base: string
  const links = new Map<string, string>()
  beforeAll(async () => {
    db = await testDatabase()
    auth = new Identities(db.sql, {
      origin: 'https://test.invalid',
      clans: true,
      mail: async (email, kind, url) => {
        links.set(kind + email, url.split('=').at(-1)!)
      },
    })
    const http = new AnalyticsHttp(
      db.repo,
      readAnalyticsOwners({ ANALYTICS_OWNER_EMAILS: 'Owner@test.invalid' }),
      'development',
    )
    server = createServer(
      (req, res) => void http.handle(new URL(req.url!, 'http://x').pathname, req, res),
    )
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Missing analytics endpoint')
    base = `http://127.0.0.1:${address.port}/analytics/`
  })
  afterAll(async () => {
    if (server?.listening) await new Promise<void>((r) => server.close(() => r()))
    await db?.close()
  })
  const cookie = (secret: string) => ({ cookie: 'mutant_guest=' + secret })
  async function register(email: string) {
    const g = await guest(db)
    await auth.email('verify', g.account, g.secret, email)
    const done = await auth.finish(
      'verify',
      g.account,
      g.secret,
      links.get('verify' + email)!,
      'a twelve character password',
    )
    return { account: g.account, secret: done.cookie }
  }
  const post = (
    path: string,
    body: unknown,
    secret?: string,
    headers: Record<string, string> = {},
  ) =>
    fetch(base + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Mutant-Request': '1',
        ...(secret ? cookie(secret) : {}),
        ...headers,
      },
      body: JSON.stringify(body),
    })

  it('shows the report and exports only to a signed-in owner and answers everyone else with 404', async () => {
    const owner = await register('owner@test.invalid'),
      player = await register('player@test.invalid'),
      visitor = await guest(db)
    const report = (secret?: string) =>
      fetch(base + 'report?from=2026-01-01', { headers: secret ? cookie(secret) : {} })
    for (const secret of [undefined, visitor.secret, player.secret, 'f'.repeat(64)])
      expect((await report(secret)).status).toBe(404)
    const ok = await report(owner.secret)
    expect(ok.status).toBe(200)
    expect(ok.headers.get('cache-control')).toBe('no-store')
    const body = (await ok.json()) as AnalyticsReport
    expect(body.range.environment).toBe('development')
    expect(
      (await (await fetch(base + 'owner', { headers: cookie(owner.secret) })).json()).owner,
    ).toBe(true)
    expect(
      (await (await fetch(base + 'owner', { headers: cookie(player.secret) })).json()).owner,
    ).toBe(false)
    const csv = await fetch(base + 'export?section=funnel', { headers: cookie(owner.secret) })
    expect(csv.headers.get('content-type')).toContain('text/csv')
    expect(csv.headers.get('content-disposition')).toMatch(
      /^attachment; filename="mutant-funnel-player-/,
    )
    expect((await csv.text()).startsWith('step,players\n')).toBe(true)
    expect(
      (await fetch(base + 'export?section=funnel', { headers: cookie(player.secret) })).status,
    ).toBe(404)
    expect(
      (await fetch(base + 'report?to=2999-01-01', { headers: cookie(owner.secret) })).status,
    ).toBe(400)
    // The registration was recorded inside its transaction, with no email in the event.
    const rows = await events(db, owner.account, 'account_registered')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.detail).toBe('email')
    const all = await db.sql`select key, detail, mode from analytics_events`
    expect(JSON.stringify(all)).not.toMatch(/@test\.invalid|twelve character/)
  })

  it('accepts valid browser batches once, refuses malformed ones and honours privacy signals', async () => {
    const g = await guest(db)
    const id = randomUUID()
    const batch = {
      events: [
        { id, name: 'shop_viewed' },
        { id: randomUUID(), name: 'cosmetic_previewed', detail: 'tidal-ink' },
      ],
    }
    expect((await post('events', batch, g.secret)).status).toBe(204)
    expect((await post('events', batch, g.secret)).status).toBe(204)
    await db.repo.analytics.flush()
    expect((await events(db, g.account, 'shop_viewed')).length).toBe(1)
    expect((await events(db, g.account, 'cosmetic_previewed'))[0]!.detail).toBe('tidal-ink')
    for (const bad of [
      { events: [{ id, name: 'cosmetic_purchased' }] },
      { events: [{ id: 'not-a-uuid', name: 'shop_viewed' }] },
      { events: [{ id, name: 'shop_viewed', detail: 'x' }] },
      { events: [{ id, name: 'cosmetic_previewed', detail: 'Free text!' }] },
      { events: [{ id, name: 'shop_viewed', email: 'a@b.c' }] },
      { events: [] },
    ])
      expect((await post('events', bad, g.secret)).status).toBe(400)
    expect((await post('events', batch, g.secret, { 'X-Mutant-Request': '' })).status).toBe(403)
    const quiet = await guest(db)
    expect(
      (
        await post(
          'events',
          { events: [{ id: randomUUID(), name: 'shop_viewed' }] },
          quiet.secret,
          { DNT: '1' },
        )
      ).status,
    ).toBe(204)
    expect(
      (
        await post(
          'events',
          { events: [{ id: randomUUID(), name: 'shop_viewed' }] },
          quiet.secret,
          { 'Sec-GPC': '1' },
        )
      ).status,
    ).toBe(204)
    await db.repo.analytics.flush()
    expect(await events(db, quiet.account, 'shop_viewed')).toHaveLength(0)
  })

  it('deletes recorded events on opt-out, stops new ones, and lets the browser mark only itself internal', async () => {
    const g = await guest(db)
    await post('events', { events: [{ id: randomUUID(), name: 'mission_viewed' }] }, g.secret)
    await db.repo.analytics.flush()
    expect((await events(db, g.account)).length).toBeGreaterThan(0)
    const off = await post('preferences', { enabled: false }, g.secret)
    expect(await off.json()).toEqual({ enabled: false, internal: false })
    expect(await events(db, g.account)).toHaveLength(0)
    await post('events', { events: [{ id: randomUUID(), name: 'mission_viewed' }] }, g.secret)
    await db.repo.analytics.flush()
    expect(await events(db, g.account)).toHaveLength(0)
    expect((await post('preferences', { internal: false }, g.secret)).status).toBe(400)
    expect((await post('preferences', { cohort: 'player' }, g.secret)).status).toBe(400)
    expect(
      await (await post('preferences', { enabled: true, internal: true }, g.secret)).json(),
    ).toEqual({
      enabled: true,
      internal: true,
    })
  })

  it('attributes a guest to the existing account it signs in to, and forgets both on account deletion', async () => {
    const owner = await register('alias@test.invalid')
    const visitor = await guest(db)
    db.repo.analytics.record({ name: 'shop_viewed', account: visitor.account })
    await db.repo.analytics.flush()
    // Signing in from the guest browser moves its earlier activity to the account's person.
    const signed = await auth.login(
      visitor.account,
      visitor.secret,
      'alias@test.invalid',
      'a twelve character password',
    )
    expect(
      await db.sql`select account from analytics_aliases where guest=${visitor.account}`,
    ).toEqual([{ account: owner.account }])
    expect(await db.repo.authenticate(signed.cookie)).toBe(owner.account)
    await auth.close(owner.account, signed.cookie, 'DELETE')
    expect(await events(db, owner.account)).toHaveLength(0)
    // The abandoned guest belonged to the same person, so its events go too.
    expect(await events(db, visitor.account)).toHaveLength(0)
    expect(
      await db.sql`select 1 from analytics_aliases where account=${owner.account}`,
    ).toHaveLength(0)
    // A late event for the closed account is dropped at flush.
    db.repo.analytics.record({ name: 'shop_viewed', account: owner.account })
    await db.repo.analytics.flush()
    expect(await events(db, owner.account)).toHaveLength(0)
  })
})
