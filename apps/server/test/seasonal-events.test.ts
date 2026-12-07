import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { expect, it } from 'vitest'
import {
  dayMs,
  rankedDefaults,
  rankedSeasonRewards,
  seasonalEventTemplates,
  type SeasonalEventDefinition,
} from '@mutant-io/game-config'
import type { SeasonalEventBoard } from '@mutant-io/shared'
import { testDatabase } from './database.js'
import type { LifeReceipt } from '../src/progression/contracts.js'
import { reconcile } from '../src/progression/schema.js'
import { seasonAt } from '../src/progression/season-calendar.js'
import {
  activeArenaEvent,
  reconcileSeasonalClaims,
  scheduleSeasonalEvent,
  validSeasonalEvent,
} from '../src/progression/seasonal-events.js'
import {
  rankedRewardsFor,
  reconcileRankedRewards,
  settleEndedSeasons,
  settleRankedSeason,
} from '../src/ranked/season-rewards.js'

const start = Date.parse('2026-03-02T12:00:00Z')
// Migration seeds the four events from the next UTC day.
const eventDay = Date.parse('2026-03-03T00:00:00Z')
const at = (days: number, hours = 12) => eventDay + days * dayMs + hours * 3_600_000

async function fixture() {
  let now = new Date(start)
  const db = await testDatabase(() => now)
  const guest = async () => db.repo.authenticate(await db.repo.session())
  const life = (account: string, patch: Partial<LifeReceipt> = {}): LifeReceipt => ({
    id: randomUUID(),
    account,
    endedAt: now,
    seconds: 120,
    activeSeconds: 120,
    food: 20,
    humans: 0,
    bots: 0,
    peak: 60,
    rank: 4,
    events: 0,
    species: [],
    ...patch,
  })
  return {
    db,
    guest,
    life,
    clock: () => now,
    set: (t: number) => {
      now = new Date(t)
    },
  }
}

it('validates definitions and keeps arena modifiers out of ranked events', async () => {
  const templates = seasonalEventTemplates(new Date(eventDay))
  expect(templates.map((e) => e.id)).toEqual([
    'golden-harvest',
    'mutation-invasion',
    'void-awakening',
    'ranked-championship',
  ])
  for (const e of templates) expect(validSeasonalEvent(e)).toBeNull()
  const championship = templates[3]!
  const broken = (patch: Partial<SeasonalEventDefinition>) =>
    validSeasonalEvent({ ...championship, ...patch })
  expect(broken({ arena: { featured: ['golden-rain'], intervalScale: 0.5 } })).toMatch(/Endless/)
  expect(broken({ eligibility: { minimumLevel: 1, verifiedAccount: false } })).toMatch(/verified/)
  expect(broken({ modes: ['endless', 'ranked-duel'] })).toMatch(/either/)
  expect(broken({ endsAt: championship.startsAt })).toMatch(/days/)
  expect(broken({ objectives: [{ ...championship.objectives[0]!, metric: 'gold' }] })).toMatch(
    /modes/,
  )
  expect(broken({ completion: { ...championship.completion, items: ['quasar-heart'] } })).toMatch(
    /earned/,
  )
  const harvest = templates[0]!
  expect(
    validSeasonalEvent({
      ...harvest,
      arena: { featured: ['golden-rain'], intervalScale: 0.1 },
    }),
  ).toMatch(/interval/)
  expect(
    validSeasonalEvent({
      ...harvest,
      arena: { featured: ['golden-rain'], intervalScale: 1, voidMotes: true },
    }),
  ).toMatch(/featured/)
})

