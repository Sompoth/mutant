import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { expect, it } from 'vitest'
import {
  achievements,
  dayMs,
  loginWheelById,
  missionRules,
  rankedObjectives,
  type GameMode,
  type MissionObjective,
} from '@mutant-io/game-config'
import type { MissionBoard, MissionView } from '@mutant-io/shared'
import { testDatabase } from './database.js'
import type { LifeReceipt } from '../src/progression/contracts.js'
import { PostgresProgress } from '../src/progression/postgres.js'
import { currentMissions, unlockAchievements } from '../src/progression/missions.js'
import { MissionWatch } from '../src/progression/mission-watch.js'
import { seasonAt } from '../src/progression/season-calendar.js'
import { reconcile, reconcileMissionRewards, reconcileSeasonXp } from '../src/progression/schema.js'

/** Monday. Genesis starts at this UTC day when the schema is created. */
const monday = Date.parse('2026-03-02T00:00:00Z')
const at = (days: number, hours = 12) => new Date(monday + days * dayMs + hours * 3600_000)
const endless = new Set<GameMode>(['endless'])
const everything = new Set<GameMode>(['endless', 'ranked-duel', 'duo-battle', 'ranked-survival'])

async function fixture(start = at(0)) {
  let now = start
  const db = await testDatabase(() => now)
  const guest = async () => db.repo.authenticate(await db.repo.session())
  const life = (account: string, patch: Partial<LifeReceipt> = {}): LifeReceipt => ({
    id: randomUUID(),
    account,
    endedAt: now,
    seconds: 60,
    activeSeconds: 60,
    food: 10,
    humans: 0,
    bots: 0,
    peak: 40,
    rank: 5,
    events: 0,
    species: [],
    ...patch,
  })
  /** One public life that completes every life objective in the default templates. */
  const heroic = (account: string, patch: Partial<LifeReceipt> = {}) =>
    life(account, {
      seconds: 3600,
      activeSeconds: 3600,
      food: 3200,
      bots: 60,
      peak: 2000,
      events: 6,
      eventKinds: [
        'golden-rain',
        'golden-rain',
        'treasure-zone',
        'treasure-zone',
        'world-boss',
        'world-boss',
      ],
      species: ['predator', 'titan', 'spiky', 'phantom'],
      abilityCasts: 12,
      counters: 10,
      bestMulti: 5,
      ...patch,
    })
  /** Five lives before today's window make the account a regular player tomorrow. */
  const veteran = async (account: string) => {
    for (let i = 0; i < missionRules.newPlayerLives; i++)
      await db.repo.record(life(account, { endedAt: new Date(now.getTime() - (i + 1) * 60_000) }))
  }
  return {
    db,
    guest,
    life,
    heroic,
    veteran,
    clock: () => now,
    set: (when: Date | number) => {
      now = new Date(when)
    },
  }
}
const all = (b: MissionBoard) => [...b.daily, ...b.weekly, ...b.seasonal, ...b.event]
const keys = (list: MissionView[]) => list.map((m) => m.key).sort()

