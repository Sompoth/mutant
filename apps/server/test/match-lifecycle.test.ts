import { describe, expect, it } from 'vitest'
import { gameModes, matchTiming, modeFoodTarget, arenaConfig } from '@mutant-io/game-config'
import { Arena, groupCenter, idleInput, ticksFor } from '@mutant-io/simulation'
import { MatchLifecycle } from '../src/match-lifecycle.js'
import { publicWorld } from '../src/arena-room.js'
import { readArenaOptions } from '../src/config.js'

const short = {
  ...matchTiming,
  countdownSeconds: 1 / 30,
  assemblySeconds: 1,
  roundCompleteSeconds: 1 / 30,
  matchCompleteSeconds: 1 / 30,
  resultsSeconds: 1 / 30,
}
const duel = () =>
  new MatchLifecycle(
    'fixture',
    'ranked-duel',
    { ...gameModes['ranked-duel'], durationSeconds: 0.1 },
    short,
  )
function assemble(match: MatchLifecycle, count: number, rated = true) {
  for (let i = 1; i <= count; i++) {
    expect(match.admit(i, 'Player ' + i, 'account-' + i, rated)).toBe(true)
    match.connected(i, true)
  }
  for (let i = 1; i <= count; i++) match.confirm(i, true)
}
const score = (mass: number) => ({ mass, defeated: 0, alive: mass > 0 })
describe('competitive match authority', () => {
  it('requires every connected seat, resets a lost countdown and handles a withdrawal', () => {
    const m = duel()
    expect(m.admit(1, 'One', 'same')).toBe(true)
    expect(m.admit(2, 'Two', 'same')).toBe(false)
    expect(m.admit(2, 'Two', 'different')).toBe(true)
    m.connected(1, true)
    m.confirm(1, true)
    expect(m.phase).toBe('waiting')
    m.connected(2, true)
    m.confirm(1, true)
    m.confirm(2, true)
    expect(m.phase).toBe('countdown')
    expect(m.admit(3, 'Late')).toBe(false)
    m.confirm(1, false)
    expect(m.phase).toBe('ready')
    m.confirm(1, true)
    m.connected(2, false)
    expect(m.state().seats.every((s) => !s.ready)).toBe(true)
    m.connected(2, true)
    m.advance()
    expect(m.phase).toBe('ready')
  })
  it('terminates an abandoned lobby and releases its results window', () => {
    const empty = duel()
    empty.admit(1, 'Leaving')
    empty.leave(1)
    empty.dispose()
    expect(empty.phase).toBe('cleanup')
    expect(empty.outcome).toMatchObject({
      reason: 'abandoned',
      playedTicks: 0,
      ratingEligible: false,
    })
    const m = duel()
    for (let i = 0; i < ticksFor(short.assemblySeconds); i++) m.advance()
    expect(m.state().result).toMatchObject({
      reason: 'abandoned',
      ratingEligible: false,
      playedTicks: 0,
    })
    for (const phase of ['match-complete', 'results', 'cleanup']) {
      m.advance()
      expect(m.phase).toBe(phase)
    }
  })
  it.each([true, false])('commits one result at the exact regulation tick (draw %s)', (draw) => {
    const m = duel()
    assemble(m, 2)
    for (let n = 0; n < 3; n++) {
      m.advance()
      expect(m.phase).toBe('active')
      m.evaluate((id) => score(draw ? 65 : id * 45))
    }
    expect(m.state().result).toBeUndefined()
    expect(m.state().rounds[0]).toMatchObject({ reason: 'time-limit', winner: draw ? null : 2 })
    for (let n = 0; n < 1000 && !m.finished; n++) {
      m.advance()
      m.evaluate((id) => score(draw ? 65 : id * 45))
    }
    const result = m.state().result
    expect(result).toMatchObject({
      winner: draw ? null : 2,
      playedTicks: draw ? 9 : 6,
      reason: 'time-limit',
      ratingEligible: true,
    })
    m.leave(2)
    m.revokeIdentity(1)
    m.evaluate(() => score(9999))
    for (let i = 0; i < 40; i++) m.advance()
    expect(m.phase).toBe('cleanup')
    expect(m.state().result).toEqual(result)
    expect(JSON.stringify(m.state())).not.toContain('account-')
  })
  it('uses total living team mass and treats a reconnect reservation as the same competitor', () => {
    const m = new MatchLifecycle(
      'team',
      'duo-battle',
      { ...gameModes['duo-battle'], durationSeconds: 1 / 30 },
      short,
    )
    assemble(m, 4, false)
    expect(m.state().seats.map((s) => s.side)).toEqual([1, 2, 1, 2])
    m.advance()
    m.connected(1, false)
    m.connected(1, true)
    m.evaluate((id) => score([0, 40, 80, 60, 15][id]!))
    expect(m.state().result).toMatchObject({
      winner: 1,
      reason: 'time-limit',
      ratingEligible: false,
    })
  })
  it('requires a distinct authenticated identity at completion for rating eligibility', () => {
    for (const rated of [false, true]) {
      const m = duel()
      assemble(m, 2, rated)
      m.advance()
      if (rated) m.revokeIdentity(2)
      m.evaluate((id) => score(id * 60))
      m.leave(2)
      m.evaluate(() => score(60))
      expect(m.state().result).toMatchObject({
        reason: 'forfeit',
        winner: 1,
        ratingEligible: false,
        standings: [
          { owner: 1, mass: 60 },
          { owner: 2, mass: 120 },
        ],
      })
    }
  })
  it('builds all configured worlds and keeps preview registration fail-closed', () => {
    expect(Object.keys(gameModes)).toHaveLength(8)
    expect(modeFoodTarget(gameModes.endless)).toBe(arenaConfig.foodTarget)
    expect(gameModes.private.spectators).toBe('private-opt-in')
    expect(readArenaOptions({})).not.toHaveProperty('previewModes')
    expect(
      readArenaOptions({ NODE_ENV: 'production', COMPETITIVE_PREVIEW_MODES: 'ranked-duel' }),
    ).not.toHaveProperty('previewModes')
    expect(() => readArenaOptions({ COMPETITIVE_PREVIEW_MODES: 'ranked-typo' })).toThrow()
    expect(readArenaOptions({ NODE_ENV: 'production' }).rankedDuelEnabled).toBe(false)
    expect(
      readArenaOptions({ NODE_ENV: 'production', RANKED_DUEL_ENABLED: 'true' }).rankedDuelEnabled,
    ).toBe(true)
    expect(() => readArenaOptions({ RANKED_DUEL_ENABLED: 'yes' })).toThrow()
    expect(() => readArenaOptions({ DUEL_ROUND_SECONDS: '181' })).toThrow()
    for (const mode of Object.values(gameModes)) {
      const arena = publicWorld(92, undefined, mode)
      expect(arena.foodCount).toBe(modeFoodTarget(mode))
      expect(arena.hazards.size).toBe(mode.hazards)
      expect(arena.size).toBe(mode.arenaSize)
      expect(groupCenter(arena.addPlayer(arena.randomPoint())).mass).toBe(mode.startingMass)
      arena.dispose()
      expect(arena.entities.size).toBe(0)
      expect(arena.players.size).toBe(0)
    }
  })
  it('can start Survival at minimum quorum and filters allies from counter-tools', () => {
    const survival = new MatchLifecycle('minimum', 'ranked-survival')
    assemble(survival, gameModes['ranked-survival'].minPlayers)
    expect(survival.phase).toBe('countdown')
    const rules = gameModes['duo-battle'],
      arena = new Arena(8, 0, undefined, rules)
    const caster = arena.addPlayer({ x: 500, y: 500 }),
      ally = arena.addPlayer({ x: 600, y: 500 }),
      foe = arena.addPlayer({ x: 700, y: 500 })
    arena.teams.set(caster.id, 1)
    arena.teams.set(ally.id, 1)
    arena.teams.set(foe.id, 2)
    arena.step(new Map([[caster.id, { ...idleInput, tool: 'wave' }]]))
    expect([...ally.cells][0]!.impulseX).toBe(0)
    expect([...foe.cells][0]!.impulseX).toBeGreaterThan(0)
    expect(caster.toolCharges.wave).toBe(0)
  })
  it('protects teammates and resolves opponents through the usual absorption formula', () => {
    const rules = gameModes['duo-battle']
    const w = new Arena(9, 0, rules.events, rules)
    const p = w.addPlayer({ x: 550, y: 550 }, 180),
      ally = w.addPlayer({ x: 550, y: 550 }, 40),
      foe = w.addPlayer({ x: 550, y: 550 }, 40)
    w.teams.set(p.id, 1)
    w.teams.set(ally.id, 1)
    w.teams.set(foe.id, 2)
    w.step(new Map([[p.id, idleInput]]))
    expect(ally.cells.size).toBe(1)
    expect(foe.cells.size).toBe(0)
    expect(w.respawn(foe.id)).toBe(false)
    expect(p.opponentsDefeated).toBe(1)
    expect(groupCenter(p).mass).toBeCloseTo(220, 0)
  })
})

