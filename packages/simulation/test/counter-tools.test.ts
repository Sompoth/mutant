import { expect, it } from 'vitest'
import { arenaConfig, counterTools, speciesRules, type Species } from '@mutant-io/game-config'
import {
  Arena,
  activeAbility,
  groupCenter,
  idleInput,
  isHidden,
  isPhased,
  ticksFor,
  toolInView,
  type PlayerInput,
} from '../src/index.js'

function encounter(species: Species) {
  const a = new Arena(42, 0, 'off')
  const defender = a.addPlayer({ x: 3200, y: 3000 }, speciesRules[species].unlockMass)
  const caster = a.addPlayer({ x: 3000, y: 3000 })
  const cast = (input: Partial<PlayerInput> = {}, defend: Partial<PlayerInput> = {}) =>
    a.step(
      new Map([
        [caster.id, { ...idleInput, ...input }],
        [defender.id, { ...idleInput, ...defend }],
      ]),
    )
  return { a, caster, defender, cast }
}
it.each(['titan', 'spiky'] as const)(
  'disrupts an active %s on the same tick and preserves its pack',
  (species) => {
    const { a, caster, defender, cast } = encounter(species)
    cast({ tool: 'disruptor' }, { evolve: species, ability: true })
    expect(activeAbility(defender, a.tick)).toBeUndefined()
    expect(defender.charges[species]).toBe(speciesRules[species].ability.charges - 1)
    expect(defender.abilityReadyAt).toBeGreaterThan(a.tick)
    expect(a.events.map((e) => e.kind)).toContain('ability-end')
    expect(a.events.find((e) => e.tool === 'disruptor')?.disrupted).toBe(
      species === 'titan' ? 'shield' : 'spikes',
    )
    const ready = caster.toolReadyAt.disruptor
    cast({ tool: 'disruptor' })
    expect(a.events.some((e) => e.tool)).toBe(false)
    expect(caster.toolReadyAt.disruptor).toBe(ready)
    cast({ tool: 'wave' })
    expect(caster.toolReadyAt.wave).toBeGreaterThan(a.tick)
  },
)
it('requires a clear aimed shot and respects the distance limit', () => {
  for (const mode of ['blocked', 'miss', 'distant']) {
    const { a, caster, defender, cast } = encounter('titan')
    if (mode === 'blocked') a.addPlayer({ x: 3080, y: 3000 })
    if (mode === 'distant') {
      const first = [...defender.cells][0]!
      first.x += counterTools.disruptor.range
      a.index.update(first)
    }
    if (mode === 'miss') caster.aim = { x: 0, y: 1 }
    cast({ tool: 'disruptor' }, { evolve: 'titan', ability: true })
    expect(activeAbility(defender, a.tick)?.effect).toBe('shield')
  }
})
it('resolves the first hit in travel order on a bank and spends only the original range', () => {
  for (const mode of ['bank', 'blocked before wall', 'out of range'] as const) {
    const arena = new Arena(44, 0, 'off')
    const caster = arena.addPlayer({ x: 170, y: 2000 })
    caster.aim = { x: -1, y: 0 }
    const defender = arena.addPlayer({ x: mode === 'out of range' ? 660 : 380, y: 2000 }, 350)
    if (mode === 'blocked before wall') arena.addPlayer({ x: 80, y: 2000 })
    arena.step(
      new Map([
        [caster.id, { ...idleInput, tool: 'disruptor' }],
        [defender.id, { ...idleInput, evolve: 'titan', ability: true }],
      ]),
    )
    const shot = arena.events.find((e) => e.tool === 'disruptor')!
    expect(shot.disrupted).toBe(mode === 'bank' ? 'shield' : undefined)
    expect(shot.ricochets).toEqual(mode === 'blocked before wall' ? undefined : [{ x: 0, y: 2000 }])
    if (mode === 'out of range') {
      expect(shot.fromX + shot.x).toBeCloseTo(
        [...caster.cells][0]!.radius + counterTools.disruptor.range,
      )
      expect(activeAbility(defender, arena.tick)?.effect).toBe('shield')
    }
  }
})

it('publishes the actual path across a corner and culls each visible leg', () => {
  const arena = new Arena(4, 0),
    low = 100,
    high = arenaConfig.size - low
  const player = arena.addPlayer({ x: high, y: low })
  player.aim = { x: Math.SQRT1_2, y: -Math.SQRT1_2 }
  arena.step(new Map([[player.id, { ...idleInput, tool: 'disruptor' }]]))
  const shot = arena.events.find((e) => e.tool === 'disruptor')!
  expect(shot.ricochets).toEqual([{ x: arenaConfig.size, y: 0 }])
  expect(toolInView(shot, { x: high + 80, y: low - 80 }, 5, 5)).toBe(true)
  expect(toolInView(shot, { x: high, y: low - 90 }, 5, 5)).toBe(false)
  const reach = [...player.cells][0]!.radius + counterTools.disruptor.range
  expect(Math.hypot(arenaConfig.size - shot.x, shot.y) + Math.SQRT2 * low).toBeCloseTo(reach)
})

it('reveals in range for the configured interval and preserves phase collisions', () => {
  const { a, caster, defender, cast } = encounter('phantom')
  cast({}, { evolve: 'phantom', ability: true })
  expect(isHidden(defender, a.tick)).toBe(true)
  cast({ tool: 'dust' })
  expect(isHidden(defender, a.tick)).toBe(false)
  expect(isPhased(defender, a.tick)).toBe(true)
  const c = [...caster.cells][0]!,
    d = [...defender.cells][0]!
  c.x = d.x
  c.y = d.y
  a.index.update(c)
  cast({ tool: 'wave' })
  expect(d.impulseX).toBe(0)
  expect(caster.cells.size).toBe(1)
  while (a.tick < defender.revealedUntil) a.step()
  expect(isHidden(defender, a.tick)).toBe(true)
  expect(defender.revealedUntil).toBe(2 + ticksFor(counterTools.dust.revealSeconds))
})
it('pushes outward once per cell and leaves guarded, distant and own cells alone', () => {
  const { a, caster, defender, cast } = encounter('titan')
  const guard = a.addPlayer({ x: 2970, y: 3200 }),
    far = a.addPlayer({ x: 4000, y: 3000 })
  guard.protectedUntil = 50
  caster.protectedUntil = 50
  cast({ tool: 'wave' })
  expect(caster.protectedUntil).toBe(0)
  for (const p of [guard, far, caster]) expect([...p.cells][0]!.impulseX).toBe(0)
  const start = groupCenter(defender).x
  expect([...defender.cells][0]!.impulseX).toBeGreaterThan(0)
  for (let i = 0; i < 15; i++) a.step()
  expect(groupCenter(defender).x - start).toBeGreaterThan(65)
})
it('ends stealth only on an accepted cast, clears dust and cooldown on a new life', () => {
  const { a, caster, defender, cast } = encounter('phantom')
  cast({}, { tool: 'wave' })
  cast({}, { evolve: 'phantom', ability: true })
  cast({ tool: 'dust' }, { tool: 'wave' })
  expect(isPhased(defender, a.tick)).toBe(true)
  cast({}, { tool: 'disruptor' })
  expect(isPhased(defender, a.tick)).toBe(false)
  const enemy = a.addPlayer(groupCenter(caster), 5000)
  a.step()
  expect(enemy.cells.size).toBe(1)
  expect(a.respawn(caster.id)).toBe(true)
  expect(caster.toolReadyAt).toEqual({})
  expect(caster.revealedUntil).toBe(0)
})