it('assigns achievable daily sets, weekly, seasonal and event missions only in available modes', async () => {
  const f = await fixture()
  try {
    const account = await f.guest()
    const profile = await f.db.repo.profile(account)
    // A first-day account receives easy missions only, all of them playable in Endless.
    expect(profile.missions).toHaveLength(missionRules.dailyCount.newPlayer)
    expect(profile.missions.every((m) => m.difficulty === 'easy' && m.state === 'active')).toBe(
      true,
    )
    const board = await f.db.repo.missions(account)
    // The read-only profile showed the same set the first write stored.
    expect(keys(board.daily)).toEqual(keys(profile.missions))
    expect(board.daily.every((m) => m.key.startsWith('daily/2026-03-02/'))).toBe(true)
    expect(board.weekly).toHaveLength(missionRules.weeklyCount)
    expect(
      board.weekly.every((m) => m.period === '2026-03-02' && m.endsAt === at(7, 0).toISOString()),
    ).toBe(true)
    expect(board.seasonal.map((m) => m.mission).sort()).toEqual(['season-absorb', 'season-events'])
    const genesis = (await seasonAt(f.db.sql, f.clock()))!
    expect(board.event).toHaveLength(1)
    expect(board.event[0]!.name).toBe('Take part in 2 Golden Rain events')
    expect(genesis.rules.featuredEvents[0]).toBe('golden-rain')
    expect(board.dailyResetsAt).toBe(at(1, 0).toISOString())
    expect(board.weeklyResetsAt).toBe(at(7, 0).toISOString())
    // Ranked missions never appear while ranked play is unavailable.
    for (const m of all(board)) expect(rankedObjectives).not.toContain(m.objective)
    const offline: MissionObjective[] = [],
      online: MissionObjective[] = []
    for (let i = 0; i < 40; i++) {
      const id = randomUUID()
      const day = f.clock()
      for (const m of await currentMissions(f.db.sql, id, day, endless, false)) {
        offline.push(m.objective)
        expect(m.modes).toEqual(['endless'])
      }
      for (const m of await currentMissions(f.db.sql, id, day, everything, false))
        online.push(m.objective)
    }
    expect(offline.filter((o) => rankedObjectives.includes(o))).toEqual([])
    expect(online.some((o) => rankedObjectives.includes(o))).toBe(true)

    // Lives recorded during the day leave today's set unchanged. Tomorrow the account is a regular.
    await f.veteran(account)
    expect(keys((await f.db.repo.missions(account)).daily)).toEqual(keys(board.daily))
    f.set(at(1))
    const regular = await f.db.repo.missions(account)
    expect(regular.daily.map((m) => m.difficulty)).toEqual(['easy', 'normal', 'normal', 'hard'])
    expect(keys(regular.weekly)).toEqual(keys(board.weekly))
    expect(regular.daily.every((m) => m.progress === 0)).toBe(true)
  } finally {
    await f.db.close()
  }
})

it('counts authoritative receipts once, pays each mission once and feeds the Battle Pass', async () => {
  const f = await fixture()
  try {
    const account = await f.guest()
    await f.veteran(account)
    f.set(at(1))
    const before = await f.db.repo.missions(account)
    const [pass] = await f.db.sql`select pass_xp from player_seasons where account=${account}`
    const receipt = f.heroic(account)
    // The same receipt delivered three times counts once.
    await Promise.all([
      f.db.repo.record(receipt),
      f.db.repo.record(receipt),
      f.db.repo.record(receipt),
    ])
    // Private and sandbox lives never reach mission progress.
    await f.db.repo.record(f.heroic(account, { mode: 'private' }))
    const board = await f.db.repo.missions(account)
    const done = all(board).filter((m) => m.state === 'complete')
    expect(done.length).toBeGreaterThanOrEqual(before.daily.length + before.weekly.length)
    const food = all(board).find((m) => m.objective === 'food')
    if (food) expect(food.progress).toBe(Math.min(food.target, 3200))
    // Claim all also pays completed missions from earlier periods that are still claimable.
    // Whether the fixture lives complete one depends on the account's random assignment.
    const settled = [...done, ...board.unclaimed]
    const wallet = (await f.db.repo.profile(account)).coins
    const results = await Promise.all([
      f.db.repo.claimMission(account, null),
      f.db.repo.claimMission(account, null),
      f.db.repo.claimMission(account, done[0]!.key),
    ])
    expect(results[0]! + results[1]!).toBeGreaterThanOrEqual(settled.length - 1)
    const after = await f.db.repo.missions(account)
    expect(all(after).filter((m) => m.state === 'claimed')).toHaveLength(done.length)
    const paid = settled.reduce((sum, m) => sum + m.coins, 0),
      xp = settled.reduce((sum, m) => sum + m.xp, 0)
    expect((await f.db.repo.profile(account)).coins).toBe(wallet + paid)
    const journal = await f.db
      .sql`select source_event,permanent,pass from xp_events where account=${account} and reason='mission'`
    expect(journal.map((r) => r.source_event).sort()).toEqual(keys(settled))
    expect(journal.reduce((sum, r) => sum + Number(r.permanent), 0)).toBe(xp)
    const [passAfter] = await f.db.sql`select pass_xp from player_seasons where account=${account}`
    expect(Number(passAfter!.pass_xp)).toBeGreaterThan(Number(pass?.pass_xp ?? 0))
    // Repeating a claim changes nothing.
    await f.db.repo.claimMission(account, done[0]!.key)
    expect((await f.db.repo.profile(account)).coins).toBe(wallet + paid)
    expect(await reconcile(f.db.sql)).toEqual([])
    expect(await reconcileSeasonXp(f.db.sql)).toEqual([])
    expect(await reconcileMissionRewards(f.db.sql)).toEqual([])
    await expect(
      f.db.sql`update mission_rewards set coins=coins+1 where account=${account}`,
    ).rejects.toThrow(/append only/)
    await expect(
      f.db.sql`delete from mission_assignments where account=${account}`,
    ).rejects.toThrow(/append only/)
  } finally {
    await f.db.close()
  }
})

