import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { dayMs, genesisSeason, seasonStatus, xpLevel } from '@mutant-io/game-config'
import { Arena } from '@mutant-io/simulation'
import { dropShopSchema, testDatabase } from './database.js'
import { ArenaPeer } from './peer.js'
import { createGameServer } from '../src/server.js'
import { initialSeason, scheduleSeason, seasonAt } from '../src/progression/season-calendar.js'
import { reconcile, reconcileSeasonXp } from '../src/progression/schema.js'
import { PostgresProgress } from '../src/progression/postgres.js'
import { recordEntitlement } from '../src/progression/entitlements.js'
import type { LifeReceipt } from '../src/progression/contracts.js'
import { RankedQueue } from '../src/ranked/queue.js'
import { propose, rankedPlayer, queuePlayer } from './ranked-fixture.js'

function publicLife(account: string, at: Date, extra: Partial<LifeReceipt> = {}): LifeReceipt {
  return {
    id: randomUUID(),
    account,
    mode: 'public',
    endedAt: at,
    startedAtMs: at.getTime(),
    seconds: 300,
    activeSeconds: 300,
    food: 300,
    humans: 0,
    bots: 0,
    rank: 1,
    peak: 300,
    events: 1,
    objectives: 1,
    species: ['titan'],
    ...extra,
  }
}
async function fixture() {
  const today = Date.parse(new Date().toISOString().slice(0, 10))
  let now = new Date(today - 45 * dayMs)
  const clock = () => now,
    db = await testDatabase(clock)
  const first = (await seasonAt(db.sql, now))!
  const second = { ...genesisSeason(new Date(first.endsAt), 'season-2'), name: 'Second Culture' }
  second.rules.seasonalXpPercent = 50
  second.rules.battlePass.percent = 25
  second.rules.ranked.carryPercent = 25
  second.rules.catalog = ['field-scout']
  await scheduleSeason(db.sql, second)
  const set = (date: Date | string | number) => {
    now = new Date(date)
  }
  set(today - 1000)
  return { db, clock, set, first, second, today }
}
it('uses all six half-open UTC states, persists configuration and excludes overlapping schedules under concurrency', async () => {
  const { db, first, second, set, clock } = await fixture()
  try {
    for (const [at, status] of [
      [Date.parse(first.upcomingAt) - 1, 'scheduled'],
      [first.upcomingAt, 'upcoming'],
      [first.startsAt, 'active'],
      [first.endingAt, 'ending-soon'],
      [first.endsAt, 'completed'],
      [first.claimUntil, 'archived'],
    ] as const) {
      expect(seasonStatus(first, new Date(at).getTime())).toBe(status)
    }
    expect(Date.parse(first.endsAt) - Date.parse(first.startsAt)).toBe(45 * dayMs)
    expect(initialSeason(clock(), first.id, undefined, JSON.stringify(first))).toEqual(first)
    expect(() => initialSeason(clock(), second.id, undefined, JSON.stringify(first))).toThrow(
      /bootstrap/,
    )
    set(Date.parse(first.startsAt) - 1)
    expect(await seasonAt(db.sql, clock())).toBeNull()
    set(first.endsAt)
    expect((await seasonAt(db.sql, clock()))?.id).toBe(second.id)
    const third = genesisSeason(new Date(second.endsAt), 'season-3')
    const writes = await Promise.allSettled([
      scheduleSeason(db.sql, third),
      scheduleSeason(db.sql, { ...third, id: 'overlap' }),
    ])
    expect(writes.filter((w) => w.status === 'fulfilled')).toHaveLength(1)
    await expect(scheduleSeason(db.sql, { ...third, startsAt: '2026-12-01' })).rejects.toThrow(
      /UTC/,
    )
    await expect(
      scheduleSeason(db.sql, {
        ...third,
        rules: { ...third.rules, ranked: { ...third.rules.ranked, carryPercent: 101 } },
      }),
    ).rejects.toThrow(/Invalid/)
    expect(await db.sql`select id from seasons`).toHaveLength(3)
    expect(xpLevel(219, { first: 100, increment: 20 })).toEqual({ level: 2, floor: 100, next: 220 })
    expect(xpLevel(220, { first: 100, increment: 20 })).toEqual({ level: 3, floor: 220, next: 360 })
  } finally {
    await db.close()
  }
})
it('serializes concurrent XP and currency rewards, keeps permanent property, and honors grace and catalog limits across restart', async () => {
  const { db, set, clock, first, second } = await fixture()
  try {
    const secret = await db.repo.session(),
      owner = await db.repo.authenticate(secret)
    const life = publicLife(owner, clock()),
      secondLife = { ...life, id: randomUUID() }
    await Promise.all([db.repo.record(life), db.repo.record(life), db.repo.record(secondLife)])
    const before = await db.repo.profile(owner)
    expect(before.xp).toBe(196)
    expect(before.seasons!.current).toMatchObject({ xp: 196, passXp: 196, passTier: 1 })
    expect(before.level).toBe(2)
    await db.repo.buy(owner, 'tidal-ink')
    await db.repo.equip(owner, 'tidal-ink', false)
    await recordEntitlement(db.sql, {
      source: randomUUID(),
      account: owner,
      product: 'skin.existing',
      startsAt: clock(),
      endsAt: null,
      reason: 'purchased before rollover',
    })
    const baseline = await db.repo.profile(owner)
    set(first.endsAt)
    const newSeason = await db.repo.profile(owner)
    expect(newSeason.seasons!.active?.id).toBe(second.id)
    expect(newSeason.seasons!.current).toMatchObject({ xp: 0, passXp: 0 })
    expect(newSeason).toMatchObject({
      level: baseline.level,
      xp: baseline.xp,
      coins: baseline.coins,
      owned: baseline.owned,
      equipped: baseline.equipped,
      achievements: baseline.achievements,
    })
    await expect(db.repo.buy(owner, 'orchid-vein')).rejects.toThrow(/catalog/)
    expect(newSeason.catalog.map((i) => i.id)).toContain('tidal-ink')
    const weekly = 'week/6/forage',
      daily = 'daily/' + baseline.day + '/survive'
    // Earnings vested before 10.4 remain claimable from the season through its grace period.
    await db.sql`insert into daily_earnings(account,day,mission,season,xp,coins) values(${owner},${baseline.day},'survive',${first.id},25,12)`
    await Promise.all(Array.from({ length: 8 }, () => db.repo.claimSeason(owner, first.id, weekly)))
    await Promise.all([
      db.repo.claimSeason(owner, first.id, daily),
      db.repo.claimSeason(owner, first.id, daily),
    ])
    await Promise.all([
      db.repo.claimSeason(owner, first.id, 'milestone/first-culture'),
      db.repo.claimSeason(owner, first.id, 'milestone/first-culture'),
    ])
    const restored = await new PostgresProgress(db.sql, clock).profile(owner)
    expect(restored).toMatchObject({
      xp: baseline.xp + 45 + 25,
      coins: baseline.coins + 8 + 12 + 5,
    })
    expect(restored.seasons!.claimableSeasons[0]).toMatchObject({ xp: 266, passXp: 266 })
    expect(await db.sql`select * from season_claims where account=${owner}`).toHaveLength(2)
    expect(await db.sql`select * from entitlement_grants where account=${owner}`).toHaveLength(1)
    const after = publicLife(owner, clock())
    await db.repo.record(after)
    const fresh = await db.repo.profile(owner)
    expect(fresh.seasons!.current).toMatchObject({ xp: 49, passXp: 24 })
    set(first.claimUntil)
    await expect(
      db.repo.claimSeason(owner, first.id, 'daily/' + baseline.day + '/grow'),
    ).rejects.toThrow(/unavailable/)
    await db.repo.claimSeason(owner, first.id, weekly)
    expect((await db.repo.profile(owner)).seasons!.claimableSeasons).toEqual([])
    expect((await db.repo.seasonHistory(owner, null)).rows[0]).toMatchObject({
      season: { id: first.id, status: 'archived' },
      xp: 266,
      passXp: 266,
    })
    await expect(db.repo.seasonHistory(owner, 'invalid')).rejects.toThrow(/cursor/)
    expect(
      await db.sql`select xp from player_seasons where account=${owner} and season=${first.id}`,
    ).toHaveLength(1)
    expect(await reconcile(db.sql)).toEqual([])
    expect(await reconcileSeasonXp(db.sql)).toEqual([])
    await expect(db.sql`update xp_events set permanent=0 where account=${owner}`).rejects.toThrow(
      /append only/,
    )
  } finally {
    await db.close()
  }
})
it('caps idle and repetitive actions and excludes practice, private, sandbox and development input', async () => {
  const { db, clock, first } = await fixture()
  try {
    const owner = await db.repo.authenticate(await db.repo.session()),
      rival = await db.repo.authenticate(await db.repo.session())
    const inactive = publicLife(owner, clock(), {
      seconds: 86400,
      activeSeconds: 0,
      food: 0,
      humans: 0,
      species: [],
      objectives: 0,
      events: 0,
      peak: 42,
    })
    await db.repo.record(inactive)
    for (const mode of ['private', 'practice', 'sandbox', 'development'])
      await db.repo.record({ ...publicLife(owner, clock()), mode } as LifeReceipt)
    expect((await db.repo.profile(owner)).xp).toBe(0)
    const kill = { ...inactive, humans: 1, opponents: [rival] }
    await Promise.all(
      Array.from({ length: 7 }, () => db.repo.record({ ...kill, id: randomUUID() })),
    )
    expect((await db.repo.profile(owner)).xp).toBe(12)
    expect(await db.sql`select * from xp_opponents where account=${owner}`).toHaveLength(1)
    await expect(db.repo.claimSeason(owner, first.id, 'week/6/rivals')).rejects.toThrow(
      /unavailable/,
    )
    expect(await db.sql`select * from season_claims`).toHaveLength(0)
  } finally {
    await db.close()
  }
})
it('keeps two live socket clients and a reconnect across a UTC rollover and attributes the finished life exactly once', async () => {
  const { db, clock, set, first, second } = await fixture()
  const world = new Arena(197, 0)
  const game = createGameServer({
    handleSignals: false,
    progression: db.service,
    arena: { createWorld: () => world, populationTarget: 0 },
  })
  const peers: ArenaPeer[] = []
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const addr = game.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('Missing test listener')
    const url = 'ws://127.0.0.1:' + addr.port
    const key = await db.repo.session(),
      owner = await db.repo.authenticate(key)
    let player = await ArenaPeer.join(url, 'Rollover', undefined, await db.repo.ticket(owner, key))
    peers.push(player)
    const rival = await ArenaPeer.join(url, 'Observer', player.room.roomId)
    peers.push(rival)
    await vi.waitFor(() => expect(player.progress).toBe('tracking'))
    const id = player.frame!.self.id,
      cell = [...world.players.get(id)!.cells][0]!
    for (let i = 0; i < 30; i++) world.addFood({ x: cell.x, y: cell.y })
    await vi.waitFor(() => expect(player.frame!.self.foodEaten).toBeGreaterThanOrEqual(20))
    await vi.waitFor(() => expect(rival.standings.connected).toBe(2), { timeout: 4000 })
    const reconnect = player.room.reconnectionToken
    await player.interrupt()
    await vi.waitFor(() => expect(rival.standings.connected).toBe(1), { timeout: 4000 })
    set(first.endsAt)
    player = await ArenaPeer.reconnect(url, reconnect)
    peers.push(player)
    await vi.waitFor(() => expect(player.frame?.self.id).toBe(id))
    expect((await db.repo.profile(owner)).seasons!.active?.id).toBe(second.id)
    expect(await db.sql`select * from xp_events where account=${owner}`).toHaveLength(0)
    await player.leave()
    await vi.waitFor(async () => expect((await db.repo.profile(owner)).stats.lives).toBe(1))
    expect((await db.repo.profile(owner)).seasons!.current?.xp).toBe(0)
    expect(await db.sql`select season from xp_events where account=${owner}`).toEqual([
      { season: first.id },
    ])
    expect((await db.repo.profile(owner)).seasons!.claimableSeasons[0]!.xp).toBeGreaterThan(0)
    expect(clock().toISOString()).toBe(second.startsAt)
  } finally {
    await Promise.all(peers.map((p) => p.leave()))
    await game.multiplayer.gracefullyShutdown(false)
    await db.close()
  }
}, 20000)
it('keeps an allocated ranked assignment in its original season through rollover, then soft resets and reverses its grants exactly once', async () => {
  const { db, set, first, second, clock } = await fixture()
  const queue = new RankedQueue(
    db.repo.rankings,
    'local',
    () => false,
    async () => 'room-' + randomUUID(),
  )
  try {
    const a = await rankedPlayer(db),
      b = await rankedPlayer(db)
    const id = await propose(queue, a, b)
    await Promise.all([
      queue.accept(a.account, a.binding, id),
      queue.accept(b.account, b.binding, id),
    ])
    for (const p of [a, b]) {
      const e = (await queue.status(p.account, p.binding)).entry!
      await queue.enter({ id, season: first.id }, e.id, e.grant, {
        account: p.account,
        sessionDigest: p.binding,
        expiresAt: Date.now() + 30000,
        appearance: {},
      })
    }
    await db.sql`update ranked_matches set played_at=now()-interval '70 seconds' where id=${id}`
    set(first.endsAt)
    const receipt = {
      kind: 'duel' as const,
      id,
      accounts: [a.account, b.account] as const,
      firstScore: 1 as const,
      season: first.id,
      playedTicks: 2100,
      endedAtMs: Date.now(),
      resultReason: 'elimination' as const,
    }
    await Promise.all([db.repo.recordDuel(receipt), db.repo.recordDuel(receipt)])
    expect(await db.sql`select season from competitive_history where match_id=${id}`).toEqual([
      { season: first.id },
      { season: first.id },
    ])
    const view = await queue.ratings.profile(a.account, a.binding, 'ranked-duel', 'local')
    expect(view).toMatchObject({ season: second.id, rating: 1005, placements: 0, history: [] })
    expect((await db.repo.profile(a.account)).xp).toBe(20)
    expect((await db.repo.profile(b.account)).xp).toBe(12)
    expect((await db.repo.profile(a.account)).seasons!.current?.xp).toBe(0)
    await queuePlayer(queue, a)
    expect(await db.sql`select season,rating from ranked_queue where account=${a.account}`).toEqual(
      [{ season: second.id, rating: 1005 }],
    )
    await Promise.all([
      queue.ratings.invalidate(id, 'test adjudication'),
      queue.ratings.invalidate(id, 'test adjudication'),
    ])
    expect((await db.repo.profile(a.account)).xp).toBe(0)
    expect(
      await db.sql`select * from xp_events where account=${a.account} and source_event=${id}`,
    ).toHaveLength(2)
    set(second.claimUntil)
    const other = await rankedPlayer(db)
    await expect(queuePlayer(queue, other)).rejects.toThrow(/season is closed/)
    expect((await queue.ratings.displayRules(db.sql)).active).toBe(false)
    expect(clock().toISOString()).toBe(second.claimUntil)
  } finally {
    await queue.close()
    await db.close()
  }
})

