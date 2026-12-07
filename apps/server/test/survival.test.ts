import { ArenaReplica } from '../../client/src/network/replica.js'
import { InterestView } from '../src/room-snapshot.js'
import { ARENA_PROTOCOL, MATCH_PROTOCOL, type MatchResult } from '@mutant-io/shared'
import { Client } from 'colyseus.js'
import { createGameServer } from '../src/server.js'
import { ArenaPeer } from './peer.js'
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import {
  genesisSeason,
  rankedDefaults,
  survivalMode,
  survivalRules,
  survivalSchedule,
  survivalRatingChange,
  matchTiming,
} from '@mutant-io/game-config'
import {
  Arena,
  groupCenter,
  survivalZone,
  survivalSpawn,
  survivalSeatSector,
  seedSurvivalField,
  ticksFor,
} from '@mutant-io/simulation'
import { MatchLifecycle } from '../src/match-lifecycle.js'
import { RankedQueue } from '../src/ranked/queue.js'
import { testDatabase } from './database.js'
import { rankedPlayer } from './ranked-fixture.js'
import { readArenaOptions } from '../src/config.js'
import type { SurvivalReceipt } from '../src/progression/contracts.js'

it('starts 8–16 equal sectors, forecasts both contractions, balances supplies and accounts for lethal storm loss', () => {
  expect(() => survivalMode(7)).toThrow()
  expect(() => survivalMode(17)).toThrow()
  expect(() => readArenaOptions({ SURVIVAL_PHASE_SECONDS: '2,0,3' })).toThrow()
  const phases = survivalSchedule([6, 10, 12, 14, 8, 10])
  for (const n of [8, 12, 16]) {
    const rules = survivalMode(n, phases),
      a = new Arena(521, undefined, 'off', rules)
    seedSurvivalField(a)
    const size = a.size
    const draws = (seed: number) => {
      const world = new Arena(seed, 0, 'off', rules),
        used = new Set<number>()
      for (let i = 0; i < n; i++) used.add(survivalSeatSector(world, used)!)
      expect(survivalSeatSector(world, used)).toBeUndefined()
      return [...used]
    }
    expect(draws(521)).toEqual(draws(521))
    expect(draws(521)).not.toEqual(draws(987))
    const starters = Array.from({ length: n }, (_, i) => survivalSpawn(size, i, n))
    const resourceDistances = starters.map((spawn) => {
      expect(a.findSpawn(spawn)).toEqual(spawn)
      const p = a.addPlayer(spawn)
      expect(groupCenter(p).mass).toBe(48)
      return [...a.entities.values()]
        .filter((e) => e.kind === 'food' || e.kind === 'hazard')
        .map((e) => Math.round(Math.hypot(e.x - spawn.x, e.y - spawn.y) * 1000))
        .sort((u, v) => u - v)
    })
    for (const distances of resourceDistances) expect(distances).toEqual(resourceDistances[0])
    const early = survivalZone(size, 0, phases),
      start = survivalZone(size, ticksFor(16), phases),
      center = survivalZone(size, ticksFor(22), phases),
      end = survivalZone(size, ticksFor(28), phases)
    expect(early.radius).toBe(start.radius)
    expect(survivalZone(size, ticksFor(10), phases).warning).toBe(true)
    expect(center.radius).toBeCloseTo((start.radius + end.radius) / 2)
    expect(survivalZone(size, ticksFor(46), phases).x).toBeGreaterThan(size / 2)
    expect(survivalZone(size, ticksFor(60), phases).radius).toBe(0)
    expect(survivalZone(size, ticksFor(52), phases).secondsToChange).toBeCloseTo(
      10 * (1 - survivalRules.finalStormFraction) - 2,
    )
    expect(survivalZone(size, ticksFor(58), phases).stormTicksLeft).toBeGreaterThan(0)
    a.tick = ticksFor(6) - 1
    a.step()
    expect(
      [...a.entities.values()].filter((e) => e.kind === 'food' && e.eventId === -1),
    ).toHaveLength(n * survivalRules.supplyFoodPerSector)
    a.tick += ticksFor(survivalRules.supplyLifetimeSeconds)
    a.step()
    expect(
      [...a.entities.values()].filter((e) => e.kind === 'food' && e.eventId === -1),
    ).toHaveLength(0)
  }
  const a = new Arena(1, 0, 'off', survivalMode(8, phases))
  const p = a.addPlayer({ x: 100, y: 100 }, 1),
    q = a.addPlayer({ x: 5100, y: 5100 }, 1),
    safe = a.addPlayer({ x: 2600, y: 2600 }, 48)
  const mass = a.massFlow.decayed
  a.step()
  expect([...a.survivalDeaths]).toEqual([p.id, q.id])
  expect(a.massFlow.decayed - mass).toBeCloseTo(2)
  expect(a.events.filter((e) => e.kind === 'death')).toHaveLength(2)
  expect(a.index.query(0, 0, 200, 200)).toHaveLength(0)
  expect(a.respawn(p.id)).toBe(false)
  expect(groupCenter(safe).mass).toBe(48)
  const end = new Arena(4, 0, 'off', survivalMode(8, phases)),
    final = ticksFor(phases.reduce((x, y) => x + y, 0))
  end.tick = final - ticksFor(3)
  const high = end.addPlayer({ x: 2700, y: 2600 }, 750),
    twin = end.addPlayer({ x: 2800, y: 2600 }, 750)
  while (end.tick < final && high.cells.size) end.step()
  expect(high.diedAt).not.toBeNull()
  expect(high.diedAt).toBe(twin.diedAt)
  expect(end.massFlow.decayed).toBeCloseTo(1500)
})
it('replays provisional storm radius over stale snapshots, then accepts the authoritative correction without predicting an elimination', () => {
  const mode = survivalMode(),
    world = new Arena(8, 0, 'off', mode),
    p = world.addPlayer({ x: 90, y: 90 }, 10),
    v = new InterestView()
  const replica = new ArenaReplica(undefined, mode)
  replica.survivalSchedule = mode.survival
  const initial = structuredClone(v.frame(world, p, 0))
  replica.apply(initial)
  const owned = () => replica.displayCells().values().next().value!
  for (let seq = 1; seq <= 15; seq++)
    replica.predict({ v: ARENA_PROTOCOL, seq, steering: { mode: 'idle' } })
  expect(replica.visualBody(owned()).mass).toBeLessThan(10)
  expect(groupCenter(p).mass).toBe(10)
  world.step()
  const c = [...p.cells][0]!
  c.x = c.previousX = world.size / 2
  c.y = c.previousY = world.size / 2
  world.index.update(c)
  const confirmed = structuredClone(v.frame(world, p, 15))
  replica.apply(confirmed)
  expect(replica.apply(initial)).toBe(false)
  expect(replica.visualBody(owned()).mass).toBeCloseTo(c.mass, 6)
  expect(replica.pending).toBe(0)
  expect(replica.world.player.diedAt).toBeNull()
})
function started(bot = false) {
  const m = new MatchLifecycle('survival', 'ranked-survival', survivalMode(), {
    ...matchTiming,
    countdownSeconds: 1 / 30,
  })
  for (let i = 1; i <= 8; i++) {
    m.admit(i, 'S' + i, randomUUID(), true, 1000, bot && i === 6)
    m.connected(i, true)
  }
  for (let i = 1; i <= 8; i++) m.confirm(i, true)
  m.advance()
  return m
}
it('places an entire simulation tick together, ties simultaneous final exits, excludes bots and voids interrupted matches', () => {
  for (const bot of [true, false]) {
    const m = started(bot)
    let live = 6
    const read = (id: number) => ({ alive: id <= live, mass: id === 1 ? 54 : 48, defeated: 0 })
    m.evaluate(read, false, undefined, new Set([8]))
    expect(m.spectatorRecap()).toEqual([])
    for (let t = 0; t < ticksFor(survivalRules.recapDelaySeconds); t++) m.evaluate(read)
    expect(m.spectatorRecap().map((x) => x.place)).toEqual([7, 7])
    m.leave(6, 'grace-expired')
    m.evaluate(read)
    live = 2
    m.evaluate(read)
    live = 0
    m.evaluate(read)
    expect(m.outcome?.winner).toBeNull()
    expect(m.outcome?.standings.map((s) => s.place)).toEqual([1, 1, 3, 3, 3, 6, 7, 7])
    expect(m.outcome?.standings.find((r) => r.owner === 8)?.exit).toBe('zone')
    expect(m.outcome?.standings.find((r) => r.owner === 6)?.exit).toBe('grace-expired')
    expect(m.outcome?.ratingEligible).toBe(!bot)
  }
  const earlyStop = started()
  earlyStop.evaluate(() => ({ alive: true, mass: 48, defeated: 0 }), true)
  expect(earlyStop.outcome?.ratingEligible).toBe(false)
  const m = started()
  m.interrupt()
  expect(m.outcome).toMatchObject({ reason: 'server-failure', ratingEligible: false })
  const tie = started()
  tie.evaluate(() => ({ alive: false, mass: 0, defeated: 0 }))
  expect(tie.outcome?.winner).toBeNull()
  expect(tie.outcome?.standings.every((s) => s.place === 1)).toBe(true)
})
it('normalizes placement against the field, giving partial credit for ties and more credit for a stronger field', () => {
  const p = { place: 2, rating: 1000 },
    field = Array.from({ length: 7 }, (_, i) => ({ place: i === 0 ? 1 : i + 2, rating: 1000 }))
  const delta = (xs: typeof field) => survivalRatingChange(p, xs, 10, rankedDefaults).delta
  expect(delta(field)).toBeGreaterThan(0)
  expect(delta(field.map((v) => ({ ...v, rating: 1450 })))).toBeGreaterThan(delta(field))
  expect(delta(field.map((v) => ({ ...v, place: 2 })))).toBe(0)
})
it('admits exactly the signed solo field, rejects a forged placement list and settles, caps and reverses rewards atomically', async () => {
  const db = await testDatabase()
  const queue = new RankedQueue(
    db.repo.rankings,
    'local',
    () => false,
    async (key) => {
      expect(queue.claimCreation(key)?.mode).toBe('ranked-survival')
      return 'survival-room'
    },
    () => 4,
    ['ranked-survival'],
  )
  try {
    const ps = await Promise.all(Array.from({ length: 8 }, () => rankedPlayer(db)))
    const join = async (p: (typeof ps)[number]) => {
      const q = queue.probe(p.account, p.binding)
      return queue.join(
        p.account,
        p.binding,
        'ranked-survival',
        'local',
        q.challenge,
        performance.now(),
      )
    }
    await Promise.all(ps.slice(1).map(join))
    await queue.dispatch()
    expect((await queue.status(ps[1]!.account, ps[1]!.binding)).phase).toBe('waiting')
    await join(ps[0]!)
    await db.sql`insert into blocks(actor,target) values(${ps[0]!.account},${ps[1]!.account})`
    await queue.dispatch()
    expect((await queue.status(ps[0]!.account, ps[0]!.binding)).phase).toBe('waiting')
    await db.sql`delete from blocks where actor=${ps[0]!.account}`
    await Promise.all([queue.dispatch(), queue.dispatch()])
    const id = (await queue.status(ps[0]!.account, ps[0]!.binding)).matchId!
    await Promise.all(ps.map((p) => queue.accept(p.account, p.binding, id)))
    for (const p of ps) {
      const entry = (await queue.status(p.account, p.binding)).entry!
      await queue.enter(
        { id, season: queue.rules.season, mode: 'ranked-survival' },
        entry.id,
        entry.grant,
        {
          account: p.account,
          sessionDigest: p.binding,
          expiresAt: Date.now() + 90000,
          appearance: {},
        },
      )
    }
    await db.sql`update ranked_matches set played_at=now()-interval '75 seconds' where id=${id}`
    const receipt: SurvivalReceipt = {
      kind: 'survival',
      id,
      season: queue.rules.season,
      endedAtMs: Date.now(),
      playedTicks: ticksFor(74),
      resultReason: 'elimination',
      placements: ps.map((p, i) => ({ account: p.account, place: i + 1, forfeited: false })),
    }
    await db.repo.recordDuel({ ...receipt, resultReason: 'time-limit' })
    await db.repo.recordDuel({
      ...receipt,
      placements: receipt.placements.map((p, i) => ({ ...p, place: i === 2 ? 4 : p.place })),
    })
    await db.repo.recordDuel({
      ...receipt,
      placements: receipt.placements.map((p, i) => ({
        ...p,
        account: i === 0 ? randomUUID() : p.account,
      })),
    })
    expect(await db.sql`select * from competitive_history`).toHaveLength(0)
    await Promise.all(Array.from({ length: 4 }, () => db.repo.recordDuel(receipt)))
    expect(await db.sql`select * from competitive_history where match_id=${id}`).toHaveLength(8)
    const awards = genesisSeason(new Date()).rules.ranked
    const rankedWin = awards.completionXp + awards.victoryXp
    expect((await db.repo.profile(ps[0]!.account)).xp).toBe(
      survivalRules.dailyPlacementXp + rankedWin,
    )
    expect(
      (await queue.ratings.profile(ps[0]!.account, ps[0]!.binding, 'ranked-survival', 'local'))
        .history[0]?.placement,
    ).toEqual({ place: 1, field: 8, xp: 25 })
    expect(await db.sql`select * from survival_awards where not reversed`).toHaveLength(2)
    expect(
      await db.sql`select * from competitive_ratings where mode in ('ranked-duel','duo-battle')`,
    ).toHaveLength(0)
    await Promise.all(ps.map(join))
    await queue.dispatch()
    expect((await queue.status(ps[0]!.account, ps[0]!.binding)).phase).toBe('waiting')
    // Move the prior play outside the repeat window to exercise a second legitimate match on the same UTC reward day.
    await db.sql`update ranked_matches set played_at=now()-interval '2 hours' where id=${id}`
    await queue.dispatch()
    const second = (await queue.status(ps[0]!.account, ps[0]!.binding)).matchId!
    await Promise.all(ps.map((p) => queue.accept(p.account, p.binding, second)))
    for (const p of ps) {
      const e = (await queue.status(p.account, p.binding)).entry!
      await queue.enter(
        { id: second, season: queue.rules.season, mode: 'ranked-survival' },
        e.id,
        e.grant,
        {
          account: p.account,
          sessionDigest: p.binding,
          expiresAt: Date.now() + 90000,
          appearance: {},
        },
      )
    }
    await db.sql`update ranked_matches set played_at=now()-interval '75 seconds' where id=${second}`
    await db.repo.recordDuel({ ...receipt, id: second, endedAtMs: Date.now() })
    expect(await db.sql`select * from survival_awards where not reversed`).toHaveLength(2)
    await Promise.all([
      queue.ratings.invalidate(id, 'test reversal'),
      queue.ratings.invalidate(id, 'test reversal'),
    ])
    expect(
      await db.sql`select * from competitive_history where match_id=${id} and reason='reversal'`,
    ).toHaveLength(8)
    expect((await db.repo.profile(ps[0]!.account)).xp).toBe(rankedWin)
  } finally {
    await queue.close()
    await db.close()
  }
}, 25000)