it('resets on UTC day and Monday boundaries and keeps completed missions claimable until they expire', async () => {
  const f = await fixture(at(6, 23.99))
  try {
    const account = await f.guest()
    await f.veteran(account)
    const sunday = await f.db.repo.missions(account)
    // A life that ended before midnight but was delivered after it counts toward Sunday.
    const late = f.heroic(account, { endedAt: new Date(at(7, 0).getTime() - 1000) })
    f.set(at(7, 0))
    await f.db.repo.record(late)
    const monday2 = await f.db.repo.missions(account)
    expect(monday2.daily.every((m) => m.period === '2026-03-09' && m.progress === 0)).toBe(true)
    expect(monday2.weekly.every((m) => m.period === '2026-03-09' && m.progress === 0)).toBe(true)
    expect(keys(monday2.unclaimed)).toEqual(
      keys(
        [...sunday.daily, ...sunday.weekly, ...sunday.event].filter(
          (m) => !rankedObjectives.includes(m.objective),
        ),
      ),
    )
    const sundayDaily = monday2.unclaimed.find((m) => m.kind === 'daily')!,
      sundayWeekly = monday2.unclaimed.find((m) => m.kind === 'weekly')!
    expect(sundayDaily.claimUntil).toBe(new Date(at(7, 0).getTime() + 48 * 3600_000).toISOString())
    // Daily claims close 48 hours after the window. Weekly claims close a week after it.
    f.set(Date.parse(sundayDaily.claimUntil) - 1)
    await f.db.repo.claimMission(account, sundayDaily.key)
    const other = monday2.unclaimed.find((m) => m.kind === 'daily' && m.key !== sundayDaily.key)!
    f.set(Date.parse(other.claimUntil))
    await expect(f.db.repo.claimMission(account, other.key)).rejects.toThrow(/expired/)
    const later = await f.db.repo.missions(account)
    expect(later.unclaimed.some((m) => m.kind === 'daily')).toBe(false)
    expect(later.unclaimed.map((m) => m.key)).toContain(sundayWeekly.key)
    f.set(Date.parse(sundayWeekly.claimUntil))
    await expect(f.db.repo.claimMission(account, sundayWeekly.key)).rejects.toThrow(/expired/)
    // An incomplete mission expires with its window and never becomes claimable.
    const open = monday2.daily[0]!
    f.set(Date.parse(open.endsAt))
    await expect(f.db.repo.claimMission(account, open.key)).rejects.toThrow(/progress/)
    expect((await f.db.repo.missions(account)).unclaimed.map((m) => m.key)).not.toContain(open.key)
    expect(await reconcileMissionRewards(f.db.sql)).toEqual([])
  } finally {
    await f.db.close()
  }
})

