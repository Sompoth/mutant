import { gameModes } from '@mutant-io/game-config'
import { describe, it, expect } from 'vitest'
import {
  arenaConfig as rules,
  worldEventConfig as clock,
  worldEventRules as config,
  speciesRules,
  simulationConfig,
} from '@mutant-io/game-config'
import {
  Arena,
  groupCenter,
  idleInput,
  isPhased,
  ticksFor,
  type Food,
  type Player,
} from '../src/index.js'

/** Packs here cost mass, as in competitive modes. Endless packs cost crystals and are host-granted. */
class MassArena extends Arena {
  constructor(seed: number, food?: number, events?: 'standard' | 'frequent' | 'off') {
    super(seed, food, events, { ...gameModes.endless, packCurrency: 'mass' })
  }
}

const center = { x: 6000, y: 6000 }
function advance(a: Arena, to: number) {
  while (a.tick < to) a.step()
}
function phase(a: Arena) {
  advance(a, a.worldEvents.state.until)
  return a.worldEvents.state
}
function stock(a: Arena) {
  return [...a.entities.values()].reduce((sum, e) => sum + e.mass, 0)
}
function ledger(a: Arena) {
  const f = a.massFlow
  expect(stock(a)).toBeCloseTo(
    f.spawned + f.adjusted - f.expired - f.decayed - f.abilitySpent - f.toolSpent - f.departed,
    7,
  )
}
const first = (p: Player) => [...p.cells][0]!
const gold = (a: Arena) =>
  [...a.entities.values()].filter((e): e is Food => e.kind === 'food' && e.eventId !== undefined)

