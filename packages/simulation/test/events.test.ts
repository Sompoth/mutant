import { expect, it } from 'vitest'
import { Arena, idleInput, ticksFor } from '../src/index.js'

it('reports completed actions, suppresses rejected requests and clears old receipts each tick', () => {
  const arena = new Arena(1, 0),
    player = arena.addPlayer({ x: 900, y: 900 }, 40)
  const act = (split: boolean, eject: boolean) =>
    arena.step(new Map([[player.id, { ...idleInput, split, eject }]]))
  act(true, true)
  expect(arena.events.map((e) => e.kind)).toEqual(['split', 'eject', 'eject'])
  expect(arena.events.every((e) => e.owner === player.id && Number.isFinite(e.radius))).toBe(true)
  act(true, true)
  expect(arena.events).toEqual([])
  const merged = []
  for (let i = 0; i < Math.max(...[...player.cells].map((c) => c.mergeAt)) + ticksFor(2); i++) {
    arena.step()
    merged.push(...arena.events.filter((e) => e.kind === 'merge'))
  }
  expect(merged).toHaveLength(1)
  expect(player.cells.size).toBe(1)
})

it('captures the consumed position and a single death after the last owned cell disappears', () => {
  const arena = new Arena(4, 0),
    origin = { x: 800, y: 800 },
    hunter = arena.addPlayer(origin, 100),
    victim = arena.addPlayer(origin, 25)
  const food = arena.addFood({ x: 803, y: 807 })
  arena.step()
  expect(arena.events.map((e) => e.kind)).toEqual(['consume', 'death', 'feed'])
  expect(arena.events[1]).toMatchObject({ owner: victim.id, x: 800, y: 800 })
  expect(arena.events[2]).toMatchObject({ owner: hunter.id, fromX: food.x, fromY: food.y })
  expect(arena.entities.has(food.id)).toBe(false)
  arena.step()
  expect(arena.events).toHaveLength(0)
})

it('reports a hazard fracture independently of a requested split', () => {
  const arena = new Arena(2, 0),
    origin = { x: 1200, y: 1000 },
    player = arena.addPlayer(origin, 96)
  arena.addHazard(origin)
  arena.step()
  expect(arena.events.map((e) => e.kind)).toEqual(['fracture'])
  expect(player.cells.size).toBe(4)
})