it(
  'upgrades populated version 11 once without duplicating historical XP or old wallet entries',
  { timeout: 20_000 },
  async () => {
    const db = await testDatabase()
    try {
      const key = await db.repo.session(),
        owner = await db.repo.authenticate(key)
      const beforeLife = publicLife(owner, new Date())
      await db.repo.record(beforeLife)
      const before = await db.repo.profile(owner)
      // A claim made through the version 11 daily list: the claim row and its ledger entry.
      await db.sql.begin(async (tx) => {
        await tx`insert into mission_claims(account,day,mission,xp) values(${owner},${before.day},'survive',25)`
        await tx`insert into currency_ledger(account,currency,amount,reason,source_event,idempotency_key)
        values(${owner},'coins',12,'mission',${before.day + '/survive'},${'mission/' + before.day + '/survive'})`
        await tx`update profiles set coins=coins+12 where id=${owner}`
        await tx`insert into xp_events(account,reason,source_event,idempotency_key,permanent,seasonal,pass,occurred_at)
        values(${owner},'mission',${before.day + '/survive'},${'mission/' + before.day + '/survive'},25,0,0,${before.day + 'T00:00:00Z'})`
      })
      await db.repo.buy(owner, 'tidal-ink')
      await db.repo.equip(owner, 'tidal-ink', false)
      const earned = await db.repo.profile(owner)
      // This test owns an isolated schema. These are exactly the additions made by migrations 14, 13 and 12.
      await dropShopSchema(db.sql)
      // Migration 29 extends login_claims; it reruns after migration 13 recreates the table.
      await db.sql`drop table arena_pack_purchases, arena_pack_credits`
      await db.sql`delete from schema_versions where version=29`
      await db.sql`drop table login_claims, mission_rewards, mission_assignments`
      await db.sql`drop index life_account_end`
      await db.sql`alter table life_receipts drop column counters, drop column event_kinds`
      await db.sql`delete from schema_versions where version=14`
      await db.sql`drop table pass_claims, entitlement_revocations`
      await db.sql`delete from cosmetic_catalog where currency='pass'`
      await db.sql`alter table cosmetic_catalog drop constraint cosmetic_catalog_currency_check`
      await db.sql`alter table cosmetic_catalog add constraint cosmetic_catalog_currency_check check (currency = 'coins')`
      await db.sql`delete from schema_versions where version=13`
      await db.sql`drop table achievement_unlocks,xp_events,player_seasons,season_weeks,season_claims,daily_earnings,xp_opponents,seasons`
      await db.sql`alter table life_receipts drop column active_seconds,drop column objectives,drop column credited_humans`
      await db.sql`delete from schema_versions where version=12`
      const repos = [new PostgresProgress(db.sql), new PostgresProgress(db.sql)]
      await Promise.all(repos.map((r) => r.ready()))
      await repos[0]!.record(beforeLife)
      const migrated = await repos[1]!.profile(owner)
      expect(migrated).toMatchObject({
        xp: earned.xp,
        level: earned.level,
        coins: earned.coins,
        crystals: earned.crystals,
        owned: earned.owned,
        equipped: earned.equipped,
        achievements: earned.achievements,
      })
      expect(migrated.achievementHistory).toEqual(earned.achievementHistory)
      expect(migrated.seasons?.current).toMatchObject({ xp: 0, passXp: 0 })
      expect(
        await db.sql`select reason from xp_events where account=${owner} order by reason`,
      ).toEqual([{ reason: 'mission' }, { reason: 'public-life' }])
      expect(await db.sql`select version from schema_versions where version=12`).toHaveLength(1)
      expect(await reconcileSeasonXp(db.sql)).toEqual([])
    } finally {
      await db.close()
    }
  },
)

