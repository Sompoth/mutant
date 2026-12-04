import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { gameModes, matchTiming, teamRules, teamWarsRules } from '@mutant-io/game-config'
import {
  Arena,
  TeamTerritory,
  beginAbility,
  idleInput,
  counterCast,
  groupCenter,
  teamSpawn,
  ticksFor,
  nextTeamWave,
} from '@mutant-io/simulation'
import { MatchLifecycle } from '../src/match-lifecycle.js'
import { RankedQueue } from '../src/ranked/queue.js'
import { rankedPlayer } from './ranked-fixture.js'
import { testDatabase } from './database.js'

it('resolves multi-team control by living owners, pauses contested supply and rewards an allied shield', () => {
  const rules = teamWarsRules(3, 2),
    world = new Arena(91, 0, 'off', rules),
    territory = new TeamTerritory(world.size, 3),
    zone = territory.zones[0]!
  expect(territory.zones).toHaveLength(4)
  const member = (side: number) => {
    const p = world.addPlayer(zone)
    world.teams.set(p.id, side)
    return p
  }
  const a = member(1)
  territory.step(world, new Set())
  expect(zone.progress).toBe(0)
  territory.step(world)
  expect(zone.progress).toBe(1)
  const b = member(1)
  territory.step(world)
  expect(zone.progress).toBe(2.5)
  beginAbility(b, 'bastion', world.tick, true)
  territory.step(world)
  expect(zone.progress).toBe(4.5)
  const rival = member(3)
  territory.step(world)
  expect(zone).toMatchObject({ contested: true, progress: 4.5 })
  beginAbility(rival, 'phantom', world.tick, true)
  territory.step(world)
  expect(zone).toMatchObject({ contested: false, progress: 6.5 })
  rival.abilityUntil = 0
  rival.protectedUntil = ticksFor(20)
  for (let i = 0; i < ticksFor(teamRules.captureSeconds); i++) {
    world.tick++
    territory.step(world)
  }
  expect(zone.owner).toBe(1)
  expect(territory.scores[0]!.points).toBeGreaterThan(0)
  const points = territory.scores[0]!.points
  rival.protectedUntil = 0
  for (let i = 0; i < ticksFor(teamRules.incomeSeconds); i++) {
    world.tick++
    territory.step(world)
  }
  expect(territory.scores[0]!.points).toBe(points)
  world.removePlayer(a.id)
  world.removePlayer(b.id)
  for (let i = 0; i < ticksFor(teamRules.captureSeconds); i++) {
    world.tick++
    territory.step(world)
  }
  expect(zone.owner).toBe(3)
  world.removePlayer(rival.id)
  territory.step(world)
  expect(zone.owner).toBe(0)
  expect(nextTeamWave(ticksFor(7))).toBe(ticksFor(16))
  expect(() => teamWarsRules(5, 2)).toThrow()
  expect(
    new Set(
      [1, 2, 3].flatMap((s) =>
        [0, 1].map((i) => JSON.stringify(teamSpawn(world.size, s, 3, i, 2))),
      ),
    ).size,
  ).toBe(6)
})

it('counts a split owner once and traces the same Disruptor through an ally on both prediction and host paths', () => {
  const rules = teamWarsRules(2, 2),
    world = new Arena(37, 0, 'off', rules),
    territory = new TeamTerritory(world.size, 2)
  const center = world.size / 2,
    caster = world.addPlayer({ x: center, y: center }, 80)
  world.teams.set(caster.id, 1)
  world.step(new Map([[caster.id, { ...idleInput, split: true }]]))
  expect(caster.cells.size).toBe(2)
  territory.step(world)
  expect(territory.zones[0]!.progress).toBe(1)
  const origin = groupCenter(caster),
    ally = world.addPlayer({ x: origin.x + 120, y: origin.y }),
    opponent = world.addPlayer({ x: origin.x + 245, y: origin.y })
  world.teams.set(ally.id, 1)
  world.teams.set(opponent.id, 2)
  beginAbility(ally, 'bastion', world.tick, true)
  beginAbility(opponent, 'bastion', world.tick, true)
  const target = groupCenter(opponent)
  const cast = counterCast(world, caster, 'disruptor', world.tick, target)
  expect(cast?.hit?.owner).toBe(opponent.id)
  world.step(new Map([[caster.id, { ...idleInput, tool: 'disruptor', toolTarget: target }]]))
  expect(opponent.abilityUntil).toBeLessThanOrEqual(world.tick)
  expect(ally.abilityUntil).toBeGreaterThan(world.tick)
})

