import { expect, it } from 'vitest'
import {
  arenaConfig,
  arenaPickupConfig,
  counterToolIds,
  speciesChoices,
  speciesRules,
} from '@mutant-io/game-config'
import { Arena, activeAbility, groupCenter, idleInput, isHidden, ticksFor } from '../src/index.js'

it.each(speciesChoices)(
  'instantly activates a %s pickup without equipping or purchasing its pack',
  (species) => {
    const a = new Arena(234, 0, 'off'),
      owner = a.addPlayer({ x: 3000, y: 3000 }),
      c = [...owner.cells][0]!
    owner.abilityReadyAt = { [species]: 1000 }
    const token = a.addPickup(c, species)
    a.step()
    expect(a.events.filter((e) => e.sourceId === token.id && e.pickup === species)).toHaveLength(1)
    expect(a.entities.has(token.id)).toBe(false)
    expect(activeAbility(owner, a.tick)).toEqual(speciesRules[species].ability)
    expect(owner.species).toBeNull()
    expect(owner.charges).toEqual({})
    expect(owner.abilityReadyAt).toEqual({ [species]: 1000 })
    expect(groupCenter(owner).mass).toBe(arenaConfig.startMass + arenaConfig.foodMass)
    expect(isHidden(owner, a.tick)).toBe(speciesRules[species].ability.effect === 'phase')
    for (let i = 0; i < ticksFor(speciesRules[species].ability.duration); i++) a.step()
    expect(owner.fieldSpecies).toBeNull()
    expect(activeAbility(owner, a.tick)).toBeUndefined()
    expect(a.events.find((e) => e.kind === 'ability-end')?.species).toBe(species)
  },
)

it.each(counterToolIds)(
  'grants one %s use to the winning cell owner without resetting cooldown',
  (tool) => {
    const a = new Arena(57, 0, 'off'),
      owner = a.addPlayer({ x: 3000, y: 3000 }),
      other = a.addPlayer(groupCenter(owner))
    owner.toolReadyAt[tool] = 200
    const item = a.addPickup(groupCenter(owner), tool)
    a.step()
    a.step()
    expect(owner.toolCharges[tool]).toBe(2)
    expect(other.toolCharges[tool]).toBe(1)
    expect(owner.toolReadyAt[tool]).toBe(200)
    expect(a.entities.has(item.id)).toBe(false)
  },
)

it('replaces a field ability cleanly and returns to the equipped form when disrupted', () => {
  const a = new Arena(50, 0, 'off'),
    owner = a.addPlayer({ x: 2500, y: 2000 }, 55),
    attacker = a.addPlayer({ x: 2250, y: 2000 })
  owner.species = 'phantom'
  owner.charges.phantom = 2
  a.addPickup(groupCenter(owner), 'predator')
  a.step()
  a.addPickup(groupCenter(owner), 'titan')
  a.step()
  expect(a.events.filter((e) => e.kind === 'ability-end').map((e) => e.species)).toEqual([
    'predator',
  ])
  a.step(new Map([[attacker.id, { ...idleInput, tool: 'disruptor' }]]))
  expect(activeAbility(owner, a.tick)).toBeUndefined()
  expect(owner.fieldSpecies).toBeNull()
  expect(owner.species).toBe('phantom')
  expect(owner.charges.phantom).toBe(2)
})
it('distributes a bounded seeded supply and preserves ordinary food accounting', () => {
  const spawn = () => {
    const a = new Arena(725, arenaConfig.foodTarget, 'off')
    for (let t = 0; t < Math.max(arenaPickupConfig.abilities, arenaPickupConfig.counters) + 1; t++)
      a.step()
    const picks = [...a.entities.values()].filter((e) => e.kind === 'food' && e.pickup)
    expect(a.foodCount).toBe(a.entities.size - picks.length)
    return picks
  }
  const picks = spawn()
  expect(picks).toHaveLength(arenaPickupConfig.abilities + arenaPickupConfig.counters)
  expect(picks).toEqual(spawn())
})