it('schedules from stored definitions, activates and expires on server time, and refuses overlapping arena events', async () => {
  const f = await fixture()
  try {
    const account = await f.guest()
    const ids = async () =>
      (await f.db.repo.seasonalEvents(account)).events.map((e) => [e.id, e.status])
    expect(await ids()).toEqual([
      ['golden-harvest', 'upcoming'],
      ['ranked-championship', 'upcoming'],
      ['mutation-invasion', 'upcoming'],
    ])
    expect(await activeArenaEvent(f.db.sql, f.clock())).toBeNull()
    f.set(at(0))
    expect((await activeArenaEvent(f.db.sql, f.clock()))?.id).toBe('golden-harvest')
    f.set(at(7, 0))
    expect((await activeArenaEvent(f.db.sql, f.clock()))?.id).toBe('mutation-invasion')
    f.set(at(14, 0) - 1)
    expect((await activeArenaEvent(f.db.sql, f.clock()))?.id).toBe('mutation-invasion')
    f.set(at(14, 0))
    const voidEvent = await activeArenaEvent(f.db.sql, f.clock())
    expect(voidEvent).toMatchObject({ id: 'void-awakening', theme: 'void' })
    expect(voidEvent!.arena).toMatchObject({ featured: ['black-hole', 'portals'], voidMotes: true })
    f.set(at(21, 0))
    expect(await activeArenaEvent(f.db.sql, f.clock())).toBeNull()
    expect(await ids()).toEqual([
      ['ranked-championship', 'ended'],
      ['void-awakening', 'ended'],
    ])
    // Rewards stay visible for 72 hours, then the event leaves the board.
    f.set(at(24, 0) + 1)
    expect(await ids()).toEqual([])

    // A JSON definition schedules without a rebuild. Repeating it is a no-op.
    const later = new Date(at(30, 0) - 12 * 3_600_000)
    const encore: SeasonalEventDefinition = JSON.parse(
      JSON.stringify({ ...seasonalEventTemplates(later)[0]!, id: 'golden-encore' }),
    )
    expect(await scheduleSeasonalEvent(f.db.sql, encore)).toBe(true)
    expect(await scheduleSeasonalEvent(f.db.sql, encore)).toBe(false)
    await expect(scheduleSeasonalEvent(f.db.sql, { ...encore, name: 'Changed' })).rejects.toThrow(
      /already scheduled/,
    )
    await expect(
      scheduleSeasonalEvent(f.db.sql, { ...encore, id: 'golden-clash' }),
    ).rejects.toThrow(/already runs/)
    // A ranked-only event may overlap an arena event.
    await scheduleSeasonalEvent(f.db.sql, {
      ...seasonalEventTemplates(later)[3]!,
      id: 'ranked-encore',
    })
    await expect(
      f.db.sql`update seasonal_events set ends_at=now() where id='golden-encore'`,
    ).rejects.toThrow(/append only/)
  } finally {
    await f.db.close()
  }
})

