import { expect, it } from 'vitest'
import { arenaConfig as rules } from '@mutant-io/game-config'
import { groupCenter } from '@mutant-io/simulation'
import { LocalSession } from './local-session'

it('follows the mass-weighted group with a smooth zoom across growth and resize', () => {
  const session = new LocalSession()
  session.frame(50, 1440, 900)
  const initial = { ...session.camera }
  session.setMass(200)
  session.frame(16, 1440, 900)
  const growing = session.camera.zoom
  expect(growing).toBeLessThan(initial.zoom)
  session.action('split')
  for (let i = 0; i < 30; i++) session.frame(50, 1440, 900)
  const center = groupCenter(session.world.player)
  expect(session.camera.x).toBeCloseTo(center.x, -1)
  const beforeResize = { ...session.camera }
  session.frame(16, 390, 844)
  expect(session.camera.zoom).toBeLessThan(beforeResize.zoom)
  expect(Math.abs(session.camera.x - beforeResize.x)).toBeLessThan(3)
  expect(Math.abs(session.camera.y - beforeResize.y)).toBeLessThan(3)
  expect(session.camera.zoom).toBeLessThan(growing)
})

it('uses actions once across catch-up ticks and starts a fresh reproducible world on explicit reset', () => {
  const session = new LocalSession()
  session.action('split')
  session.action('eject')
  session.frame(10_000, 800, 600)
  expect(session.world.arena.tick).toBe(rules.maxCatchUpTicks)
  expect(session.world.player.cells.size).toBe(2)
  expect(session.world.arena.pellets.size).toBe(2)
  expect(session.getSnapshot().dropped).toBeGreaterThan(0)
  session.reset(77)
  const first = [...session.world.arena.entities.values()]
  expect(session.world.arena.tick).toBe(0)
  expect(session.getSnapshot().dropped).toBe(0)
  session.spawn('threat')
  session.reset(77)
  expect([...session.world.arena.entities.values()]).toEqual(first)
})
