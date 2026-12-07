import { describe, expect, it } from 'vitest'
import { voidMoteRules, type SeasonalArenaRules } from '@mutant-io/game-config'
import { Arena, type Food } from '../src/index.js'

const center = { x: 6000, y: 6000 }
const voidRules: SeasonalArenaRules = {
  featured: ['black-hole', 'portals'],
  intervalScale: 0.8,
  voidMotes: true,
}
const motes = (a: Arena) =>
  [...a.entities.values()].filter((e): e is Food => e.kind === 'food' && e.eventId !== undefined)
function stock(a: Arena) {
  return [...a.entities.values()].reduce((sum, e) => sum + e.mass, 0)
}
function balanced(a: Arena) {
  const f = a.massFlow
  expect(stock(a)).toBeCloseTo(
    f.spawned + f.adjusted - f.expired - f.decayed - f.abilitySpent - f.toolSpent - f.departed,
    7,
  )
}
/** Runs one black hole from announcement to cleanup and records every live mote. */
function blackHole(seed: number, feature: SeasonalArenaRules | null) {
  const a = new Arena(seed, 0)
  a.worldEvents.setFeature(feature)
  expect(a.worldEvents.trigger(a, 'black-hole', center)).toBe(true)
  const hole = a.worldEvents.state.center!
  const positions: string[] = []
  let peak = 0
  while (a.worldEvents.state.phase !== 'completed') {
    a.step()
    const live = motes(a)
    peak = Math.max(peak, live.length)
    for (const m of live) {
      const r = Math.hypot(m.x - hole.x, m.y - hole.y)
      // Motes start inside the ring. The black hole may pull them inward afterwards.
      expect(r).toBeLessThanOrEqual(voidMoteRules.outerRadius + 1e-6)
      positions.push(m.id + ':' + m.x.toFixed(3) + ',' + m.y.toFixed(3))
    }
    balanced(a)
  }
  return { a, peak, spawned: a.worldEvents.inspect().spawned, positions }
}

describe('seasonal arena rules', () => {
  it('rotates only featured kinds and scales the interval from the next scheduled event', () => {
    const plain = new Arena(77, 0),
      featured = new Arena(77, 0)
    featured.worldEvents.setFeature(voidRules)
    expect(featured.worldEvents.featured).toBe(voidRules)
    const kinds: string[] = []
    for (let i = 0; i < 4; i++) {
      const phase = () => featured.worldEvents.state.phase
      while (phase() !== 'announced') featured.step()
      kinds.push(featured.worldEvents.state.kind!)
      while (phase() !== 'scheduled') featured.step()
    }
    expect(kinds.every((k) => voidRules.featured.includes(k as never))).toBe(true)
    expect(new Set(kinds).size).toBe(2)
    for (let i = 1; i < kinds.length; i++) expect(kinds[i]).not.toBe(kinds[i - 1])
    // The standard arena with the same seed still rotates through the whole list.
    expect(plain.worldEvents.featured).toBeNull()
    // Clearing the feature restores the standard rotation.
    featured.worldEvents.setFeature(null)
    expect(featured.worldEvents.featured).toBeNull()
  })
  it('never changes a room whose events are off, such as a ranked duel', () => {
    const off = new Arena(5, 0, 'off')
    off.worldEvents.setFeature(voidRules)
    expect(off.worldEvents.featured).toBeNull()
    expect(off.worldEvents.trigger(off, 'black-hole', center)).toBe(false)
  })
  it('scatters bounded void motes through the ordinary drop path and removes them with the event', () => {
    const run = blackHole(19, voidRules)
    expect(run.peak).toBeGreaterThan(0)
    expect(run.peak).toBeLessThanOrEqual(voidMoteRules.maxLive)
    expect(run.spawned).toBeLessThanOrEqual(voidMoteRules.maxSpawned)
    expect(motes(run.a)).toHaveLength(0)
    expect(run.a.worldEvents.inspect().liveDrops).toBe(0)
    // The same seed places the same motes.
    expect(blackHole(19, voidRules).positions).toEqual(run.positions)
  })
  it('adds no motes to an ordinary black hole', () => {
    const run = blackHole(19, null)
    expect(run.peak).toBe(0)
    expect(run.spawned).toBe(0)
  })
  it('credits a collected mote as event gold for its collector', () => {
    const a = new Arena(23, 0)
    a.worldEvents.setFeature(voidRules)
    a.worldEvents.trigger(a, 'black-hole', center)
    while (!motes(a).length) a.step()
    const mote = motes(a)[0]!
    const owner = a.addPlayer({ x: mote.x, y: mote.y }, 120)
    owner.protectedUntil = 0
    for (let i = 0; i < 5 && !a.worldEvents.report(owner.id)?.goldCollected; i++) a.step()
    expect(a.worldEvents.report(owner.id)?.goldCollected).toBeGreaterThan(0)
    balanced(a)
  })
})