it('counts authoritative participation inside the window and pays each reward once under concurrency', async () => {
  const f = await fixture()
  try {
    const account = await f.guest()
    // Before the event and private lives do not count.
    await f.db.repo.record(f.life(account, { gold: 50, eventKinds: ['golden-rain'] }))
    f.set(at(1))
    await f.db.repo.record(
      f.life(account, { mode: 'private', gold: 99, eventKinds: ['golden-rain'] }),
    )
    for (let i = 0; i < 4; i++)
      await f.db.repo.record(
        f.life(account, {
          endedAt: new Date(at(1) + i * 60_000),
          gold: 16,
          events: 1,
          eventKinds: i < 2 ? ['golden-rain', 'treasure-zone'] : ['golden-rain'],
        }),
      )
    const board = await f.db.repo.seasonalEvents(account)
    const harvest = board.events.find((e) => e.id === 'golden-harvest')!
    expect(harvest.status).toBe('active')
    expect(harvest.ineligible).toBeNull()
    expect(harvest.objectives.map((o) => [o.id, o.progress, o.state])).toEqual([
      ['gather', 60, 'complete'],
      ['rains', 4, 'complete'],
      ['vaults', 2, 'complete'],
    ])
    expect(harvest.completion).toMatchObject({ done: 3, state: 'complete' })
    const before = (await f.db.repo.profile(account)).coins
    const results = await Promise.all([
      f.db.repo.claimSeasonalEvent(account, 'golden-harvest', null),
      f.db.repo.claimSeasonalEvent(account, 'golden-harvest', null),
      f.db.repo.claimSeasonalEvent(account, 'golden-harvest', 'gather'),
    ])
    expect(results.reduce((a, b) => a + b, 0)).toBe(4)
    const expected = 15 + 12 + 12 + 20
    const profile = await f.db.repo.profile(account)
    expect(profile.coins).toBe(before + expected)
    expect(profile.owned).toContain('harvest-sigil')
    expect(await f.db.repo.claimSeasonalEvent(account, 'golden-harvest', 'completion')).toBe(0)
    expect(await reconcile(f.db.sql)).toEqual([])
    expect(await reconcileSeasonalClaims(f.db.sql)).toEqual([])
    const after = (await f.db.repo.seasonalEvents(account)).events.find(
      (e) => e.id === 'golden-harvest',
    )!
    expect(after.objectives.every((o) => o.state === 'claimed')).toBe(true)
    expect(after.completion.state).toBe('claimed')

    // An objective that is not complete cannot be claimed.
    f.set(at(8))
    await expect(
      f.db.repo.claimSeasonalEvent(account, 'mutation-invasion', 'strike'),
    ).rejects.toThrow(/not complete/)
    await f.db.repo.record(f.life(account, { bossHits: 12, eventKinds: ['world-boss'] }))
    expect(await f.db.repo.claimSeasonalEvent(account, 'mutation-invasion', 'strike')).toBe(1)
    // Claims stay open for 72 hours after the event ends at day 7.
    f.set(at(9, 23))
    expect(await f.db.repo.claimSeasonalEvent(account, 'golden-harvest', null)).toBe(0)
    f.set(at(10, 0))
    await expect(f.db.repo.claimSeasonalEvent(account, 'golden-harvest', null)).rejects.toThrow(
      /not open/,
    )
    // Void Awakening reads time inside the pull.
    f.set(at(15))
    await f.db.repo.record(
      f.life(account, {
        voidSeconds: 95,
        gold: 30,
        eventKinds: ['black-hole', 'black-hole', 'black-hole'],
      }),
    )
    const voidView = (await f.db.repo.seasonalEvents(account)).events.find(
      (e) => e.id === 'void-awakening',
    )!
    expect(voidView.objectives.map((o) => o.state)).toEqual(['complete', 'complete', 'complete'])
  } finally {
    await f.db.close()
  }
})

it('limits the Ranked Championship to eligible verified accounts and counts only unreversed matches', async () => {
  const f = await fixture()
  try {
    const account = await f.guest(),
      rival = await f.guest()
    f.set(at(2))
    const season = (await seasonAt(f.db.sql, f.clock()))!.id
    const match = async (reason: 'win' | 'loss', after: number, reversed = false) => {
      const id = randomUUID()
      await f.db.sql`insert into ranked_matches(id,mode,season,region,host,a,b,phase,rules,deadline)
        values(${id},'ranked-duel',${season},'local',${randomUUID()},${account},${rival},'completed','{}',${f.clock()})`
      await f.db
        .sql`insert into competitive_history(match_id,account,mode,season,reason,before_rating,after_rating,from_tier,to_tier,k,at)
        values(${id},${account},'ranked-duel',${season},${reason},1000,${after},'Silver','Silver',20,${f.clock()})`
      if (reversed)
        await f.db
          .sql`insert into competitive_history(match_id,account,mode,season,reason,before_rating,after_rating,from_tier,to_tier,k,at)
          values(${id},${account},'ranked-duel',${season},'reversal',${after},1000,'Silver','Silver',20,${f.clock()})`
    }
    for (let i = 0; i < 5; i++) await match('win', 1020 + i)
    await match('win', 1300, true)
    for (let i = 0; i < 4; i++) await match('loss', 990)
    const view = async () =>
      (await f.db.repo.seasonalEvents(account)).events.find((e) => e.id === 'ranked-championship')!
    const guestView = await view()
    expect(guestView.ineligible).toMatch(/verified/)
    expect(guestView.objectives.every((o) => o.state === 'active')).toBe(true)
    await expect(
      f.db.repo.claimSeasonalEvent(account, 'ranked-championship', null),
    ).rejects.toThrow(/verified/)
    await f.db
      .sql`insert into identities(account,email,password_hash) values(${account},${'v' + randomUUID() + '@example.test'},'x')`
    const verified = await view()
    // Level 1 is below the minimum of 3.
    expect(verified.ineligible).toMatch(/level 3/)
    await f.db
      .sql`insert into xp_events(account,reason,source_event,idempotency_key,permanent,seasonal,pass,occurred_at)
      values(${account},'test','level','test/level',400,0,0,${f.clock()})`
    const ready = await view()
    expect(ready.ineligible).toBeNull()
    expect(ready.modes).toEqual([{ mode: 'ranked-duel', playable: false }])
    expect(ready.objectives.map((o) => [o.id, o.progress, o.state])).toEqual([
      ['compete', 9, 'active'],
      ['victor', 5, 'complete'],
      ['contender', 1024, 'active'],
    ])
  } finally {
    await f.db.close()
  }
})