it('uses territory points for victory, permits a dead team to reinforce, and draws on equal final points', () => {
  for (const reason of ['score-limit', 'time-limit'] as const) {
    const rules = { ...teamWarsRules(3, 2), durationSeconds: 20, territoryTarget: 4 }
    const match = new MatchLifecycle('wars', 'team-wars', rules, {
      ...matchTiming,
      countdownSeconds: 1 / 30,
    })
    for (let i = 1; i <= 6; i++) {
      match.admit(i, 'P' + i)
      match.connected(i, true)
    }
    for (let i = 1; i <= 6; i++) match.confirm(i, true)
    match.advance()
    const dead = () => ({ alive: false, mass: 0, defeated: 0 })
    const scores = [
      { side: 1, points: 2 },
      { side: 2, points: 2 },
      { side: 3, points: 1 },
    ]
    match.evaluate(dead, false, scores)
    expect(match.phase).toBe('active')
    if (reason === 'score-limit') scores[2]!.points = 4
    match.evaluate(dead, reason === 'time-limit', scores)
    expect(match.outcome).toMatchObject({
      reason,
      winner: reason === 'score-limit' ? 3 : null,
      ratingEligible: false,
      teamScores: scores,
    })
  }
})
it('reserves four independent team seats, binds both party members, settles and reverses all ratings once', async () => {
  const db = await testDatabase()
  let creations = 0
  const queue = new RankedQueue(
    db.repo.rankings,
    'local',
    () => false,
    async (key, mode) => {
      expect(mode).toBe('duo-battle')
      expect(queue.claimCreation(key)?.mode).toBe(mode)
      return 'room' + ++creations
    },
    () => 4,
    ['duo-battle', 'ranked-duel'],
  )
  try {
    const players = await Promise.all(Array.from({ length: 4 }, () => rankedPlayer(db)))
    const [a, b, c, d] = players as [
      (typeof players)[number],
      (typeof players)[number],
      (typeof players)[number],
      (typeof players)[number],
    ]
    const group = randomUUID()
    await db.sql`insert into social_groups(id,kind) values(${group},'party')`
    await db.sql`insert into group_members(kind,group_id,account,role) values('party',${group},${a.account},'leader'),('party',${group},${b.account},'member')`
    await db.sql`insert into competitive_ratings(account,mode,season,rating,wins) values(${a.account},'duo-battle','season-1',1200,110),(${b.account},'duo-battle','season-1',800,0)`
    const join = async (p: typeof a, mode = 'duo-battle') => {
      const v = queue.probe(p.account, p.binding)
      return queue.join(p.account, p.binding, mode, 'local', v.challenge, performance.now())
    }
    await expect(join(a, 'ranked-duel')).rejects.toThrow(/party/)
    await expect(join(a, 'team-wars')).rejects.toThrow(/unavailable/)
    await Promise.all([a, c, d].map((p) => join(p)))
    await queue.dispatch()
    expect((await queue.status(a.account, a.binding)).phase).toBe('waiting')
    await join(b)
    await db.sql`insert into blocks(actor,target) values(${a.account},${c.account})`
    await queue.dispatch()
    expect((await queue.status(a.account, a.binding)).phase).toBe('waiting')
    await db.sql`delete from blocks where actor=${a.account}`
    await Promise.all([queue.dispatch(), queue.dispatch()])
    const id = (await queue.status(a.account, a.binding)).matchId!
    const seats =
      await db.sql`select account,side from ranked_team_seats where match_id=${id} order by side,account`
    expect(seats).toHaveLength(4)
    expect(seats.find((r) => r.account === a.account)?.side).toBe(
      seats.find((r) => r.account === b.account)?.side,
    )
    await Promise.all(
      players.flatMap((p) => [
        queue.accept(p.account, p.binding, id),
        queue.accept(p.account, p.binding, id),
      ]),
    )
    expect(creations).toBe(1)
    for (const [i, p] of players.entries()) {
      const entry = (await queue.status(p.account, p.binding)).entry!
      expect(entry.mode).toBe('duo-battle')
      const seat = await queue.enter(
        { id, season: queue.rules.season, mode: entry.mode },
        entry.id,
        entry.grant,
        {
          account: p.account,
          sessionDigest: p.binding,
          expiresAt: Date.now() + 60000,
          appearance: {},
        },
      )
      expect(seat.side).toBe(seats.find((r) => r.account === p.account)?.side)
      if (i < 3)
        expect((await db.sql`select phase from ranked_matches where id=${id}`)[0]!.phase).toBe(
          'reserved',
        )
    }
    const team = (side: number) =>
      seats.filter((r) => r.side === side).map((r) => r.account) as [string, string]
    const teams = [team(1), team(2)] as const
    const firstScore = teams[0].includes(a.account) ? 1 : 0
    const receipt = {
      kind: 'duo' as const,
      id,
      season: queue.rules.season,
      endedAtMs: Date.now(),
      resultReason: 'elimination' as const,
      accounts: [teams[0][0], teams[1][0]] as const,
      teams,
      firstScore: firstScore as 0 | 1,
    }
    await db.repo.recordDuel({ ...receipt, teams: [teams[1], teams[0]] })
    expect(await db.sql`select * from competitive_history where match_id=${id}`).toHaveLength(0)
    await Promise.all(Array.from({ length: 6 }, () => db.repo.recordDuel(receipt)))
    const history =
      await db.sql`select account,k,after_rating-before_rating as delta from competitive_history where match_id=${id}`
    expect(history).toHaveLength(4)
    expect(history.find((r) => r.account === a.account)).toMatchObject({ k: 16, delta: 8 })
    expect(history.find((r) => r.account === b.account)).toMatchObject({ k: 40, delta: 20 })
    await Promise.all(players.map((p) => join(p)))
    await queue.dispatch()
    expect((await queue.status(a.account, a.binding)).phase).toBe('waiting')
    await queue.cancel(a.account, a.binding, null)
    expect((await queue.status(b.account, b.binding)).phase).toBe('idle')
    await Promise.all([
      queue.ratings.invalidate(id, 'review'),
      queue.ratings.invalidate(id, 'review'),
      db.repo.recordDuel(receipt),
    ])
    expect(
      await db.sql`select * from competitive_history where match_id=${id} and reason='reversal'`,
    ).toHaveLength(4)
    expect((await queue.ratings.profile(a.account, a.binding, 'duo-battle', 'local')).rating).toBe(
      1200,
    )
    expect((await queue.ratings.profile(a.account, a.binding, 'ranked-duel', 'local')).rating).toBe(
      1000,
    )
    expect(gameModes['team-wars'].ranked).toBe(false)
  } finally {
    await queue.close()
    await db.close()
  }
}, 25000)