it('spins the daily wheel once per server day and pays coins or a free pack credit', async () => {
  const f = await fixture()
  try {
    const account = await f.guest()
    const coins = async () => (await f.db.repo.profile(account)).coins
    const before = await coins()
    expect((await f.db.repo.profile(account)).login?.wheel).toMatchObject({
      spunToday: false,
      prize: null,
    })
    const [first, second] = await Promise.all([
      f.db.repo.claimLogin(account),
      f.db.repo.claimLogin(account),
    ])
    expect(first.wheel.prize).toBeTruthy()
    expect(second.wheel.prize).toBe(first.wheel.prize)
    const restarted = new PostgresProgress(f.db.sql, f.clock)
    expect((await restarted.claimLogin(account)).wheel.prize).toBe(first.wheel.prize)
    // A host clock moved back a day cannot open another spin.
    f.set(at(3))
    await f.db.repo.claimLogin(account)
    f.set(at(2))
    expect((await f.db.repo.claimLogin(account)).wheel.spunToday).toBe(true)
    for (let d = 4; d < 30; d++) {
      f.set(at(d))
      await f.db.repo.claimLogin(account)
    }
    // Every prize was paid exactly once: coins to the ledger, packs as free credits.
    const spins = await f.db.sql`select prize from login_claims where account=${account}`
    expect(spins).toHaveLength(28)
    let won = 0
    const packs: Record<string, number> = {}
    for (const { prize } of spins) {
      const segment = loginWheelById.get(String(prize))!
      if (segment.prize.kind === 'coins') won += segment.prize.coins
      else packs[segment.prize.pack] = (packs[segment.prize.pack] ?? 0) + 1
    }
    expect((await coins()) - before).toBe(won)
    expect((await f.db.repo.profile(account)).packCredits).toEqual(packs)
    expect(await reconcile(f.db.sql)).toEqual([])
    expect(await reconcileMissionRewards(f.db.sql)).toEqual([])
  } finally {
    await f.db.close()
  }
})

it('dates achievements from receipts and ranked matches, hides secret ones and ignores private lives', async () => {
  const f = await fixture()
  try {
    const account = await f.guest()
    await f.db.repo.record(f.heroic(account, { mode: 'private' }))
    const empty = await f.db.repo.missions(account)
    expect(empty.achievements.every((a) => a.earnedAt === null)).toBe(true)
    const hidden = empty.achievements.filter((a) => a.hidden)
    expect(hidden.length).toBeGreaterThan(0)
    for (const a of hidden) {
      const definition = achievements.find((d) => d.id === a.id)!
      expect(a.name).not.toBe(definition.name)
      expect(a.progress).toBe(0)
    }
    const ended = f.clock()
    await f.db.repo.record(f.heroic(account, { bestMulti: 3, counters: 1 }))
    const board = await f.db.repo.missions(account)
    const earned = (id: string) => board.achievements.find((a) => a.id === id)!
    for (const id of [
      'first-absorption',
      'first-evolution',
      'double-take',
      'chain-reaction',
      'counter-first',
      'mass-500',
    ])
      expect(earned(id).earnedAt).toBe(ended.toISOString())
    expect(earned('feeding-frenzy')).toMatchObject({
      hidden: true,
      earnedAt: null,
      name: 'Hidden achievement',
    })
    expect(earned('counter-25')).toMatchObject({ progress: 1, target: 25, earnedAt: null })
    // A ranked win in Silver, recorded the way settlement records it.
    const rival = await f.guest(),
      match = randomUUID()
    await f.db.sql`insert into ranked_matches(id,mode,season,region,host,a,b,phase,rules,deadline)
      values(${match},'ranked-duel','genesis','local',${randomUUID()},${account},${rival},'completed','{}',${ended})`
    await f.db
      .sql`insert into competitive_history(match_id,account,mode,season,reason,before_rating,after_rating,from_tier,to_tier,k,at)
      values(${match},${account},'ranked-duel','genesis','win',1000,1020,'Bronze','Silver',20,${ended})`
    f.set(at(0, 13))
    await f.db.sql.begin((tx) => unlockAchievements(tx, account, match, f.clock()))
    const ranked = (await f.db.repo.missions(account)).achievements
    expect(ranked.find((a) => a.id === 'first-ranked-win')!.earnedAt).toBe(f.clock().toISOString())
    expect(ranked.find((a) => a.id === 'rank-silver')!.earnedAt).toBe(f.clock().toISOString())
    expect(ranked.find((a) => a.id === 'rank-gold')!.earnedAt).toBeNull()
    expect((await f.db.repo.profile(account)).achievements).toContain('first-ranked-win')
  } finally {
    await f.db.close()
  }
})

