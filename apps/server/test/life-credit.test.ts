import { expect, it } from 'vitest'
import { Arena, idleInput, ticksFor } from '@mutant-io/simulation'
import { ArenaLife, EventCredits } from '../src/progression/arena-life.js'

it('credits an active event once per guest even if a new life inherits its arena participation report', () => {
  const arena = new Arena(1701, 0),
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
  const a = new Arena(51, 0, 'off'),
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