it('forms concurrent solo and premade rosters and expires an unconfirmed party together', async () => {
  const db = await testDatabase(),
    queue = new RankedQueue(
      db.repo.rankings,
      'local',
      () => false,
      undefined,
      () => 8,
      ['duo-battle'],
    )
  try {
    const players = await Promise.all(Array.from({ length: 8 }, () => rankedPlayer(db)))
    for (const index of [0, 2]) {
      const id = randomUUID()
      await db.sql`insert into social_groups(id,kind) values(${id},'party')`
      await db.sql`insert into group_members(kind,group_id,account,role) values('party',${id},${players[index]!.account},'leader'),('party',${id},${players[index + 1]!.account},'member')`
    }
    // The older parties assemble first; the four newcomers independently fill the next match.
    const join = async (p: (typeof players)[number]) => {
      const v = queue.probe(p.account, p.binding)
      return queue.join(
        p.account,
        p.binding,
        'duo-battle',
        v.region,
        v.challenge,
        performance.now(),
      )
    }
    await Promise.all(players.slice(0, 4).map(join))
    await queue.dispatch()
    await Promise.all(players.slice(4).map(join))
    await Promise.all([queue.dispatch(), queue.dispatch()])
    const states = await Promise.all(players.map((p) => queue.status(p.account, p.binding)))
    expect(new Set(states.map((s) => s.matchId)).size).toBe(2)
    expect(states.every((s) => s.phase === 'ready')).toBe(true)
    const premade = states[0]!.matchId!,
      solos = states[4]!.matchId!
    const assignments =
      await db.sql`select account,side from ranked_team_seats where match_id=${premade}`
    const side = (index: number) =>
      assignments.find((r) => r.account === players[index]!.account)!.side
    expect(side(0)).toBe(side(1))
    expect(side(2)).toBe(side(3))
    expect(side(0)).not.toBe(side(2))
    await Promise.all(
      [0, 2, 3].map((i) => queue.accept(players[i]!.account, players[i]!.binding, premade)),
    )
    await db.sql`update ranked_matches set deadline=now()-interval '1 second' where id=${premade}`
    await queue.dispatch()
    const afterwards = await Promise.all(
      players.slice(0, 4).map((p) => queue.status(p.account, p.binding)),
    )
    expect(afterwards.map((s) => s.phase)).toEqual(['idle', 'idle', 'waiting', 'waiting'])
    await queue.cancel(players[2]!.account, players[2]!.binding, null)
    const [a, b] = players.slice(4)
    const group = randomUUID()
    await db.sql`insert into social_groups(id,kind) values(${group},'party')`
    await db.sql`insert into group_members(kind,group_id,account,role) values('party',${group},${a!.account},'leader'),('party',${group},${b!.account},'member')`
    await expect(queue.accept(a!.account, a!.binding, solos)).rejects.toThrow(/ineligible/)
    expect(await db.sql`select id from ranked_matches where room is not null`).toHaveLength(0)
  } finally {
    await queue.close()
    await db.close()
  }
}, 20000)
