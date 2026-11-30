import { expect, it } from 'vitest'
import { arenaConfig as rules, simulationConfig } from '@mutant-io/game-config'
import { Arena, createSandbox, FixedStepClock, stepSeconds } from '../src/index.js'
import { SpatialHash } from '../src/spatial-hash.js'

it('updates spatial queries for oversized, moved, grown and removed discs in stable ID order', () => {
  const index = new SpatialHash()
  const bucket = rules.bucketSize
  const large = { id: 9, x: 2 * bucket, y: 2 * bucket, radius: 1.5 * bucket }
  const small = { id: 3, x: bucket, y: bucket, radius: 4 }
  index.update(large)
  index.update(small)
  expect(index.query(0, 0, 4 * bucket, 4 * bucket)).toEqual([small, large])
  expect(index.query(bucket, bucket, bucket, bucket)).toEqual([small, large])
  large.x += 8 * bucket
  index.update(large)
  expect(index.query(0, 0, 4 * bucket, 4 * bucket)).toEqual([small])
  small.radius = 3 * bucket
  index.update(small)
  expect(index.query(3 * bucket, 3 * bucket, 3 * bucket, 3 * bucket)).toEqual([small])
  index.remove(small)
  expect(index.query(0, 0, 4 * bucket, 4 * bucket)).toEqual([])
})

it('produces the same movement and outcomes at 30, 60 and 144 render frames per second', () => {
  function replay(fps: number) {
    const arena = new Arena(15, 0)
    const player = arena.addPlayer({ x: 1200, y: 1700 }, 160)
    arena.addFood({ x: 1250, y: 1700 })
    const clock = new FixedStepClock()
    for (let frame = 0; frame < fps * 6; frame++)
      clock.advance(1000 / fps, () => {
        arena.step(
          new Map([
            [
              player.id,
              {
                steering: arena.tick < 40 ? { mode: 'direction', x: 1, y: 0 } : { mode: 'idle' },
                split: arena.tick === 12,
                eject: arena.tick === 20,
              },
            ],
          ]),
        )
      })
    expect(arena.tick).toBe(6 * simulationConfig.ticksPerSecond)
    expect(clock.droppedMs).toBe(0)
    return [...arena.entities.values()]
  }
  expect(replay(30)).toEqual(replay(60))
  expect(replay(144)).toEqual(replay(60))
})

it('drops excess whole ticks on a stall and preserves the fractional remainder', () => {
  const clock = new FixedStepClock()
  const tickMs = stepSeconds * 1000
  let ticks = 0
  const advance = (ms: number) => clock.advance(ms, () => ticks++)
  advance(tickMs * 100.5)
  expect(ticks).toBe(rules.maxCatchUpTicks)
  expect(clock.droppedMs).toBe((100 - rules.maxCatchUpTicks) * tickMs)
  expect(clock.alpha).toBeCloseTo(0.5)
  advance(NaN)
  advance(-100)
  advance(tickMs * 0.5)
  expect(ticks).toBe(rules.maxCatchUpTicks + 1)
  expect(clock.alpha).toBe(0)
})

it('reproduces the seeded practice layout, inputs, outcomes and replacement food', () => {
  function replay(seed: number) {
    const { arena, player } = createSandbox(seed)
    expect(arena.foodCount).toBe(rules.foodTarget)
    for (let tick = 0; tick < 80; tick++)
      arena.step(
        new Map([
          [
            player.id,
            {
              steering: { mode: 'direction', x: 1, y: 0 },
              split: tick === 44,
              eject: tick === 60,
            },
          ],
        ]),
      )
    return { entities: [...arena.entities.values()], player, flow: arena.massFlow }
  }
  const first = replay(1234)
  expect(first.player.foodEaten).toBeGreaterThan(0)
  expect(replay(1234)).toEqual(first)
  expect(replay(1235).entities).not.toEqual(first.entities)
})
