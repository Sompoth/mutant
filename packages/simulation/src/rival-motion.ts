import { arenaConfig } from '@mutant-io/game-config'
import { largestFittingMass, radiusForMass, type Cell, type Point } from './entities.js'
import { SpatialHash } from './spatial-hash.js'

export interface SweptContact {
  reason?:
    | 'attacker-path-unavailable'
    | 'target-path-unavailable'
    | 'mass-ratio'
    | 'world-fit'
    | 'distance'
  distance?: number
  reach?: number
  ratio?: number
}
interface TimedPoint extends Point {
  time: number
}
interface CellPath {
  id: number
  cell: Cell
  x: number
  y: number
  radius: number
  points: TimedPoint[]
  pullEnd: TimedPoint
  startMass: number
  endMass: number
}

function along(from: TimedPoint, to: TimedPoint, time: number, axis: 'x' | 'y') {
  const t = (time - from.time) / (to.time - from.time)
  return from[axis] + (to[axis] - from[axis]) * t
}

/** Shortest separation at a common instant, splitting at either disc's wall reflections. */
function closestDistance(a: TimedPoint[], b: TimedPoint[]) {
  let i = 1,
    j = 1,
    start = 0,
    closestSquared = Infinity
  while (i < a.length && j < b.length) {
    const a0 = a[i - 1]!,
      a1 = a[i]!,
      b0 = b[j - 1]!,
      b1 = b[j]!
    const end = Math.min(a1.time, b1.time)
    const x = along(b0, b1, start, 'x') - along(a0, a1, start, 'x')
    const y = along(b0, b1, start, 'y') - along(a0, a1, start, 'y')
    const dx = along(b0, b1, end, 'x') - along(a0, a1, end, 'x') - x
    const dy = along(b0, b1, end, 'y') - along(a0, a1, end, 'y') - y
    const travel = dx * dx + dy * dy
    const t = travel ? Math.max(0, Math.min(1, -(x * dx + y * dy) / travel)) : 0
    closestSquared = Math.min(closestSquared, (x + t * dx) ** 2 + (y + t * dy) ** 2)
    if (end === a1.time) i++
    if (end === b1.time) j++
    start = end
  }
  return Math.sqrt(closestSquared)
}

/** One fixed step of actual cell travel. Split spawns, merge snaps and separation are discrete. */
export class RivalMotion {
  private readonly byId = new Map<number, CellPath>()
  private readonly index: SpatialHash<CellPath>
  constructor(size: number = arenaConfig.size) {
    this.index = new SpatialHash<CellPath>(size)
  }
  clear() {
    this.byId.clear()
    this.index.clear()
  }
  record(cell: Cell, startMass: number, endX: number, endY: number, turns: Point[]) {
    const points = [{ x: cell.previousX, y: cell.previousY, time: 0 }]
    let left = cell.previousX,
      right = left,
      top = cell.previousY,
      bottom = top
    let distance = 0
    for (const p of [...turns, { x: endX, y: endY }]) {
      const previous = points[points.length - 1]!
      const leg = Math.hypot(p.x - previous.x, p.y - previous.y)
      if (!leg) continue
      distance += leg
      points.push({ x: p.x, y: p.y, time: distance })
      left = Math.min(left, p.x)
      right = Math.max(right, p.x)
      top = Math.min(top, p.y)
      bottom = Math.max(bottom, p.y)
    }
    if (distance) for (const p of points) p.time /= distance
    else points.push({ x: endX, y: endY, time: 1 })
    left = Math.min(left, cell.x)
    top = Math.min(top, cell.y)
    right = Math.max(right, cell.x)
    bottom = Math.max(bottom, cell.y)
    const path: CellPath = {
      id: cell.id,
      cell,
      startMass,
      endMass: cell.mass,
      points,
      pullEnd: { x: cell.x, y: cell.y, time: 1 },
      x: (left + right) / 2,
      y: (top + bottom) / 2,
      radius: cell.radius + Math.max(right - left, bottom - top) / 2,
    }
    this.byId.set(cell.id, path)
    this.index.update(path)
  }
  /** Endpoint queries alone can miss both moving discs, including across a bucket boundary. */
  candidates(cell: Cell) {
    const path = this.byId.get(cell.id)
    if (!path) return []
    const { x, y, radius: r } = path
    return this.index.query(x - r, y - r, x + r, y + r).map((p) => p.cell)
  }
  forget(id: number) {
    const path = this.byId.get(id)
    if (path) this.index.remove(path)
    this.byId.delete(id)
  }
  contact(
    cell: Cell,
    target: Cell,
    requiredRatio: number,
    maxCellMass = largestFittingMass,
  ): SweptContact {
    const a = this.byId.get(cell.id),
      b = this.byId.get(target.id)
    // Splits, merges and defenses invalidate the path. A nutrient pickup can neither erase
    // an already valid crossing nor retroactively make an earlier contact eligible.
    if (!a) return { reason: 'attacker-path-unavailable' }
    if (!b) return { reason: 'target-path-unavailable' }
    const hunterMass = Math.min(a.startMass, a.endMass, cell.mass)
    const rivalMass = Math.max(b.startMass, b.endMass, target.mass)
    if (hunterMass < rivalMass * requiredRatio)
      return { reason: 'mass-ratio', ratio: hunterMass / rivalMass }
    if (Math.max(a.startMass, a.endMass, cell.mass) + rivalMass > maxCellMass)
      return { reason: 'world-fit' }
    const reach = radiusForMass(hunterMass) - radiusForMass(rivalMass) * arenaConfig.consumeDepth
    let distance = closestDistance(a.points, b.points)
    const p = a.points[a.points.length - 1]!,
      q = b.points[b.points.length - 1]!
    if (p.x !== a.pullEnd.x || p.y !== a.pullEnd.y || q.x !== b.pullEnd.x || q.y !== b.pullEnd.y) {
      // Black Hole pull is a separate displacement after ordinary travel. Never join the two by a chord.
      distance = Math.min(
        distance,
        closestDistance([{ ...p, time: 0 }, a.pullEnd], [{ ...q, time: 0 }, b.pullEnd]),
      )
    }
    return { distance, reach, ...(distance > reach ? { reason: 'distance' as const } : {}) }
  }
}
