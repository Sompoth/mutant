import { MassArena } from './mass-arena.js'
import { expect, it } from 'vitest'
import { idleInput, ticksFor } from '@mutant-io/simulation'
import { ArenaLife, EventCredits } from '../src/progression/arena-life.js'

it('credits an active event once per guest even if a new life inherits its arena participation report', () => {
  const arena = new MassArena(1701, 0),
    point = { x: 6000, y: 6000 },
    player = arena.addPlayer(point)
  const credits = new EventCredits()
  expect(arena.worldEvents.trigger(arena, 'golden-rain', point)).toBe(true)
  while (arena.worldEvents.state.phase === 'announced') arena.step(new Map())
  const gold = [...arena.entities.values()].find(
    (e) => e.kind === 'food' && e.eventId !== undefined,
  )
  if (gold?.kind !== 'food') throw Error('Expected a golden nutrient')
  arena.worldEvents.collect(player.id, gold)
  const first = new ArenaLife('guest', credits)
  first.observe(arena, player, () => 'human')
  expect(first.finish(player)?.events).toBe(1)
  const next = new ArenaLife('guest', credits)
  next.observe(arena, player, () => 'human')
  expect(next.finish(player)?.events).toBe(0)
})

it('records the first host evolution and completed ability casts in connected-life telemetry', () => {
  const a = new MassArena(51, 0, 'off'),
    p = a.addPlayer({ x: 500, y: 500 }, 625),
    life = new ArenaLife('guest', new EventCredits())
  const observe = () => life.observe(a, p, () => 'human')
  for (let i = 0; i < ticksFor(2); i++) {
    a.step()
    observe()
  }
  a.step(new Map([[p.id, { ...idleInput, evolve: 'titan', ability: true }]]))
  observe()
  a.step(new Map([[p.id, { ...idleInput, ability: true }]]))
  observe()
  expect(life.finish(p)).toMatchObject({ abilityCasts: 1, firstEvolutionSeconds: 2 })
})

it('counts seasonal gold and black-hole time from host reports without inheriting a previous life', () => {
  const arena = new MassArena(1701, 0),
    point = { x: 6000, y: 6000 },
    player = arena.addPlayer(point)
  const credits = new EventCredits()
  expect(arena.worldEvents.trigger(arena, 'golden-rain', point)).toBe(true)
  while (arena.worldEvents.state.phase === 'announced') arena.step(new Map())
  const drops = [...arena.entities.values()].filter(
    (e) => e.kind === 'food' && e.eventId !== undefined,
  )
  if (drops.length < 2 || drops.some((d) => d.kind !== 'food')) throw Error('Expected drops')
  const life = new ArenaLife('guest', credits)
  life.observe(arena, player, () => 'human')
  arena.worldEvents.collect(player.id, drops[0] as never)
  arena.worldEvents.collect(player.id, drops[1] as never)
  life.observe(arena, player, () => 'human')
  expect(life.finish(player)).toMatchObject({ gold: 2, bossHits: 0, voidSeconds: 0 })
  // A respawn in the same event starts from the report it inherits.
  const next = new ArenaLife('guest', credits)
  next.observe(arena, player, () => 'human')
  expect(next.finish(player)?.gold).toBe(0)

  const hole = new MassArena(1702, 0),
    seat = hole.addPlayer(point, 200),
    exposed = new ArenaLife('guest', new EventCredits())
  seat.protectedUntil = 0
  expect(hole.worldEvents.trigger(hole, 'black-hole', point)).toBe(true)
  while (hole.worldEvents.state.phase !== 'completed') {
    hole.step(new Map())
    if (!seat.cells.size) break
    exposed.observe(hole, seat, () => 'human')
  }
  const receipt = exposed.finish(seat)!
  expect(receipt.voidSeconds).toBeGreaterThan(0)
  expect(receipt.voidSeconds).toBeLessThanOrEqual(receipt.seconds)
})
