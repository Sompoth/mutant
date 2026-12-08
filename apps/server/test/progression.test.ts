import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { readdir } from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  earnedDesigns,
  membershipDesigns,
  progressionRules,
  shopDesigns,
} from '@mutant-io/game-config'
import { testDatabase } from './database.js'
import type { LifeReceipt } from '../src/progression/contracts.js'
import { PostgresProgress } from '../src/progression/postgres.js'
import { ReceiptOutbox } from '../src/progression/outbox.js'
import { migrate, reconcile } from '../src/progression/schema.js'

describe('PostgreSQL progression', () => {
  let db: Awaited<ReturnType<typeof testDatabase>>, base: string
  let time = new Date('2026-02-03T23:58:00Z')
  const http = createServer((req, res) => void db.service.handle(req, res))
  beforeAll(async () => {
    db = await testDatabase(() => time)
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', r))
    const address = http.address()
    if (!address || typeof address === 'string') throw Error('Missing test endpoint')
    base = 'http://127.0.0.1:' + address.port + '/account/'
  })
  afterAll(async () => {
    if (http.listening) await new Promise<void>((r) => http.close(() => r()))
    await db?.close()
  })
  const post = (path: string, data: Record<string, unknown> = {}, cookie = '') =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mutant-Request': '1', cookie },
      body: JSON.stringify(data),
    })
  async function guest() {
    const secret = await db.repo.session()
    return { secret, account: await db.repo.authenticate(secret) }
  }
  function life(account: string, patch: Partial<LifeReceipt> = {}): LifeReceipt {
    return {
      id: randomUUID(),
      account,
      endedAt: time,
      seconds: 300,
      food: 100,
      humans: 0,
      bots: 1,
      peak: 250,
      rank: 3,
      events: 1,
      species: ['titan', 'predator'],
      ...patch,
    }
  }
  it('serializes paired bounty grants and retries across rooms and reversed accounts', async () => {
    const a = await guest(),
      b = await guest()
    const grants = [{ source: randomUUID(), role: 'bounty-hunt' as const, opponent: b.account }]
    const first = life(a.account, { food: 0, bots: 0, events: 0, species: [], seconds: 0, grants })
    await Promise.all([
      db.repo.record(first),
      db.repo.record(first),
      db.repo.record({ ...first, id: randomUUID() }),
    ])
    await db.repo.record({
      ...first,
      id: randomUUID(),
      account: b.account,
      grants: [{ source: randomUUID(), role: 'revenge', opponent: a.account }],
    })
    expect((await db.repo.profile(a.account)).coins).toBe(8)
    expect((await db.repo.profile(b.account)).coins).toBe(0)
    expect(await reconcile(db.sql)).toEqual([])
  })
  it('authenticates issued secrets, renews and revokes sessions and single-use admissions', async () => {
    const registered = await post('session'),
      header = registered.headers.get('set-cookie')!
    expect(header).toMatch(/HttpOnly/)
    expect(header).toMatch(/SameSite=Lax/)
    const cookie = header.split(';')[0]!,
      admission = await (await post('ticket', {}, cookie)).json()
    expect((await post('session', { nickname: 'Owner' })).status).toBe(400)
    expect((await post('equip', { item: 'field-scout' }, 'mutant_guest=Owner')).status).toBe(401)
    expect((await post('buy', { item: 'tidal-ink', price: 0 }, cookie)).status).toBe(400)
    expect((await post('buy', { item: 'unlisted' }, cookie)).status).toBe(400)
    expect((await post('equip', { item: 'tidal-ink' }, cookie)).status).toBe(403)
    expect((await post('buy', { item: 'tidal-ink' }, cookie)).status).toBe(409)
    const bound = await db.repo.admit(admission.ticket)
    expect(bound.account).toBeTruthy()
    await expect(db.repo.admit(admission.ticket)).rejects.toThrow(/expired/)
    const t2 = await (await post('ticket', {}, cookie)).json()
    expect((await post('session', {}, cookie)).headers.get('set-cookie')?.split(';')[0]).toBe(
      cookie,
    )
    expect((await post('logout', {}, cookie)).ok).toBe(true)
    await expect(db.repo.admit(t2.ticket)).rejects.toThrow(/expired/)
    expect((await fetch(base + 'profile', { headers: { cookie } })).status).toBe(401)
    const next = await guest()
    const later = new PostgresProgress(db.sql, () => new Date(time.getTime() + 31 * 86400000))
    await expect(later.authenticate(next.secret)).rejects.toThrow(/expired/)
    expect((await post('development-crystals', {}, 'mutant_guest=' + next.secret)).status).toBe(404)
  })
  it('deduplicates life and mission rewards, tracks bots and records, and resets on UTC midnight', async () => {
    const { account } = await guest(),
      receipt = life(account, { bestStreak: 1, bestMulti: 1, escapes: 1 })
    await Promise.all([db.repo.record(receipt), db.repo.record(receipt)])
    const p = await db.repo.profile(account)
    expect(p.stats).toEqual({
      lives: 1,
      seconds: 300,
      food: 100,
      humans: 0,
      bots: 1,
      peak: 250,
      bestRank: 3,
      bestSeconds: 300,
      bestStreak: 1,
      bestMulti: 1,
      escapes: 1,
      events: 1,
    })
    expect(p.xp).toBe(61)
    expect(p.coins).toBe(15)
    expect(p.achievements).toEqual(expect.arrayContaining(['forager', 'escape']))
    // A first-day account receives three easy missions. This life completes at least one.
    expect(p.missions.map((m) => m.difficulty)).toEqual(['easy', 'easy', 'easy'])
    const done = p.missions.find((m) => m.state === 'complete')!,
      open = p.missions.find((m) => m.state === 'active')
    if (open) await expect(db.repo.claim(account, p.day, open.mission)).rejects.toThrow(/progress/)
    await Promise.all([
      db.repo.claim(account, p.day, done.mission),
      db.repo.claimMission(account, done.key),
    ])
    expect((await db.repo.profile(account)).coins).toBe(15 + done.coins)
    time = new Date('2026-02-04T00:00:01Z')
    const day2 = await db.repo.profile(account)
    expect(day2.missions.every((m) => m.state === 'active' && m.progress === 0)).toBe(true)
    await expect(db.repo.claim(account, p.day, done.mission)).rejects.toThrow(/changed/)
    await db.repo.record(receipt)
    expect((await db.repo.profile(account)).stats.lives).toBe(1)
    await db.repo.record(life(account, { humans: 1000, bots: 0 }))
    const capped = await db.repo.profile(account)
    expect(capped.coins - day2.coins).toBe(progressionRules.dailyGameplayCoins)
    expect(capped.xp - day2.xp).toBe(progressionRules.dailyGameplayXp)
    await db.repo.record(life(account, { humans: 10 }))
    expect((await db.repo.profile(account)).coins).toBe(capped.coins)
  })
  it('serializes concurrent spend, preserves ownership and reconciles the append-only ledger', async () => {
    const { account } = await guest(),
      other = await guest()
    await db.repo.record(life(account))
    const attempts = await Promise.allSettled([
      db.repo.buy(account, 'spore-drift'),
      db.repo.buy(account, 'hello-spore'),
    ])
    expect(attempts.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const p = await db.repo.profile(account),
      bought = p.owned.find((id) => id !== 'field-scout')!
    await Promise.all([db.repo.buy(account, bought), db.repo.buy(account, bought)])
    expect((await db.repo.profile(account)).coins).toBe(p.coins)
    await db.repo.equip(account, bought, false)
    expect(Object.values((await db.repo.profile(account)).equipped)).toContain(bought)
    expect((await db.repo.profile(other.account)).owned).toEqual(['field-scout'])
    await expect(db.repo.equip(other.account, bought, false)).rejects.toThrow(/Own this/)
    await db.repo.equip(account, bought, true)
    expect((await db.repo.profile(account)).crystals).toBe(0)
    await expect(
      db.sql`update currency_ledger set amount=amount where account=${account}`,
    ).rejects.toThrow(/append only/)
    expect(await reconcile(db.sql)).toHaveLength(0)
    await Promise.all([migrate(db.sql), migrate(db.sql)])
    expect(await db.sql`select version from schema_versions where version=8`).toHaveLength(1)
    // Twelve original designs, plus the Stage 10.5 storefront in its own currencies.
    expect(await db.sql`select id from cosmetic_catalog where currency='coins'`).toHaveLength(
      12 + shopDesigns.filter((d) => d.currency !== 'crystals').length,
    )
    expect(await db.sql`select id from cosmetic_catalog where currency='crystals'`).toHaveLength(
      shopDesigns.filter((d) => d.currency === 'crystals').length,
    )
    // Battle Pass, event, ranked and membership designs: only earned, never bought.
    expect(await db.sql`select id from cosmetic_catalog where currency='pass'`).toHaveLength(
      18 + earnedDesigns.length + membershipDesigns.length,
    )
  })
  it('recovers a durably queued life after a real failed transaction, including an ambiguous replay', async () => {
    const { account } = await guest(),
      receipt = life(account, { food: 197 })
    await db.sql`alter table life_receipts add constraint test_storage_failure check(food<>197) not valid`
    let committed = false
    db.service.outbox.enqueue(receipt, () => {
      committed = true
    })
    await db.service.outbox.flush()
    expect(committed).toBe(false)
    expect((await db.repo.profile(account)).stats.lives).toBe(0)
    expect(await readdir(db.directory)).toContain(receipt.id + '.json')
    await db.service.outbox.close()
    await db.sql`alter table life_receipts drop constraint test_storage_failure`
    await db.repo.record(receipt) // Commit reached the database before the original acknowledgement.
    const fresh = new ReceiptOutbox(db.repo, db.directory)
    await fresh.flush()
    await fresh.close()
    expect(await readdir(db.directory)).toEqual([])
    const p = await db.repo.profile(account)
    expect(p.stats.lives).toBe(1)
    expect(p.coins).toBeGreaterThan(0)
    expect(await reconcile(db.sql)).toHaveLength(0)
  })
})