describe('world events on the host clock', () => {
  it('uses the selected private-room event frequency on the authoritative clock', () => {
    const standard = new MassArena(51, 0),
      frequent = new MassArena(51, 0, 'frequent'),
      off = new MassArena(51, 0, 'off')
    const deadline = frequent.worldEvents.state.until
    expect(
      Math.abs(deadline - standard.worldEvents.state.until * clock.frequentIntervalScale),
    ).toBeLessThan(1)
    frequent.tick = off.tick = deadline - 1
    frequent.step()
    off.step()
    expect(frequent.worldEvents.state.phase).toBe('announced')
    expect(off.worldEvents.state.phase).toBe('scheduled')
    expect(off.worldEvents.trigger(off, 'golden-rain')).toBe(false)
  })
  it('replays bounded, non-overlapping alternation every three to five minutes with the advertised warning and duration', () => {
    function cycle(seed: number) {
      const a = new MassArena(seed, 0),
        timeline = []
      let last = 0,
        lastKind
      for (let n = 0; n < 4; n++) {
        const announced = phase(a),
          kind = announced.kind!
        expect(announced.phase).toBe('announced')
        expect(a.tick - last).toBeGreaterThanOrEqual(ticksFor(clock.minInterval))
        expect(a.tick - last).toBeLessThanOrEqual(ticksFor(clock.maxInterval))
        expect(kind).not.toBe(lastKind)
        last = a.tick
        lastKind = kind
        timeline.push(announced)
        for (const coordinate of Object.values(announced.center!)) {
          expect(coordinate - config[kind].radius).toBeGreaterThanOrEqual(clock.edgeMargin)
          expect(coordinate + config[kind].radius).toBeLessThanOrEqual(
            rules.size - clock.edgeMargin,
          )
        }
        expect(announced.until - a.tick).toBe(ticksFor(clock.announcement))
        expect(a.worldEvents.trigger(a, 'black-hole')).toBe(false)
        expect(phase(a).phase).toBe('active')
        expect(a.worldEvents.state.activeUntil - a.tick).toBe(ticksFor(config[kind].duration))
        expect(phase(a).phase).toBe('ending')
        expect(a.worldEvents.state.until - a.tick).toBe(ticksFor(clock.ending))
        expect(phase(a).phase).toBe('completed')
        expect(phase(a).phase).toBe('cooldown')
        expect(phase(a).phase).toBe('scheduled')
      }
      return timeline
    }
    expect(cycle(142)).toEqual(cycle(142))
    expect(cycle(431)).not.toEqual(cycle(142))
  })
  it('credits only actual gold once and preserves the ordinary food target, cap, lifetime and mass ledger', () => {
    const a = new MassArena(233, 12),
      events = a.worldEvents
    const one = a.addPlayer(center),
      two = a.addPlayer({ x: 1000, y: 1000 })
    events.trigger(a, 'golden-rain', center)
    advance(a, events.state.until - 1)
    expect(gold(a)).toHaveLength(0)
    a.step()
    const drop = gold(a)[0]!
    expect(drop.mass).toBe(rules.foodMass * config['golden-rain'].foodMultiplier)
    expect(Math.hypot(drop.x - center.x, drop.y - center.y)).toBeLessThanOrEqual(
      config['golden-rain'].radius,
    )
    Object.assign(first(one), { x: drop.x, y: drop.y })
    a.index.update(first(one))
    a.step()
    const report = events.report(one.id)!
    expect(report.goldCollected).toBeGreaterThanOrEqual(1)
    expect(report.massGained).toBe(report.goldCollected * drop.mass)
    events.collect(one.id, drop)
    expect(events.report(one.id)).toEqual(report)
    expect(events.report(two.id)).toBeNull()
    let oldest = gold(a)[0]!,
      age = a.tick
    while (events.state.phase !== 'completed') {
      a.step()
      const s = events.inspect()
      expect(s.liveDrops).toBeLessThanOrEqual(config['golden-rain'].maxLive)
      expect(s.spawned).toBeLessThanOrEqual(config['golden-rain'].maxSpawned)
      expect(a.foodCount).toBe(12)
      if (a.tick - age >= ticksFor(config['golden-rain'].lifetime)) {
        expect(a.entities.has(oldest.id)).toBe(false)
        oldest = gold(a)[0] ?? oldest
        age = a.tick
      }
    }
    expect(gold(a)).toHaveLength(0)
    ledger(a)
    expect(events.report(one.id)).not.toBeNull()
    a.removePlayer(one.id)
    expect(events.report(one.id)).toBeNull()
  })
  it('clears expired effects and food after natural completion and cancellation across repeated cycles', () => {
    const a = new MassArena(717, 0)
    for (let i = 0; i < 48; i++) {
      expect(a.worldEvents.trigger(a, i % 2 ? 'black-hole' : 'golden-rain', center)).toBe(true)
      phase(a)
      if (i % 3 === 0) {
        phase(a)
        phase(a)
      } else {
        advance(a, a.tick + ticksFor(2))
        expect(a.worldEvents.cancel(a)).toBe(true)
        expect(a.worldEvents.state.cancelled).toBe(true)
      }
      expect(a.worldEvents.cancel(a)).toBe(false)
      expect(a.worldEvents.inspect()).toMatchObject({
        phase: 'completed',
        liveDrops: 0,
        moving: 0,
        participants: 0,
      })
      expect(a.entities.size).toBe(0)
      phase(a)
      phase(a)
    }
    ledger(a)
  })
  it('accelerates inward with falloff, caps displacement, moves food and pellets and leaves hazards and protected spawns safe', () => {
    const a = new MassArena(18, 0),
      e = a.worldEvents,
      h = config['black-hole']
    const fresh = a.addPlayer({ x: 2000, y: 2000 })
    fresh.protectedUntil = ticksFor(60)
    e.trigger(a, 'black-hole', first(fresh))
    expect(e.blocksSpawn(first(fresh), first(fresh).radius)).toBe(false)
    e.cancel(a)
    phase(a)
    expect(e.trigger(a, 'black-hole', center)).toBe(true)
    const spawn = a.findSpawn(center, 1)!
    expect(Math.hypot(spawn.x - center.x, spawn.y - center.y)).toBeGreaterThan(h.radius)
    const near = a.addFood({ x: center.x + 180, y: center.y }),
      far = a.addFood({ x: center.x + 500, y: center.y })
    const middle = a.addFood(center),
      outside = a.addFood({ x: center.x + h.radius + 1, y: center.y })
    const hazard = a.addHazard({ x: center.x - 300, y: center.y })
    const p = a.addPlayer({ x: center.x, y: center.y + 380 }, 120)
    Object.assign(first(fresh), { x: center.x + 10, y: center.y - 110 })
    a.index.update(first(fresh))
    phase(a)
    const t = simulationConfig.ticksPerSecond
    expect(center.x + 180 - near.x).toBeCloseTo((h.acceleration * (1 - 180 / h.radius)) / t ** 2, 7)
    expect(center.x + 500 - far.x).toBeLessThan(center.x + 180 - near.x)
    a.step(new Map([[p.id, { steering: { mode: 'direction', x: 1, y: 0 }, eject: true }]]))
    const pellet = [...a.pellets][0]!,
      oldY = pellet.y
    for (let i = 0; i < 60; i++) {
      const x = near.x
      a.step()
      expect(x - near.x).toBeLessThanOrEqual(h.maxPullSpeed / t + 0.00001)
      expect(near.x).toBeGreaterThanOrEqual(center.x)
    }
    expect(pellet.y).toBeLessThan(oldY)
    expect(far.movedAt).toBe(a.tick)
    expect(middle).toMatchObject(center)
    expect(outside.movedAt).toBeUndefined()
    expect(first(fresh)).toMatchObject({ x: center.x + 10, y: center.y - 110 })
    expect(e.report(fresh.id)).toBeNull()
    expect(hazard.x).toBe(center.x - 300)
    expect(near.x - near.radius).toBeGreaterThanOrEqual(0)
    ledger(a)
  })
  it.each([40, 1200])(
    'lets a %s-mass organism leave the core and the attraction field under normal steering',
    (mass) => {
      const a = new MassArena(7, 0),
        e = a.worldEvents
      e.trigger(a, 'black-hole', center)
      phase(a)
      const p = a.addPlayer(center, mass),
        c = first(p)
      const commands = new Map([[p.id, { steering: { mode: 'direction' as const, x: 1, y: 0 } }]])
      while (a.tick < e.state.activeUntil - 1) a.step(commands)
      expect(c.x - center.x).toBeGreaterThan(config['black-hole'].radius)
      expect(e.report(p.id)!.massDrained).toBeGreaterThan(0)
      expect(c.mass).toBeGreaterThan(rules.metabolicFloor)
      ledger(a)
    },
  )
  it.each(['titan', 'phantom', 'predator'] as const)(
    'applies the same field during %s abilities and counts exposure once per owner and tick',
    (species) => {
      const a = new MassArena(33, 0),
        e = a.worldEvents
      e.trigger(a, 'black-hole', center)
      phase(a)
      const p = a.addPlayer(center, speciesRules[species].unlockMass)
      a.step(new Map([[p.id, { ...idleInput, split: true, evolve: species }]]))
      expect(p.cells.size).toBe(2)
      a.step(new Map([[p.id, { ...idleInput, ability: true }]]))
      expect(p.abilityUntil).toBeGreaterThan(a.tick)
      if (species === 'phantom') expect(isPhased(p, a.tick)).toBe(true)
      const report = e.report(p.id)!
      expect(report.exposureTicks).toBe(2)
      expect(report.massDrained).toBeGreaterThan(0)
      ledger(a)
      a.setPlayerMass(p.id, rules.metabolicFloor + 0.00001)
      for (let i = 0; i < 18; i++) a.step()
      expect(groupCenter(p).mass).toBeCloseTo(rules.metabolicFloor, 7)
      expect(e.report(p.id)!.exposureTicks).toBe(20)
      ledger(a)
    },
  )
  it('retains almost 89 percent of a starting group after a minute without food', () => {
    const a = new MassArena(1, 0),
      p = a.addPlayer(center)
    advance(a, ticksFor(60))
    expect(groupCenter(p).mass).toBeCloseTo(40 * (1 - 0.002) ** 60, 8)
    ledger(a)
  })
})