it('settles ranked season rewards once from archived ratings with legitimacy rules', async () => {
  const f = await fixture()
  try {
    const season = (await seasonAt(f.db.sql, f.clock()))!
    const players = await Promise.all(Array.from({ length: 4 }, () => f.guest()))
    const opponents = await Promise.all(Array.from({ length: 5 }, () => f.guest()))
    const [honest, farmer, reversed, newcomer] = players as [string, string, string, string]
    const play = async (account: string, rival: string, reverse = false) => {
      const id = randomUUID()
      await f.db.sql`insert into ranked_matches(id,mode,season,region,host,a,b,phase,rules,deadline)
        values(${id},'ranked-duel',${season.id},'local',${randomUUID()},${account},${rival},'completed','{}',${f.clock()})`
      await f.db
        .sql`insert into competitive_history(match_id,account,mode,season,reason,before_rating,after_rating,from_tier,to_tier,k,at)
        values(${id},${account},'ranked-duel',${season.id},'win',1000,1010,'Silver','Silver',20,${f.clock()})`
      if (reverse)
        await f.db
          .sql`insert into competitive_history(match_id,account,mode,season,reason,before_rating,after_rating,from_tier,to_tier,k,at)
          values(${id},${account},'ranked-duel',${season.id},'reversal',1010,1000,'Silver','Silver',20,${f.clock()})`
    }
    // Twelve matches across five opponents.
    for (let i = 0; i < 12; i++) await play(honest, opponents[i % 5]!)
    // Twelve matches against one opponent: only three count.
    for (let i = 0; i < 12; i++) await play(farmer, opponents[0]!)
    // Twelve matches, four reversed for collusion: eight count.
    for (let i = 0; i < 12; i++) await play(reversed, opponents[i % 5]!, i < 4)
    // Nine matches: below the minimum.
    for (let i = 0; i < 9; i++) await play(newcomer, opponents[i % 5]!)
    for (const [account, rating] of [
      [honest, 1450],
      [farmer, 2100],
      [reversed, 1900],
      [newcomer, 1300],
    ] as const)
      await f.db
        .sql`insert into competitive_ratings(account,mode,season,rating,wins) values(${account},'ranked-duel',${season.id},${rating},12)`

    // Not yet: the season is running, then its final matches may still settle.
    expect(await settleEndedSeasons(f.db.sql, rankedDefaults, f.clock())).toBe(0)
    f.set(Date.parse(season.endsAt) + 30 * 60_000)
    expect(await settleRankedSeason(f.db.sql, season, rankedDefaults, f.clock())).toBe(0)
    f.set(Date.parse(season.endsAt) + (rankedSeasonRewards.settleAfterMinutes + 1) * 60_000)
    const results = await Promise.all([
      settleEndedSeasons(f.db.sql, rankedDefaults, f.clock()),
      settleEndedSeasons(f.db.sql, rankedDefaults, f.clock()),
      settleRankedSeason(f.db.sql, season, rankedDefaults, f.clock()),
    ])
    expect(results.reduce((a, b) => a + b, 0)).toBe(1)
    expect(await settleEndedSeasons(f.db.sql, rankedDefaults, f.clock())).toBe(0)
    const rewards = await rankedRewardsFor(f.db.sql, honest, [season.id])
    expect(rewards).toEqual([
      expect.objectContaining({
        tier: 'Platinum',
        rating: 1450,
        matches: 12,
        opponents: 5,
        coins: rankedSeasonRewards.tiers.Platinum.coins,
        item: 'ranked-platinum',
      }),
    ])
    for (const account of [farmer, reversed, newcomer])
      expect(await rankedRewardsFor(f.db.sql, account, [season.id])).toEqual([])
    const profile = await f.db.repo.profile(honest)
    expect(profile.coins).toBe(rankedSeasonRewards.tiers.Platinum.coins)
    expect(profile.owned).toContain('ranked-platinum')
    // Season history keeps the rating, and the reward survives in the archive.
    const archive = await f.db.repo.seasonHistory(honest, null)
    expect(archive.rows[0]!.rankings[0]).toMatchObject({
      rating: 1450,
      reward: { tier: 'Platinum' },
    })
    expect(await reconcile(f.db.sql)).toEqual([])
    expect(await reconcileRankedRewards(f.db.sql)).toEqual([])
    const [settlement] = await f.db.sql`select * from ranked_season_settlements`
    expect(settlement).toMatchObject({ mode: 'ranked-duel', accounts: 4, rewarded: 1 })
  } finally {
    await f.db.close()
  }
})