it('mirrors every starting resource and resets lives, IDs, inputs and mass accounting between rounds', () => {
  const mode = gameModes['ranked-duel']
  const world = publicWorld(492, undefined, mode)
  const a = world.addPlayer({ x: 100, y: 100 }),
    b = world.addPlayer({ x: 400, y: 400 })
  const ids = [a.id, b.id] as const
  const field = () => [...world.entities.values()].filter((e) => e.kind !== 'cell')
  function mirror() {
    const key = (e: ReturnType<typeof field>[number], x: number, y: number) =>
      [e.kind, e.kind === 'food' ? e.pickup : '', x.toFixed(6), y.toFixed(6), e.mass].join('/')
    const set = new Set(field().map((e) => key(e, e.x, e.y)))
    for (const e of field()) expect(set.has(key(e, world.size - e.x, world.size - e.y))).toBe(true)
  }
  world.startDuelRound(ids, 1, 2)
  mirror()
  const start = groupCenter(a),
    other = groupCenter(b)
  expect(start.mass).toBe(other.mass)
  expect(start.x + other.x).toBe(world.size)
  expect(start.y).toBe(other.y)
  expect(a.protectedUntil).toBe(b.protectedUntil)
  world.setPlayerMass(a.id, 650)
  world.step(
    new Map([[a.id, { ...idleInput, split: true, tool: 'wave', evolve: 'phantom', eject: true }]]),
  )
  const old = [...world.entities.keys()]
  expect(a.species).toBe('phantom')
  expect(a.toolCharges.wave).toBe(0)
  world.startDuelRound(ids, 2, 2)
  mirror()
  expect(groupCenter(a)).toEqual(other)
  expect(groupCenter(b)).toEqual(start)
  expect(a.species).toBeNull()
  expect(a.toolCharges.wave).toBe(1)
  expect(a.cells.size).toBe(1)
  expect(a.cellsEaten + a.foodEaten).toBe(0)
  expect(a.splitAt).toBe(world.tick)
  expect(world.events).toHaveLength(0)
  expect(world.pellets.size).toBe(0)
  expect(Math.min(...world.entities.keys())).toBeGreaterThan(Math.max(...old))
  const f = world.massFlow
  const mass = [...world.entities.values()].reduce((n, e) => n + e.mass, 0)
  expect(mass).toBeCloseTo(
    f.spawned + f.adjusted - f.expired - f.departed - f.decayed - f.abilitySpent - f.toolSpent,
    6,
  )
})
it('caps a mixed win, loss and tied round, and preserves a decided result through host shutdown', () => {
  const m = duel()
  assemble(m, 2)
  for (let i = 0; i < 1000 && !m.finished; i++) {
    m.advance()
    m.evaluate((id) =>
      score(m.round === 1 ? (id === 1 ? 200 : 0) : m.round === 2 ? (id === 1 ? 100 : 100.1) : 60),
    )
  }
  expect(m.outcome).toMatchObject({
    winner: null,
    rounds: [
      { round: 1, reason: 'elimination', winner: 1 },
      { round: 2, reason: 'time-limit', winner: 2 },
      { round: 3, reason: 'time-limit', winner: null },
    ],
  })
  const stored = m.outcome
  m.interrupt()
  expect(m.outcome).toBe(stored)
})

it('scores final-tick contacts before timeout and counts a double elimination as a drawn round', () => {
  const m = duel()
  assemble(m, 2)
  m.advance()
  m.evaluate(() => score(0), true)
  expect(m.state().rounds).toMatchObject([
    { round: 1, reason: 'elimination', winner: null, scores: [{ mass: 0 }, { mass: 0 }] },
  ])
  for (let i = 0; i < 700 && !m.finished; i++) {
    m.advance()
    m.evaluate((id) => score(m.round === 2 ? (id === 1 ? 60 : 0) : 50), true)
  }
  expect(m.outcome).toMatchObject({
    winner: 1,
    rounds: [
      { winner: null, reason: 'elimination' },
      { winner: 1, reason: 'elimination' },
      { winner: null, reason: 'time-limit' },
    ],
    standings: [
      { owner: 1, wins: 1 },
      { owner: 2, wins: 0 },
    ],
  })
})