it('requires three actual treasure drops and expires stock on cancellation', () => {
  const a = new MassArena(21, 0)
  a.worldEvents.trigger(a, 'treasure-zone', center)
  phase(a)
  const p = a.addPlayer(center)
  for (let i = 0; i < 3; i++) {
    const f = gold(a)[0]!
    Object.assign(first(p), { x: f.x, y: f.y })
    a.index.update(first(p))
    a.step()
  }
  expect(a.worldEvents.report(p.id)?.qualified).toBe(true)
  a.worldEvents.cancel(a)
  expect(gold(a)).toEqual([])
  ledger(a)
})
it('defeats the boss only with real spent pellets and credits contributors', () => {
  const a = new MassArena(21, 0)
  a.worldEvents.trigger(a, 'world-boss', center)
  phase(a)
  const p = a.addPlayer({ x: center.x - 165, y: center.y }, 300)
  for (let n = 0; n < ticksFor(40) && a.worldEvents.state.phase !== 'completed'; n++)
    a.step(new Map([[p.id, { ...idleInput, eject: true, ejectTarget: center }]]))
  expect(a.worldEvents.state.progress).toBe(0)
  expect(a.worldEvents.report(p.id)?.qualified).toBe(true)
  expect(a.massFlow.expired).toBeGreaterThanOrEqual(config['world-boss'].health * rules.ejectMass)
  ledger(a)
})
it('requires a contributor to survive through the boss defeat', () => {
  const arena = new MassArena(21, 0)
  arena.worldEvents.trigger(arena, 'world-boss', center)
  phase(arena)
  const position = { x: center.x - 165, y: center.y }
  const early = arena.addPlayer(position, 180)
  const shoot = { ...idleInput, eject: true, ejectTarget: center }
  const deadline = arena.tick + ticksFor(35)
  while (
    (arena.worldEvents.report(early.id)?.points ?? 0) < config['world-boss'].minHits &&
    arena.tick < deadline
  )
    arena.step(new Map([[early.id, shoot]]))
  expect(arena.worldEvents.report(early.id)?.points).toBe(config['world-boss'].minHits)
  const survivor = arena.addPlayer(position, 450)
  arena.step()
  expect(early.cells.size).toBe(0)
  while (arena.worldEvents.state.phase !== 'completed' && arena.tick < deadline)
    arena.step(new Map([[survivor.id, shoot]]))
  expect(arena.worldEvents.state.progress).toBe(0)
  expect(arena.worldEvents.report(early.id)?.qualified).toBe(false)
  expect(arena.worldEvents.report(survivor.id)?.qualified).toBe(true)
  ledger(arena)
})
it('transits a living group once, denies occupied exits and preserves mass and index', () => {
  const a = new MassArena(21, 0)
  a.worldEvents.trigger(a, 'portals', center)
  phase(a)
  const exit = a.worldEvents.state.exit!,
    p = a.addPlayer(center),
    r = a.addPlayer(exit)
  advance(a, a.tick + 6)
  expect(groupCenter(p).x).toBe(center.x)
  a.removePlayer(r.id)
  Object.assign(first(p), { x: center.x + 220 })
  a.index.update(first(p))
  advance(a, a.tick + 3)
  Object.assign(first(p), center)
  a.index.update(first(p))
  advance(a, a.tick + 3)
  expect(groupCenter(p).x).toBe(exit.x)
  advance(a, a.tick + ticksFor(9))
  expect(a.worldEvents.report(p.id)?.points).toBe(1)
  expect(a.index.query(exit.x - 2, exit.y - 2, exit.x + 2, exit.y + 2)).toContain(first(p))
  ledger(a)
})
it('counts one owner regardless of cells and requires consecutive uncontested capture', () => {
  const a = new MassArena(1, 0)
  a.worldEvents.trigger(a, 'king-arena', center)
  phase(a)
  const p = a.addPlayer({ x: center.x - 130, y: center.y }),
    other = a.addPlayer({ x: center.x + 130, y: center.y })
  advance(a, a.tick + ticksFor(3))
  expect(a.worldEvents.state.contested).toBe(true)
  a.removePlayer(other.id)
  advance(a, a.tick + ticksFor(config['king-arena'].captureSeconds))
  expect(a.worldEvents.state.phase).toBe('completed')
  expect(a.worldEvents.report(p.id)?.qualified).toBe(true)
  ledger(a)
})