it('serves the event board over HTTP with strict claims', async () => {
  const f = await fixture()
  const http = createServer((req, res) => void f.db.service.handle(req, res))
  try {
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', r))
    const address = http.address()
    if (!address || typeof address === 'string') throw Error('Missing listener')
    const base = 'http://127.0.0.1:' + address.port + '/account/'
    const secret = await f.db.repo.session(),
      account = await f.db.repo.authenticate(secret),
      cookie = 'mutant_guest=' + secret
    const post = (data: Record<string, unknown>) =>
      fetch(base + 'event-claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Mutant-Request': '1', cookie },
        body: JSON.stringify(data),
      })
    expect((await fetch(base + 'events')).status).toBe(401)
    f.set(at(1))
    await f.db.repo.record(f.life(account, { gold: 70 }))
    const board = (await (
      await fetch(base + 'events', { headers: { cookie } })
    ).json()) as SeasonalEventBoard
    expect(board.serverTime).toBe(f.clock().toISOString())
    expect(board.events.find((e) => e.id === 'golden-harvest')!.objectives[0]!.state).toBe(
      'complete',
    )
    expect((await post({ event: '../x' })).status).toBe(400)
    expect((await post({ event: 'golden-harvest', reward: 'gather', progress: 99 })).status).toBe(
      400,
    )
    expect((await post({ event: 'golden-harvest', reward: 'rains' })).status).toBe(409)
    expect((await post({ event: 'nothing' })).status).toBe(404)
    const before = (await f.db.repo.profile(account)).coins
    const claim = await post({ event: 'golden-harvest', reward: 'gather' })
    expect(claim.status).toBe(200)
    expect(((await claim.json()) as { claimed: number }).claimed).toBe(1)
    expect((await f.db.repo.profile(account)).coins).toBe(before + 15)
  } finally {
    if (http.listening) await new Promise<void>((r) => http.close(() => r()))
    await f.db.close()
  }
})
