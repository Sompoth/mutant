import { describe, expect, it } from 'vitest'
import {
  arenaConfig as rules,
  firstUnlockMass,
  speciesRules,
  type Species,
} from '@mutant-io/game-config'
import {
  Arena,
  activeAbility,
  canEvolve,
  groupCenter,
  idleInput,
  isPhased,
  ticksFor,
  type Player,
  type PlayerInput,
} from '../src/index.js'

const origin = { x: 3000, y: 3000 }
const right = { mode: 'direction' as const, x: 1, y: 0 }
const lead = (p: Player) => [...p.cells][0]!
function step(a: Arena, p: Player, input: Partial<PlayerInput> = {}) {
  a.step(new Map([[p.id, { ...idleInput, ...input }]]))
}
function setup(species: Species, mass = 300) {
  const arena = new Arena(41, 0),
    p = arena.addPlayer(origin, Math.max(mass, speciesRules[species].unlockMass))
  arena.setPlayerMass(p.id, mass)
  step(arena, p, { evolve: species })
  return { arena, p }
}
describe('evolution and authoritative abilities', () => {
  it('unlocks each tier at its exact peak, retains it after loss and keeps cooldown across switches', () => {
    const a = new Arena(1, 0),
      p = a.addPlayer(origin, firstUnlockMass - 1)
    step(a, p, { evolve: 'predator' })
    expect(p.species).toBeNull()
    a.addFood(origin)
    a.step()
    step(a, p, { evolve: 'predator' })
    expect(p.species).toBe('predator')
    for (const id of ['titan', 'phantom'] as const) {
      a.setPlayerMass(p.id, speciesRules[id].unlockMass - 0.01)
      expect(canEvolve(p, id)).toBe(false)
      step(a, p, { evolve: id })
      expect(a.actionFailures.get(p.id)).toMatch(/locked/)
      a.setPlayerMass(p.id, speciesRules[id].unlockMass)
      a.setPlayerMass(p.id, 42)
      step(a, p, { evolve: id })
      expect(p.species).toBe(id)
    }
    step(a, p, { evolve: 'titan', ability: true })
    const ready = p.abilityReadyAt
    step(a, p, { evolve: 'predator' })
    expect(p.species).toBe('titan')
    expect(a.actionFailures.get(p.id)).toMatch(/ends/)
    while (a.tick < p.abilityUntil) a.step()
    step(a, p, { evolve: 'predator', ability: true })
    expect(p.species).toBe('predator')
    expect(p.abilityReadyAt).toBe(ready)
    expect(a.actionFailures.get(p.id)).toMatch(/cooling/)
    expect(a.massFlow.abilitySpent).toBe(0)
  })
  it('charges one dash across living cells, fixes its heading, checks the floor and enforces cooldown', () => {
    const { arena: a, p } = setup('predator')
    step(a, p, { split: true })
    const before = groupCenter(p).mass
    step(a, p, { ability: true, steering: right })
    expect(groupCenter(p).mass).toBeCloseTo(before - speciesRules.predator.ability.cost, 8)
    const first = lead(p),
      start = a.tick,
      ready = p.abilityReadyAt
    expect(ready - start).toBe(ticksFor(12))
    expect(a.events.filter((e) => e.kind === 'ability-start')).toHaveLength(1)
    const burst = speciesRules.predator.ability
    while (a.tick < p.abilityUntil - 1) {
      const x = first.x
      step(a, p, { ability: true, steering: { ...right, x: -1 } })
      if (a.tick >= start + ticksFor(burst.windup)) expect(first.x - x).toBeGreaterThan(0)
    }
    expect(p.abilityAim).toEqual({ x: 1, y: 0 })
    expect(a.massFlow.abilitySpent).toBe(6)
    while (a.tick < ready - 1) step(a, p)
    a.setPlayerMass(p.id, rules.metabolicFloor + 5)
    step(a, p, { ability: true })
    expect(a.actionFailures.get(p.id)).toMatch(/needs/i)
    expect(p.abilityReadyAt).toBe(ready)
    a.setPlayerMass(p.id, 25)
    step(a, p, { ability: true })
    expect(a.massFlow.abilitySpent).toBe(12)
  })
  it('caps straight-line dash displacement and stops at the arena edge', () => {
    const { arena: a, p } = setup('predator')
    step(a, p, { ability: true })
    const c = lead(p),
      start = c.x
    while (a.tick < p.abilityUntil - 1) a.step()
    expect(c.x - start).toBeCloseTo(180, 7)
    const edge = a.addPlayer({ x: rules.size, y: 6000 }, 310)
    step(a, edge, { evolve: 'predator', ability: true })
    for (let i = 0; i < 21; i++) a.step()
    expect(lead(edge).x + lead(edge).radius).toBeLessThanOrEqual(rules.size)
  })
  it('keeps the base attacker ratio and applies armor only to a defending Titan', () => {
    function duel(attacker: Species | null, defender: Species | null, mass: number) {
      const a = new Arena(3, 0),
        big = a.addPlayer(origin, 300),
        small = a.addPlayer({ x: 5000, y: 3000 }, 300)
      a.step(
        new Map([
          [big.id, { ...idleInput, ...(attacker ? { evolve: attacker } : {}) }],
          [small.id, { ...idleInput, ...(defender ? { evolve: defender } : {}) }],
        ]),
      )
      a.setPlayerMass(big.id, mass)
      a.setPlayerMass(small.id, 100)
      Object.assign(lead(small), origin)
      a.index.update(lead(small))
      a.step()
      return small.cells.size
    }
    expect(duel(null, 'titan', 149)).toBe(1)
    expect(duel(null, 'titan', 150)).toBe(0)
    expect(duel('titan', null, 124)).toBe(1)
    expect(duel('titan', null, 125)).toBe(0)
  })
  it('resolves simultaneous shield and dash ahead of collisions; shield blocks PvP both ways until expiry', () => {
    const a = new Arena(3, 0),
      t = a.addPlayer(origin, 300),
      hunter = a.addPlayer({ x: 5000, y: 3000 }, 620)
    a.step(
      new Map([
        [hunter.id, { ...idleInput, evolve: 'predator' }],
        [t.id, { ...idleInput, evolve: 'titan' }],
      ]),
    )
    Object.assign(lead(hunter), origin)
    a.index.update(lead(hunter))
    a.addFood(origin)
    a.step(
      new Map([
        [hunter.id, { ...idleInput, ability: true }],
        [t.id, { ...idleInput, ability: true }],
      ]),
    )
    expect(t.cells.size).toBe(1)
    // Remaining in contact with a shielded Titan cannot cause a duel in either direction.
    a.removePlayer(hunter.id)
    const prey = a.addPlayer(origin, 20)
    a.addFood(origin)
    const food = t.foodEaten
    a.step()
    expect(prey.cells.size).toBe(1)
    expect(t.foodEaten).toBe(food + 1)
    const end = t.abilityUntil
    expect(end - t.abilityStartedAt).toBe(ticksFor(2.5))
    const before = groupCenter(t).mass
    while (a.tick < end - 1) a.step()
    expect(groupCenter(t).mass).toBeLessThan(before)
    expect(activeAbility(t, a.tick)?.effect).toBe('shield')
    a.step()
    expect(prey.cells.size).toBe(0)
    expect(t.abilityReadyAt - t.abilityStartedAt).toBe(ticksFor(20))
  })
  it('allows hazards to fracture a shielded Titan without breaking its active shield', () => {
    const { arena: a, p } = setup('titan')
    const h = a.addHazard(origin)
    step(a, p, { ability: true })
    expect(a.entities.has(h.id)).toBe(false)
    expect(p.cells.size).toBe(rules.hazardPieces)
    expect(activeAbility(p, a.tick)?.effect).toBe('shield')
  })
  it.each(['split', 'eject'] as const)(
    'phase passes through hazards, food and rivals until %s cancels it',
    (action) => {
      const { arena: a, p } = setup('phantom')
      const h = a.addHazard(origin),
        food = a.addFood(origin),
        target = a.addPlayer({ x: origin.x + 48, y: origin.y }, 12)
      step(a, p, { ability: true })
      const ready = p.abilityReadyAt
      expect(isPhased(p, a.tick)).toBe(true)
      for (let i = 0; i < 32; i++) a.step()
      expect(a.entities.has(h.id)).toBe(true)
      expect(a.entities.has(food.id)).toBe(true)
      expect(target.cells.size).toBe(1)
      expect(groupCenter(p).mass).toBeLessThan(300)
      step(a, p, { [action]: true })
      expect(isPhased(p, a.tick)).toBe(false)
      expect(a.events.map((e) => e.kind)).toContain('ability-end')
      expect(p.abilityReadyAt).toBe(ready)
      expect(ready - p.abilityStartedAt).toBe(ticksFor(18))
    },
  )
  it('ends phase on the expiry tick, rejects conflicting inputs and resets the group after death', () => {
    const { arena: a, p } = setup('phantom')
    step(a, p, { eject: true, ability: true })
    expect(p.abilityReadyAt).toBe(0)
    step(a, p, { ability: true })
    const giant = a.addPlayer(origin, 1500),
      end = p.abilityUntil
    expect(end - p.abilityStartedAt).toBe(ticksFor(3))
    while (a.tick < end - 1) a.step()
    expect(p.cells.size).toBe(1)
    a.step()
    expect(giant.cellsEaten).toBe(1)
    expect(p.species).toBeNull()
    expect(a.respawn(p.id)).toBe(true)
    expect(canEvolve(p)).toBe(false)
    expect(p.abilityReadyAt).toBe(0)
  })
  it('preserves the species and cooldown when one of several cells is eaten', () => {
    const { arena: a, p } = setup('predator')
    step(a, p, { split: true, ability: true })
    const [first, second] = [...p.cells]
    second!.x = origin.x + 800
    a.index.update(second!)
    a.addPlayer({ x: first!.x, y: first!.y }, 550)
    const cooldown = p.abilityReadyAt
    a.step()
    expect(p.cells.size).toBe(1)
    expect(p.species).toBe('predator')
    expect(p.abilityReadyAt).toBe(cooldown)
  })
  it('gives species distinct movement, voluntary launch, merge and excess decay', () => {
    const outcomes = (['neutral', 'predator', 'titan', 'phantom'] as const).map((species) => {
      const a = new Arena(1, 0),
        p = a.addPlayer(origin, speciesRules.phantom.unlockMass)
      a.setPlayerMass(p.id, 360)
      step(a, p, species === 'neutral' ? {} : { evolve: species })
      for (let i = 0; i < 22; i++) step(a, p, { steering: right })
      const speed = lead(p).vx,
        decay = a.massFlow.decayed
      step(a, p, { split: true })
      return { speed, decay, impulse: [...p.cells][1]!.impulseX, merge: lead(p).mergeAt - a.tick }
    })
    const [neutral, predator, titan, phantom] = outcomes
    expect(predator!.speed / neutral!.speed).toBeCloseTo(1.08, 3)
    expect(titan!.speed / neutral!.speed).toBeCloseTo(0.92, 3)
    expect(phantom!.speed / neutral!.speed).toBeCloseTo(1.05, 3)
    expect(predator!.decay).toBeGreaterThan(neutral!.decay)
    expect(predator!.impulse / neutral!.impulse).toBeCloseTo(1.15)
    expect(phantom!.merge / neutral!.merge).toBeCloseTo(0.75, 2)
  })
})