it('serves the mission board over HTTP with strict claims and keeps assignments across restarts', async () => {
  const f = await fixture()
  const http = createServer((req, res) => void f.db.service.handle(req, res))
  try {
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', r))
    const address = http.address()
    if (!address || typeof address === 'string') throw Error('Missing test endpoint')
    const base = 'http://127.0.0.1:' + address.port + '/account/'
    const secret = await f.db.repo.session(),
      account = await f.db.repo.authenticate(secret),
      cookie = 'mutant_guest=' + secret
    const post = (path: string, data: Record<string, unknown> = {}) =>
      fetch(base + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Mutant-Request': '1', cookie },
        body: JSON.stringify(data),
      })
    expect((await fetch(base + 'missions')).status).toBe(401)
    const board = (await (
      await fetch(base + 'missions', { headers: { cookie } })
    ).json()) as MissionBoard
    expect(board.daily).toHaveLength(3)
    expect((await post('mission-claim', { key: '../daily' })).status).toBe(400)
    expect((await post('mission-claim', { key: board.daily[0]!.key, progress: 99 })).status).toBe(
      400,
    )
    expect((await post('mission-claim', { key: 'daily/2026-03-02/unknown' })).status).toBe(404)
    expect((await post('mission-claim', { key: board.daily[0]!.key })).status).toBe(409)
    expect((await post('login-claim', { day: '2026-03-03' })).status).toBe(400)
    const login = await post('login-claim')
    expect(login.status).toBe(200)
    expect(((await login.json()) as { board: MissionBoard }).board.login.claimedToday).toBe(true)
    await f.db.repo.record(f.heroic(account))
    const claimed = (await (await post('mission-claim-all')).json()) as {
      board: MissionBoard
      claimed: number
    }
    expect(claimed.claimed).toBeGreaterThan(0)
    // A restarted host with more modes keeps the stored terms of today's missions.
    const restarted = new PostgresProgress(f.db.sql, f.clock)
    restarted.availableModes = everything
    const again = await restarted.missions(account)
    expect(keys(all(again))).toEqual(keys(all(claimed.board)))
    expect(all(again).map((m) => m.state)).toEqual(all(claimed.board).map((m) => m.state))
  } finally {
    if (http.listening) await new Promise<void>((r) => http.close(() => r()))
    await f.db.close()
  }
})

it('announces a completion once from host counters without writing progress', () => {
  const watch = new MissionWatch([
    {
      name: 'Consume 150 nutrients',
      objective: 'food',
      remaining: 40,
      species: null,
      eventKind: null,
      seen: [],
    },
    {
      name: 'Evolve into a Titan',
      objective: 'evolve-species',
      remaining: 1,
      species: 'titan',
      eventKind: null,
      seen: [],
    },
    {
      name: 'Try two different species',
      objective: 'evolution-paths',
      remaining: 1,
      species: null,
      eventKind: null,
      seen: ['predator'],
    },
  ])
  const progress = (food: number, species: string[]) => ({
    food,
    absorb: 0,
    survive: 0,
    evolve: species.length ? 1 : 0,
    abilities: 0,
    counters: 0,
    events: 0,
    peak: 0,
    species: new Set(species) as never,
    eventKinds: [],
  })
  expect(watch.check(progress(39, ['predator']))).toEqual([])
  expect(watch.check(progress(40, ['predator']))).toEqual(['Consume 150 nutrients'])
  expect(watch.check(progress(80, ['predator', 'titan']))).toEqual([
    'Evolve into a Titan',
    'Try two different species',
  ])
  expect(watch.check(progress(90, ['predator', 'titan']))).toEqual([])
  expect(watch.empty).toBe(true)
})
