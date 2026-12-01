import { expect, it } from 'vitest'
import { arenaConfig } from '@mutant-io/game-config'
import type { Point } from '../src/entities.js'
import { moveWithinWalls } from '../src/walls.js'

it.each([
  [12, 100, -10, 4, 18, 104, -1, 1],
  [100, 12, 4, -10, 104, 18, 1, -1],
  [11988, 100, 10, 4, 11982, 104, -1, 1],
  [100, 11988, 4, 10, 104, 11982, 1, -1],
  [12, 12, -10, -10, 18, 18, -1, -1],
  [12, 12, -2, -2, 10, 10, -1, -1],
  [10, 10, 5, 0, 15, 10, 1, 1],
])(
  'reflects a disc at (%d, %d) through the remainder of its step',
  (x, y, dx, dy, endX, endY, sx, sy) => {
    const disc = { x, y, radius: 10 }
    const bounce = moveWithinWalls(disc, dx, dy)
    expect([disc.x, disc.y, bounce.x, bounce.y]).toEqual([endX, endY, sx, sy])
  },
)

it('reports each turn once, skips empty legs and handles discs as large as the arena', () => {
  const turns: Point[] = []
  const point = { x: 0, y: 0, radius: 0 },
    size = arenaConfig.size
  const bounce = moveWithinWalls(point, -2.5 * size, -2.5 * size, turns)
  expect(turns).toEqual([
    { x: size, y: size },
    { x: 0, y: 0 },
  ])
  expect(point).toMatchObject({ x: size / 2, y: size / 2 })
  expect(bounce).toEqual({ x: -1, y: -1 })
  const giant = { x: size / 2, y: size / 2, radius: size / 2 - 0.00001 }
  moveWithinWalls(giant, 32, -127)
  expect(Math.abs(giant.x - size / 2)).toBeLessThanOrEqual(0.00001)
  expect(Math.abs(giant.y - size / 2)).toBeLessThanOrEqual(0.00001)
  giant.radius = size / 2
  expect(moveWithinWalls(giant, 2, -3)).toEqual({ x: 0, y: 0 })
  expect(giant).toMatchObject({ x: size / 2, y: size / 2 })
})