it('recovers a rated result after storage failure and serializes overlapping matches', async () => {
  const db = await testDatabase()
  try {
    const a = await db.repo.authenticate(await db.repo.session()),
      b = await db.repo.authenticate(await db.repo.session())
    const receipt = {
      kind: 'duel' as const,
      id: randomUUID(),
      accounts: [a, b] as const,
      firstScore: 1 as const,
    }
    await db.sql`alter table duel_results add constraint test_rank_storage check(first_rating<>1016) not valid`
    let saved = false
    db.service.outbox.enqueue(receipt, () => {
      saved = true
    })
    await db.service.outbox.flush()
    expect(saved).toBe(false)
    expect(await readdir(db.directory)).toContain(receipt.id + '.json')
    expect(
      (await db.sql`select duel_rating from profiles where id=${a}`)[0]!.duel_rating,
    ).toBeNull()
    await db.service.outbox.close()
    await db.sql`alter table duel_results drop constraint test_rank_storage`
    await db.repo.recordDuel(receipt)
    const recovered = new ReceiptOutbox(db.repo, db.directory)
    await recovered.flush()
    await recovered.close()
    expect(await readdir(db.directory)).toEqual([])
    const other = {
      ...receipt,
      id: randomUUID(),
      accounts: [b, a] as const,
      firstScore: 0.5 as const,
    }
    await Promise.all([
      db.repo.recordDuel(receipt),
      db.repo.recordDuel(other),
      db.repo.recordDuel(other),
    ])
    expect(await db.sql`select id from duel_results`).toHaveLength(2)
    const rating = await db.sql`select sum(duel_rating)::int as total from profiles`
    expect(rating[0]!.total).toBe(2000)
    expect(await reconcile(db.sql)).toEqual([])
    expect(await db.sql`select id from life_receipts`).toHaveLength(0)
  } finally {
    await db.close()
  }
})