it('preserves a disconnected Survival body through reconnect, expires its remaining grace and voids the live field on host shutdown', async () => {
  const db = await testDatabase()
  const peers: ArenaPeer[] = [],
    results: MatchResult[] = []
  let world!: Arena
  const server = createGameServer({
    handleSignals: false,
    progression: db.service,
    arena: {
      survivalEnabled: true,
      survivalPlayers: 8,
      graceSeconds: 3,
      createWorld: (rules) => (world = new Arena(95, 0, 'off', rules)),
      onMatchResult: (result) => {
        results.push(result)
      },
    },
  })
  let stopped = false
  try {
    await server.multiplayer.listen(0, '127.0.0.1')
    const address = server.httpServer.address()
    if (!address || typeof address === 'string') throw Error('Missing Survival listener')
    const endpoint = 'ws://127.0.0.1:' + address.port
    const queue = server.ranked!,
      users = await Promise.all(Array.from({ length: 8 }, () => rankedPlayer(db)))
    await Promise.all(
      users.map((p) => {
        const probe = queue.probe(p.account, p.binding)
        return queue.join(
          p.account,
          p.binding,
          'ranked-survival',
          probe.region,
          probe.challenge,
          performance.now(),
        )
      }),
    )
    await queue.dispatch()
    const id = (await queue.status(users[0]!.account, users[0]!.binding)).matchId!
    await Promise.all(users.map((p) => queue.accept(p.account, p.binding, id)))
    for (const p of users) {
      const e = (await queue.status(p.account, p.binding)).entry!
      peers.push(
        new ArenaPeer(
          await new Client(endpoint).joinById(e.id, {
            v: ARENA_PROTOCOL,
            matchVersion: MATCH_PROTOCOL,
            mode: 'ranked-survival',
            grant: e.grant,
            credential: await db.repo.ticket(p.account, p.secret),
          }),
        ),
      )
    }
    const wait = (f: () => void) => vi.waitFor(f, { timeout: 8500, interval: 30 })
    const observe = peers[1]!
    await wait(() =>
      expect(peers.every((p) => p.match?.phase === 'active' && !!p.frame)).toBe(true),
    )
    const original = peers[0]!,
      owner = original.frame!.self.id,
      token = original.room.reconnectionToken
    const body = [...world.players.get(owner)!.cells][0]!.id
    await original.interrupt()
    await wait(() =>
      expect(observe.match!.seats.find((s) => s.owner === owner)?.connected).toBe(false),
    )
    expect(world.entities.has(body)).toBe(true)
    expect(observe.match!.survival?.remaining).toBe(8)
    const resumed = await ArenaPeer.reconnect(endpoint, token)
    peers[0] = resumed
    await wait(() => expect(resumed.frame?.self.id).toBe(owner))
    expect(world.entities.has(body)).toBe(true)
    await resumed.interrupt()
    await wait(() => expect(observe.match?.survival?.remaining).toBe(7))
    // Leave updates occupancy immediately. The next authoritative tick assigns tied placements.
    const departureTick = world.tick
    await wait(() => expect(world.tick).toBeGreaterThan(departureTick))
    expect(world.entities.has(body)).toBe(false)
    expect(results).toHaveLength(0)
    await server.multiplayer.gracefullyShutdown(false)
    stopped = true
    await queue.close()
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({
      matchId: id,
      reason: 'server-failure',
      ratingEligible: false,
    })
    expect(results[0]!.standings.find((s) => s.owner === owner)).toMatchObject({
      place: 8,
      exit: 'grace-expired',
    })
    expect(await db.sql`select phase,reason from ranked_matches where id=${id}`).toEqual([
      { phase: 'void', reason: 'server-failure' },
    ])
    expect(await db.sql`select account from competitive_history where match_id=${id}`).toHaveLength(
      0,
    )
    expect(await db.sql`select account from survival_awards where match_id=${id}`).toHaveLength(0)
    expect(world.entities.size).toBe(0)
  } finally {
    await Promise.allSettled(peers.map((p) => p.leave()))
    if (!stopped) await server.multiplayer.gracefullyShutdown(false)
    await server.ranked?.close()
    await db.close()
  }
}, 30000)
