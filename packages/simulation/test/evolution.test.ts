import { gameModes } from '@mutant-io/game-config'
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

/** Packs here cost mass, as in competitive modes. Endless packs cost crystals and are host-granted. */
class MassArena extends Arena {
  constructor(seed: number, food?: number, events?: 'standard' | 'frequent' | 'off') {
    super(seed, food, events, { ...gameModes.endless, packCurrency: 'mass' })
  }
}

const origin = { x: 3000, y: 3000 }
const right = { mode: 'direction' as const, x: 1, y: 0 }
const lead = (p: Player) => [...p.cells][0]!
function step(a: Arena, p: Player, input: Partial<PlayerInput> = {}) {
  a.step(new Map([[p.id, { ...idleInput, ...input }]]))
}
function setup(species: Species, mass = 300) {
  const arena = new MassArena(41, 0),
    p = arena.addPlayer(origin, Math.max(mass, speciesRules[species].unlockMass))
  arena.setPlayerMass(p.id, mass)
  step(arena, p, { evolve: species })
  return { arena, p }
}
describe('evolution and authoritative abilities', () => {
  it('unlocks each tier at its exact peak, retains it after loss and keeps a separate cooldown per ability', () => {
    const a = new MassArena(1, 0),
      p = a.addPlayer(origin, firstUnlockMass - 1)
    step(a, p, { evolve: 'predator' })
    expect(p.species).toBeNull()
    a.addFood(origin)
    a.step()
    step(a, p, { evolve: 'predator' })
    expect(p.species).toBe('predator')
    for (const id of ['titan', 'spiky', 'phantom'] as const) {
      a.setPlayerMass(p.id, speciesRules[id].unlockMass - 0.01)
      expect(canEvolve(p, id)).toBe(false)
      step(a, p, { evolve: id })
      expect(a.actionFailures.get(p.id)).toMatch(/peak mass/)
      a.setPlayerMass(p.id, speciesRules[id].unlockMass)
      a.setPlayerMass(p.id, 48)
      step(a, p, { evolve: id })
      expect(p.species).toBe(id)
    }
    step(a, p, { evolve: 'titan', ability: true })
    const ready = p.abilityReadyAt.titan
    step(a, p, { evolve: 'predator' })
    expect(p.species).toBe('titan')
    expect(a.actionFailures.get(p.id)).toMatch(/ends/)
    while (a.tick < p.abilityUntil) a.step()
    // Titan's cooldown does not hold back the dash: each key has its own timer.
    step(a, p, { evolve: 'predator', ability: true })
    expect(p.species).toBe('predator')
    expect(activeAbility(p, a.tick)?.effect).toBe('dash')
    expect(p.abilityReadyAt.titan).toBe(ready)
    while (a.tick < p.abilityUntil) a.step()
    step(a, p, { evolve: 'titan', ability: true })
    expect(a.actionFailures.get(p.id)).toMatch(/cooling/)
    expect(a.massFlow.abilitySpent).toBe(96)
  })
  it('consumes prepaid dash charges, fixes the heading and enforces cooldown and exhaustion', () => {
    const { arena: a, p } = setup('predator')
    step(a, p, { split: true })
    const before = groupCenter(p).mass
    step(a, p, { ability: true, steering: right })
    expect(groupCenter(p).mass).toBeCloseTo(before, 8)
    const first = lead(p),
      start = a.tick,
      ready = p.abilityReadyAt.predator!
    expect(ready - start).toBe(ticksFor(12))
    expect(a.events.filter((e) => e.kind === 'ability-start')).toHaveLength(1)
    const burst = speciesRules.predator.ability
    while (a.tick < p.abilityUntil - 1) {
      const x = first.x
      step(a, p, { ability: true, steering: { ...right, x: -1 } })
      if (a.tick >= start + ticksFor(burst.windup)) expect(first.x - x).toBeGreaterThan(0)
    }
    expect(p.abilityAim).toEqual({ x: 1, y: 0 })
    expect(a.massFlow.abilitySpent).toBe(speciesRules.predator.ability.cost)
    while (a.tick < ready - 1) step(a, p)
    a.setPlayerMass(p.id, rules.metabolicFloor + 5)
    step(a, p, { ability: true })
    expect(p.charges.predator).toBe(1)
    while (a.tick < p.abilityReadyAt.predator! - 1) a.step()
    step(a, p, { ability: true })
    expect(p.charges.predator).toBe(0)
    while (a.tick < p.abilityReadyAt.predator!) a.step()
    step(a, p, { ability: true })
    expect(a.actionFailures.get(p.id)).toContain('No charges')
    // The key re-buys an empty pack from mass, which this cell does not have.
    step(a, p, { evolve: 'predator', ability: true })
    expect(a.actionFailures.get(p.id)).toContain('Needs 22 current mass')
    expect(a.massFlow.abilitySpent).toBe(12)
  })
  it('refills a living owner during a cast and at exhaustion, charging mass exactly once per purchase', () => {
    const { arena: a, p } = setup('predator')
    step(a, p, { ability: true })
    const deadline = p.abilityUntil,
      cooldown = { ...p.abilityReadyAt }
    a.setPlayerMass(p.id, 100)
    const before = groupCenter(p).mass
    step(a, p, { buyAbility: 'predator' })
    expect(p.charges.predator).toBe(5)
    expect(groupCenter(p).mass).toBeCloseTo(before - 12, 5)
    expect([p.abilityUntil, p.abilityReadyAt]).toEqual([deadline, cooldown])
    p.charges.predator = 0
    a.setPlayerMass(p.id, 21)
    step(a, p, { buyAbility: 'predator' })
    expect(p.charges.predator).toBe(0)
    a.setPlayerMass(p.id, 22)
    step(a, p, { buyAbility: 'predator' })
    expect(p.charges.predator).toBe(3)
    expect(groupCenter(p).mass).toBe(10)
  })
  it('caps dash displacement and carries its reflected heading through the rest of the burst', () => {
    const { arena: a, p } = setup('predator')
    step(a, p, { ability: true })
    const c = lead(p),
      start = c.x
    while (a.tick < p.abilityUntil - 1) a.step()
    expect(c.x - start).toBeCloseTo(180, 7)
    const edge = a.addPlayer({ x: rules.size, y: 6000 }, 310)
    step(a, edge, { evolve: 'predator', ability: true })
    const first = lead(edge),
      wallStart = first.x
    while (a.tick < edge.abilityUntil - 1) a.step()
    expect(first.x).toBeLessThan(wallStart - 140)
    expect(first.vx).toBeLessThan(0)
  })
  it('banks each dashing sibling on its own wall contact', () => {
    const { arena, p } = setup('predator')
    step(arena, p, { split: true })
    const [outer, inner] = [...p.cells]
    outer!.x = rules.size - outer!.radius - 5
    inner!.x = outer!.x - 450
    for (const c of p.cells) {
      c.vx = c.vy = c.impulseX = c.impulseY = 0
      arena.index.update(c)
    }
    step(arena, p, { ability: true })
    while (arena.tick < p.abilityUntil - 1) arena.step()
    expect(outer!.vx).toBeLessThan(0)
    expect(inner!.vx).toBeGreaterThan(0)
  })
  it('uses normal absorption thresholds while any purchased pack is idle', () => {
    function duel(attacker: Species | null, defender: Species | null, mass: number) {
      const a = new MassArena(3, 0),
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
    expect(duel(null, 'titan', 124)).toBe(1)
    expect(duel(null, 'titan', 125)).toBe(0)
    expect(duel('titan', null, 124)).toBe(1)
    expect(duel('titan', null, 125)).toBe(0)
  })
  it('resolves simultaneous shield and dash ahead of collisions; shield blocks PvP both ways until expiry', () => {
    const a = new MassArena(3, 0),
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
    expect(t.abilityReadyAt.titan! - t.abilityStartedAt).toBe(ticksFor(20))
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
      const ready = p.abilityReadyAt.phantom!
      expect(isPhased(p, a.tick)).toBe(true)
      for (let i = 0; i < 32; i++) a.step()
      expect(a.entities.has(h.id)).toBe(true)
      expect(a.entities.has(food.id)).toBe(true)
      expect(target.cells.size).toBe(1)
      expect(groupCenter(p).mass).toBeLessThan(300)
      step(a, p, { [action]: true })
      expect(isPhased(p, a.tick)).toBe(false)
      expect(a.events.map((e) => e.kind)).toContain('ability-end')
      expect(p.abilityReadyAt.phantom).toBe(ready)
      expect(ready - p.abilityStartedAt).toBe(ticksFor(18))
    },
  )
  it('ends phase on the expiry tick, rejects conflicting inputs and resets the group after death', () => {
    const { arena: a, p } = setup('phantom')
    step(a, p, { eject: true, ability: true })
    expect(p.abilityReadyAt).toEqual({})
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
    expect(p.abilityReadyAt).toEqual({})
  })
  it('preserves the species and cooldown when one of several cells is eaten', () => {
    const { arena: a, p } = setup('predator')
    step(a, p, { split: true, ability: true })
    const [first, second] = [...p.cells]
    second!.x = origin.x + 800
    a.index.update(second!)
    a.addPlayer({ x: first!.x, y: first!.y }, 550)
    const cooldown = { ...p.abilityReadyAt }
    a.step()
    expect(p.cells.size).toBe(1)
    expect(p.partialLosses).toBe(1)
    expect(p.diedAt).toBeNull()
    expect(p.species).toBe('predator')
    expect(p.abilityReadyAt).toEqual(cooldown)
  })
  it('returns each pack to normal movement, split and decay when its duration ends', () => {
    const outcomes = (['neutral', 'predator', 'titan', 'spiky', 'phantom'] as const).map((id) => {
      const a = new MassArena(1, 0),
        p = a.addPlayer(origin, 510)
      if (id !== 'neutral') step(a, p, { evolve: id, ability: true })
      for (let i = 0; i < ticksFor(4); i++) a.step()
      expect(activeAbility(p, a.tick)).toBeUndefined()
      a.setPlayerMass(p.id, 360)
      const decayed = a.massFlow.decayed
      for (let i = 0; i < 22; i++) step(a, p, { steering: right })
      const speed = lead(p).vx
      step(a, p, { split: true })
      return [
        speed,
        [...p.cells][1]!.impulseX,
        lead(p).mergeAt - a.tick,
        a.massFlow.decayed - decayed,
      ]
    })
    for (const result of outcomes.slice(1))
      result.forEach((value, i) => expect(value).toBeCloseTo(outcomes[0]![i]!, 5))
  })
  it('splits an eligible approaching rival once, conserves mass and respects shields and siblings', () => {
    const { arena: a, p } = setup('spiky', 410)
    const rival = a.addPlayer({ ...origin, x: origin.x + 140 }, 200)
    const guarded = a.addPlayer({ ...origin, y: origin.y + 144 }, 300)
    guarded.protectedUntil = 200
    const before = groupCenter(rival).mass
    step(a, p, { ability: true })
    expect(p.charges.spiky).toBe(1)
    expect(rival.cells.size).toBe(2)
    expect(groupCenter(rival).mass).toBeCloseTo(before)
    for (let i = 0; i < 12; i++) a.step()
    expect(guarded.cells.size).toBe(1)
    expect(rival.cells.size).toBe(2)
    expect(p.cells.size).toBe(1)
    expect(rival.partialLosses).toBe(0)
  })
  it('casts each ability from its own key, buying an empty pack once and never cycling', () => {
    const { arena: a, p } = setup('predator', 510)
    const spent = a.massFlow.abilitySpent
    // One input equips Titan, buys its pack and casts it.
    step(a, p, { evolve: 'titan', ability: true })
    expect(p.species).toBe('titan')
    expect(activeAbility(p, a.tick)?.effect).toBe('shield')
    expect(p.charges.titan).toBe(speciesRules.titan.ability.charges - 1)
    expect(a.massFlow.abilitySpent).toBe(spent + speciesRules.titan.ability.cost)
    const end = p.abilityUntil
    while (a.tick < end) a.step()
    // Predator still holds its own unspent pack: no second purchase.
    step(a, p, { evolve: 'predator', ability: true })
    expect(activeAbility(p, a.tick)?.effect).toBe('dash')
    expect(p.charges.predator).toBe(speciesRules.predator.ability.charges - 1)
    expect(a.massFlow.abilitySpent).toBe(spent + speciesRules.titan.ability.cost)
    while (a.tick < p.abilityUntil) a.step()
    const killer = a.addPlayer({ x: lead(p).x, y: lead(p).y }, 1500)
    a.step()
    expect(killer.opponentsDefeated).toBe(1)
    expect(p.lastSpecies).toBe('predator')
    expect(p.charges).toEqual({})
    expect(a.respawn(p.id)).toBe(true)
    expect(p.lastSpecies).toBeNull()
  })
})

describe('crystal arena packs', () => {
  it('never sells a pack for mass and adds host-granted packs to a living owner', () => {
    const a = new Arena(9, 0, 'off')
    const p = a.addPlayer(origin, 400)
    const mass = groupCenter(p).mass
    a.step(new Map([[p.id, { ...idleInput, buyAbility: 'predator', buyTool: 'dust' }]]))
    expect(p.charges.predator ?? 0).toBe(0)
    expect(p.toolCharges.dust).toBe(1)
    expect(groupCenter(p).mass).toBeGreaterThan(mass - 1)
    // Pressing an empty ability key refuses instead of charging mass.
    a.step(new Map([[p.id, { ...idleInput, evolve: 'predator', ability: true }]]))
    expect(a.actionFailures.get(p.id)).toBe('No Rapid Dash charges. Buy a pack with crystals.')
    expect(a.grantPack(p.id, 'predator')).toBeUndefined()
    expect(p.charges.predator).toBe(speciesRules.predator.ability.charges)
    expect(a.grantPack(p.id, 'dust')).toBeUndefined()
    expect(p.toolCharges.dust).toBe(3)
    // Locked tiers and dead owners are refused before the host charges anything.
    expect(a.grantPack(p.id, 'phantom')).toMatch(/^Unlocks at/)
    const dead = a.addPlayer({ x: 900, y: 900 })
    a.removePlayer(dead.id)
    expect(a.grantPack(dead.id, 'dust')).toBe('Packs are unavailable here.')
  })
})
