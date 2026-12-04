import { arenaConfig } from '@mutant-io/game-config'
import type { Point } from './entities.js'

const forward = { x: 1, y: 1 }
const pinned = { x: 0, y: 0 }

function reflectAxis(start: number, delta: number, low: number, high: number) {
  const end = start + delta
  if (!delta || (end > low && end < high)) return { position: end, direction: 1 }
  const span = high - low
  const period = 2 * span
  const remainder = (end - low) % period
  const phase = remainder < 0 ? remainder + period : remainder
  if (phase === 0) return { position: low, direction: delta < 0 ? -1 : 1 }
  if (phase === span) return { position: high, direction: delta > 0 ? -1 : 1 }
  return phase < span
    ? { position: low + phase, direction: 1 }
    : { position: high - (phase - span), direction: -1 }
}

function firstWallTime(start: number, delta: number, low: number, high: number) {
  if (delta > 0) return (high - start) / delta
  if (delta < 0) return (low - start) / delta
  return Infinity
}

/** Advance the full displacement and return the signs to apply to velocity. Projectiles can
 * also collect intermediate wall contacts in travel order for swept hits and presentation. */
export function moveWithinWalls(
  body: Point & { radius: number },
  dx: number,
  dy: number,
  turns?: Point[],
  size: number = arenaConfig.size,
): Readonly<Point> {
  const low = Math.min(body.radius, size / 2)
  const high = size - low
  if (high === low) {
    body.x = body.y = low
    return pinned
  }
  const x = body.x + dx,
    y = body.y + dy
  if ((!dx || (x > low && x < high)) && (!dy || (y > low && y < high))) {
    body.x = x
    body.y = y
    return forward
  }
  if (turns) {
    let tx = firstWallTime(body.x, dx, low, high),
      ty = firstWallTime(body.y, dy, low, high)
    const stepX = (high - low) / Math.abs(dx),
      stepY = (high - low) / Math.abs(dy)
    for (let t = Math.min(tx, ty); t < 1; t = Math.min(tx, ty)) {
      if (t > 0)
        turns.push({
          x: reflectAxis(body.x, t * dx, low, high).position,
          y: reflectAxis(body.y, t * dy, low, high).position,
        })
      if (tx === t) tx += stepX
      if (ty === t) ty += stepY
    }
  }
  const horizontal = reflectAxis(body.x, dx, low, high)
  const vertical = reflectAxis(body.y, dy, low, high)
  body.x = horizontal.position
  body.y = vertical.position
  return { x: horizontal.direction, y: vertical.direction }
}
