import { randomUUID } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { ReceiptOutbox } from '../src/progression/outbox.js'
import { migrate } from '../src/progression/schema.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { duelRatingChange, rankedDefaults, ratingTier, tierNames } from '@mutant-io/game-config'
import { RankedQueue } from '../src/ranked/queue.js'
import { SeasonalRatings } from '../src/ranked/ratings.js'
import { readRankedSettings } from '../src/ranked/config.js'
import { testDatabase } from './database.js'
import { digest } from '../src/progression/tokens.js'
import { propose, queuePlayer, rankedPlayer } from './ranked-fixture.js'

it('selects K independently at both boundaries and uses all seven tiers', () => {
  const s = readRankedSettings({})
  expect([0, 9, 10, 99, 100].map((n) => duelRatingChange(1000, 1000, n, 1, s))).toEqual([
    { delta: 20, k: 40 },
    { delta: 20, k: 40 },
    { delta: 16, k: 32 },
    { delta: 16, k: 32 },
    { delta: 8, k: 16 },
  ])
  expect([999, 1000, 1200, 1400, 1600, 1800, 2000].map((n) => ratingTier(n, 10, s))).toEqual(
    tierNames,
  )
  expect(ratingTier(3000, 9, s)).toBe('Unranked')
  expect(duelRatingChange(1000, 1000, 10, 0.5, s).delta).toBe(0)
  expect(duelRatingChange(800, 1800, 1, 1, s).delta).toBeGreaterThan(20)
  expect(
    readRankedSettings({ RANKED_STARTING_RATING: '1234', RANKED_PLACEMENT_K: '50' }),
  ).toMatchObject({ startingRating: 1234, placementK: 50 })
  expect(() => readRankedSettings({ RANKED_TIER_FLOORS: '1,3,2' })).toThrow()
})
describe('seasonal ranked authority', () => {
  let db: Awaited<ReturnType<typeof testDatabase>>, queue: RankedQueue
  let rooms: number
  beforeEach(async () => {
    db = await testDatabase()
    rooms = 0
    queue = new RankedQueue(
      db.repo.rankings,
      'west',
      () => false,
      async (key) => {
        expect(queue.claimCreation(key)).toBeTruthy()
        expect(queue.claimCreation(key)).toBeUndefined()
        return 'fixture-' + ++rooms
      },
    )
  })
  afterEach(async () => {
    await queue.close()
    await db.close()
  })
  it('enforces party, account, region, latency and relationship eligibility and widens the skill window', async () => {
    const [a, b] = await Promise.all([rankedPlayer(db), rankedPlayer(db)])
    const join = (mode: string, region: string, add: number) => {
      const p = queue.probe(a.account, a.binding)
      return queue.join(a.account, a.binding, mode, region, p.challenge, performance.now() + add)
    }
    await expect(join('ranked-survival', 'west', 0)).rejects.toThrow(/unavailable/)
    await expect(join('ranked-duel', 'east', 0)).rejects.toThrow(/unavailable/)
    await expect(join('ranked-duel', 'west', 2000)).rejects.toThrow(/latency/)
    const guest = await db.repo.session(),
      id = await db.repo.authenticate(guest)
    await expect(
      queuePlayer(queue, { account: id, secret: guest, binding: digest(guest) }),
    ).rejects.toThrow(/verified/)
    const group = randomUUID()
    await db.sql`insert into social_groups(id,kind) values(${group},'party')`
    await db.sql`insert into group_members(kind,group_id,account,role) values('party',${group},${a.account},'leader'),('party',${group},${b.account},'member')`
    await expect(queuePlayer(queue, a)).rejects.toThrow(/party/)
    await db.sql`delete from social_groups where id=${group}`
    await db.sql`insert into competitive_ratings(account,mode,season,rating) values(${b.account},'ranked-duel','season-1',1200)`
    await Promise.all([queuePlayer(queue, a), queuePlayer(queue, b)])
    await queue.dispatch()
    expect((await queue.status(a.account, a.binding)).phase).toBe('waiting')
    await db.sql`update ranked_queue set joined_at=now()-interval '100 seconds',touched=now()`
    await db.sql`insert into blocks(actor,target) values(${a.account},${b.account})`
    await queue.dispatch()
    expect((await queue.status(b.account, b.binding)).phase).toBe('waiting')
    await db.sql`delete from blocks`
    await db.sql`insert into relations(a,b,requester,accepted) values(least(${a.account}::uuid,${b.account}::uuid),greatest(${a.account}::uuid,${b.account}::uuid),${a.account},true)`
    await queue.dispatch()
    expect((await queue.status(b.account, b.binding)).phase).toBe('waiting')
    await db.sql`delete from relations`
    await queue.dispatch()
    expect((await queue.status(b.account, b.binding)).phase).toBe('ready')
  })
  it('serializes duplicate searches, simultaneous proposals and acceptances, and recovers cancellation and ready expiry', async () => {
    const [a, b, c, d] = await Promise.all([
      rankedPlayer(db),
      rankedPlayer(db),
      rankedPlayer(db),
      rankedPlayer(db),
    ])
    await Promise.all([
      queuePlayer(queue, a),
      queuePlayer(queue, a),
      queuePlayer(queue, b),
      queuePlayer(queue, c),
      queuePlayer(queue, d),
    ])
    const other = new RankedQueue(db.repo.rankings, 'east', () => false)
    try {
      await expect(queuePlayer(other, a)).rejects.toThrow(/already/)
    } finally {
      await other.close()
    }
    await Promise.all([queue.dispatch(), queue.dispatch()])
    await queue.dispatch()
    const players = [a, b, c, d],
      checks = await Promise.all(players.map((p) => queue.status(p.account, p.binding)))
    expect(new Set(checks.map((v) => v.matchId)).size).toBe(2)
    await Promise.all(
      players.flatMap((p, i) => [
        queue.accept(p.account, p.binding, checks[i]!.matchId),
        queue.accept(p.account, p.binding, checks[i]!.matchId),
      ]),
    )
    expect(rooms).toBe(2)
    expect(await db.sql`select id from ranked_matches where phase='reserved'`).toHaveLength(2)
    const first = (await queue.status(a.account, a.binding)).entry!
    expect(queue.validGrant(first.grant)).toBe(true)
    const seat = {
      account: b.account,
      sessionDigest: b.binding,
      expiresAt: Date.now() + 30000,
      appearance: {},
    }
    await expect(
      queue.enter({ id: checks[0]!.matchId!, season: 'season-1' }, first.id, first.grant, seat),
    ).rejects.toThrow()
    for (const id of new Set(checks.map((q) => q.matchId!))) await queue.void(id, 'server-failure')
    const id = await propose(queue, a, b)
    await queue.accept(a.account, a.binding, id)
    await db.sql`update ranked_matches set deadline=now() where id=${id}`
    await expect(queue.accept(b.account, b.binding, id)).rejects.toThrow()
    await queue.dispatch()
    expect((await queue.status(a.account, a.binding)).phase).toBe('waiting')
    expect((await queue.status(b.account, b.binding)).phase).toBe('idle')
    await queue.cancel(a.account, a.binding, null)
    expect((await queue.status(a.account, a.binding)).phase).toBe('idle')
    const next = await propose(queue, a, b)
    await queue.cancel(b.account, b.binding, next)
    expect((await queue.status(a.account, a.binding)).phase).toBe('waiting')
    await expect(queue.cancel(a.account, a.binding, id)).rejects.toThrow()
  })
  it('settles once, rolls back both rows on failure, reverses exactly once and separates seasons and modes', async () => {
    const [a, b] = await Promise.all([rankedPlayer(db), rankedPlayer(db)])
    const id = await propose(queue, a, b)
    await Promise.all([
      queue.accept(a.account, a.binding, id),
      queue.accept(b.account, b.binding, id),
    ])
    for (const p of [a, b]) {
      const e = (await queue.status(p.account, p.binding)).entry!,
        admission = {
          account: p.account,
          sessionDigest: p.binding,
          expiresAt: Date.now() + 30000,
          appearance: {},
        }
      await queue.enter({ id, season: 'season-1' }, e.id, e.grant, admission)
      await expect(
        queue.enter({ id, season: 'season-1' }, e.id, e.grant, admission),
      ).rejects.toThrow()
    }
    const receipt = {
      kind: 'duel' as const,
      season: 'season-1',
      id,
      endedAtMs: Date.now(),
      accounts: [b.account, a.account] as const,
      firstScore: 1 as const,
    }
    for (const bad of [
      { ...receipt, endedAtMs: 0 },
      { ...receipt, endedAtMs: Date.now() + 86400000 },
      { ...receipt, season: 'next' },
      { ...receipt, accounts: [randomUUID(), a.account] as const },
    ]) {
      await db.repo.recordDuel(bad)
    }
    await db.sql`update ranked_matches set mode='ranked-survival' where id=${id}`
    await db.repo.recordDuel(receipt)
    expect(await db.sql`select seq from competitive_history`).toHaveLength(0)
    await db.sql`update ranked_matches set mode='ranked-duel' where id=${id}`
    await db.sql`alter table competitive_history add constraint simulate_failure check(after_rating<>1020) not valid`
    await expect(db.repo.recordDuel(receipt)).rejects.toThrow()
    expect(await db.sql`select * from competitive_ratings`).toHaveLength(0)
    db.service.outbox.onRetry = () => {}
    db.service.outbox.enqueue(receipt)
    await db.service.outbox.close()
    expect(await readdir(db.directory)).toContain(id + '.json')
    await db.sql`alter table competitive_history drop constraint simulate_failure`
    const recovered = new ReceiptOutbox(db.repo, db.directory)
    try {
      await recovered.flush()
    } finally {
      await recovered.close()
    }
    expect(await readdir(db.directory)).not.toContain(id + '.json')
    await Promise.all(Array.from({ length: 8 }, () => db.repo.recordDuel(receipt)))
    expect(await db.sql`select seq from competitive_history`).toHaveLength(2)
    expect(await queue.ratings.profile(b.account, b.binding, 'ranked-duel', 'west')).toMatchObject({
      wins: 1,
      rating: 1020,
      placements: 1,
    })
    expect(
      await queue.ratings.profile(a.account, a.binding, 'ranked-survival', 'west'),
    ).toMatchObject({ wins: 0, rating: 1000, eligible: true })
    // Changing a running process's bootstrap identifier cannot override the persisted calendar.
    const other = new SeasonalRatings(db.sql, { ...rankedDefaults, season: 'next' })
    expect(await other.profile(b.account, b.binding, 'ranked-duel', 'west')).toMatchObject({
      season: 'season-1',
      rating: 1020,
      placements: 1,
    })
    await Promise.all([queuePlayer(queue, a), queuePlayer(queue, b)])
    await queue.dispatch()
    expect((await queue.status(a.account, a.binding)).phase).toBe('waiting')
    await Promise.all([
      queue.ratings.invalidate(id, 'invalid series'),
      queue.ratings.invalidate(id, 'invalid series'),
      db.repo.recordDuel(receipt),
    ])
    expect(await db.sql`select seq from competitive_history`).toHaveLength(4)
    expect(await queue.ratings.profile(b.account, b.binding, 'ranked-duel', 'west')).toMatchObject({
      wins: 0,
      rating: 1000,
      placements: 0,
    })
    expect(await db.sql`select account from currency_ledger`).toHaveLength(0)
  })
  it('replays an on-time rated draw after lease recovery and keeps a manually voided lease closed', async () => {
    const [a, b, c, d] = await Promise.all([
      rankedPlayer(db),
      rankedPlayer(db),
      rankedPlayer(db),
      rankedPlayer(db),
    ])
    for (const [left, right, invalidated] of [
      [a, b, false],
      [c, d, true],
    ] as const) {
      const id = await propose(queue, left, right)
      await Promise.all([
        queue.accept(left.account, left.binding, id),
        queue.accept(right.account, right.binding, id),
      ])
      for (const p of [left, right]) {
        const entry = (await queue.status(p.account, p.binding)).entry!
        await queue.enter({ id, season: queue.rules.season }, entry.id, entry.grant, {
          account: p.account,
          sessionDigest: p.binding,
          expiresAt: Date.now() + 30000,
          appearance: {},
        })
      }
      const [lease] =
        await db.sql`update ranked_matches set played_at=now()-interval '1 minute',deadline=now()-interval '1 second' where id=${id} returning deadline`
      await queue.dispatch()
      const receipt = {
        kind: 'duel' as const,
        id,
        season: queue.rules.season,
        accounts: [left.account, right.account] as const,
        firstScore: 0.5 as const,
        endedAtMs: new Date(lease!.deadline).getTime() - 1,
      }
      if (invalidated) await queue.ratings.invalidate(id, 'reviewed no contest')
      await Promise.all([db.repo.recordDuel(receipt), db.repo.recordDuel(receipt)])
      const rows =
        await db.sql`select reason,before_rating,after_rating from competitive_history where match_id=${id}`
      if (invalidated) expect(rows).toHaveLength(0)
      else
        expect(rows).toMatchObject([
          { reason: 'draw', before_rating: 1000, after_rating: 1000 },
          { reason: 'draw', before_rating: 1000, after_rating: 1000 },
        ])
    }
    await expect(db.sql`update competitive_history set k=0`).rejects.toThrow(/append only/)
  })
  it('waits for regional capacity and rolls back failed room creation', async () => {
    await queue.close()
    let slots = 0,
      attempts = 0
    queue = new RankedQueue(
      db.repo.rankings,
      'west',
      () => false,
      async () => {
        attempts++
        throw Error('Test reservation failure')
      },
      () => slots,
    )
    const [a, b] = await Promise.all([rankedPlayer(db), rankedPlayer(db)])
    await Promise.all([queuePlayer(queue, a), queuePlayer(queue, b)])
    await queue.dispatch()
    expect((await queue.status(a.account, a.binding)).phase).toBe('waiting')
    slots = 1
    await queue.dispatch()
    const id = (await queue.status(a.account, a.binding)).matchId!
    await queue.accept(a.account, a.binding, id)
    await expect(queue.accept(b.account, b.binding, id)).rejects.toThrow(/reserved/)
    expect(attempts).toBe(1)
    expect(await db.sql`select phase,reason from ranked_matches where id=${id}`).toMatchObject([
      { phase: 'void', reason: 'allocation-failed' },
    ])
    expect((await queue.status(a.account, a.binding)).phase).toBe('idle')
    expect(await db.sql`select seq from competitive_history`).toHaveLength(0)
  })
  it('widens mutual latency tolerances but retains the rolling pair limit across seasons', async () => {
    const [a, b] = await Promise.all([rankedPlayer(db), rankedPlayer(db)])
    await queuePlayer(queue, a)
    const p = queue.probe(b.account, b.binding)
    await queue.join(
      b.account,
      b.binding,
      'ranked-duel',
      'west',
      p.challenge,
      performance.now() + 400,
    )
    await queue.dispatch()
    expect((await queue.status(a.account, a.binding)).phase).toBe('waiting')
    await db.sql`update ranked_queue set joined_at=now()-interval '2 minutes'`
    const previous = randomUUID()
    for (const [id, hours] of [
      [previous, 2],
      [randomUUID(), 1],
    ] as const)
      await db.sql`insert into ranked_matches(id,mode,season,region,host,a,b,phase,rules,deadline,played_at) values(${id},'ranked-duel','old','west',${randomUUID()},${b.account},${a.account},'completed','{}',now(),now()-${hours}*interval '1 hour')`
    await queue.dispatch()
    expect((await queue.status(a.account, a.binding)).phase).toBe('waiting')
    await db.sql`update ranked_matches set played_at=now()-interval '25 hours' where id=${previous}`
    await queue.dispatch()
    const check = await queue.status(a.account, a.binding)
    expect(check.phase).toBe('ready')
    expect(await queue.ratings.invalidate(check.matchId!, 'fixture no contest')).toBe(true)
    await expect(queue.accept(a.account, a.binding, check.matchId!)).rejects.toThrow()
    expect((await queue.status(b.account, b.binding)).phase).toBe('idle')
    // A new worker must let owners recover when the old host no longer sends heartbeats.
    await queuePlayer(queue, a)
    await db.sql`update ranked_queue set host=${randomUUID()},touched=now()-interval '5 minutes'`
    expect((await queue.status(a.account, a.binding)).phase).toBe('idle')
  })
  it('respects an opponent cooldown longer than the daily counting window', async () => {
    await queue.close()
    queue = new RankedQueue(
      new SeasonalRatings(db.sql, { ...rankedDefaults, repeatMinutes: 2880 }),
      'west',
      () => false,
    )
    const [a, b] = await Promise.all([rankedPlayer(db), rankedPlayer(db)])
    const prior = randomUUID()
    await db.sql`insert into ranked_matches(id,mode,season,region,host,a,b,phase,rules,deadline,played_at) values(${prior},'ranked-duel','previous','west',${randomUUID()},${a.account},${b.account},'completed','{}',now(),now()-interval '25 hours')`
    await Promise.all([queuePlayer(queue, a), queuePlayer(queue, b)])
    await queue.dispatch()
    expect((await queue.status(a.account, a.binding)).phase).toBe('waiting')
    await db.sql`update ranked_matches set played_at=now()-interval '49 hours' where id=${prior}`
    await queue.dispatch()
    expect((await queue.status(a.account, a.binding)).phase).toBe('ready')
  })
  it('migrates existing duel totals to preseason and preserves delayed legacy receipts', async () => {
    const [a, b] = await Promise.all([rankedPlayer(db), rankedPlayer(db)])
    // This suite owns a newly created, isolated schema. Recreate its v8 state with real results.
    await db.sql`drop table survival_awards,survival_seats,ranked_team_seats,competitive_history,ranked_queue,ranked_matches,competitive_ratings`
    await db.sql`delete from schema_versions where version in (9,10,11)`
    await db.sql`update profiles set duel_rating=case when id=${a.account} then 1012 else 988 end`
    await db.sql`insert into duel_results values(${randomUUID()},${a.account},${b.account},1,1012,988)`
    await migrate(db.sql)
    const legacy = {
      kind: 'duel' as const,
      id: randomUUID(),
      accounts: [a.account, b.account] as const,
      firstScore: 0.5 as const,
    }
    await Promise.all([db.repo.recordDuel(legacy), db.repo.recordDuel(legacy)])
    expect(
      await db.sql`select wins,losses,draws from competitive_ratings where season='preseason' order by wins desc`,
    ).toMatchObject([
      { wins: 1, losses: 0, draws: 1 },
      { wins: 0, losses: 1, draws: 1 },
    ])
    expect(await queue.ratings.profile(a.account, a.binding, 'ranked-duel', 'west')).toMatchObject({
      placements: 0,
      rating: 1000,
      history: [],
    })
  })
  it('paginates placed standings with profile visibility and friend and block filters', async () => {
    const rules = { ...rankedDefaults, pageSize: 1 },
      r = new SeasonalRatings(db.sql, rules)
    const [a, b, c] = await Promise.all([rankedPlayer(db), rankedPlayer(db), rankedPlayer(db)])
    for (const [i, p] of [a, b, c].entries()) {
      await db.sql`update social_players set label=${'Player ' + i},visibility=${i === 2 ? 'friends' : 'public'} where account=${p.account}`
      await db.sql`insert into competitive_ratings(account,mode,season,rating,wins) values(${p.account},'ranked-duel','season-1',${1400 + i * 200},10)`
    }
    expect(await r.board(a.account, 'ranked-duel', 1, 'public')).toMatchObject({
      hasMore: true,
      rows: [{ place: 1, name: 'Player 1', rank: 'Diamond' }],
    })
    expect(await r.board(a.account, 'ranked-duel', 2, 'public')).toMatchObject({
      hasMore: false,
      rows: [{ place: 2, name: 'Player 0' }],
    })
    await db.sql`insert into relations(a,b,requester,accepted) values(least(${a.account}::uuid,${c.account}::uuid),greatest(${a.account}::uuid,${c.account}::uuid),${a.account},true)`
    expect((await r.board(a.account, 'ranked-duel', 1, 'friends')).rows[0]?.name).toBe('Player 2')
    await db.sql`insert into blocks(actor,target) values(${b.account},${a.account})`
    expect((await r.board(a.account, 'ranked-duel', 1, 'public')).hasMore).toBe(false)
  })
})