it('caps ranked XP across distinct opponents and pays the season finish once during grace', async () => {
  const { db, set, first } = await fixture()
  const queue = new RankedQueue(
    db.repo.rankings,
    'local',
    () => false,
    async () => 'room-' + randomUUID(),
  )
  try {
    const champion = await rankedPlayer(db)
    for (let i = 0; i < first.rules.ranked.rewardGames; i++) {
      const opponent = await rankedPlayer(db)
      // Supply an equally rated regional opponent as the winner climbs through the test field.
      await db.sql`insert into competitive_ratings(account,mode,season,rating) select ${opponent.account},mode,season,rating from competitive_ratings where account=${champion.account} and mode='ranked-duel' and season=${first.id}`
      const id = await propose(queue, champion, opponent)
      await Promise.all([
        queue.accept(champion.account, champion.binding, id),
        queue.accept(opponent.account, opponent.binding, id),
      ])
      for (const p of [champion, opponent]) {
        const e = (await queue.status(p.account, p.binding)).entry!
        await queue.enter({ id, season: first.id }, e.id, e.grant, {
          account: p.account,
          sessionDigest: p.binding,
          expiresAt: Date.now() + 30000,
          appearance: {},
        })
      }
      await db.sql`update ranked_matches set played_at=now()-interval '65 seconds' where id=${id}`
      await db.repo.recordDuel({
        kind: 'duel',
        id,
        season: first.id,
        accounts: [champion.account, opponent.account],
        firstScore: 1,
        playedTicks: 1950,
        resultReason: 'elimination',
        endedAtMs: Date.now(),
      })
    }
    expect((await db.repo.profile(champion.account)).xp).toBe(first.rules.ranked.dailyXp)
    await expect(db.repo.claimSeason(champion.account, first.id, 'ranked/season')).rejects.toThrow(
      /unavailable/,
    )
    set(first.endsAt)
    await Promise.all(
      Array.from({ length: 6 }, () =>
        db.repo.claimSeason(champion.account, first.id, 'ranked/season'),
      ),
    )
    expect((await db.repo.profile(champion.account)).coins).toBe(first.rules.ranked.rewardCoins)
    expect(
      await db.sql`select * from currency_ledger where account=${champion.account}`,
    ).toHaveLength(1)
    const archive = await db.repo.seasonHistory(champion.account, null)
    expect(archive.rows[0]?.rankings[0]).toMatchObject({ mode: 'ranked-duel', wins: 10 })
    expect(await reconcileSeasonXp(db.sql)).toEqual([])
  } finally {
    await queue.close()
    await db.close()
  }
}, 20000)
