import { arenaConfig } from '@mutant-io/game-config'
import type { Disc, Point } from './entities.js'

interface Bounds {
  left: number
  top: number
  right: number
  bottom: number
}

/** Index every bucket crossed by the disc's bounds, including oversized cells. */
export class SpatialHash<T extends Disc> {
  private buckets = new Map<number, Set<T>>()
  private membership = new Map<number, Bounds>()
  private readonly stride: number
  constructor(size: number = arenaConfig.size) {
    this.stride = Math.ceil(size / arenaConfig.bucketSize) + 1
  }

  private range(left: number, top: number, right: number, bottom: number): Bounds {
    const bucket = (position: number) =>
      Math.max(0, Math.min(this.stride - 1, Math.floor(position / arenaConfig.bucketSize)))
    return { left: bucket(left), top: bucket(top), right: bucket(right), bottom: bucket(bottom) }
  }
  private visit(range: Bounds, operation: (key: number) => void) {
    for (let y = range.top; y <= range.bottom; y++)
      for (let x = range.left; x <= range.right; x++) operation(y * this.stride + x)
  }
  update(body: T) {
    const r = body.radius
    const bounds = this.range(body.x - r, body.y - r, body.x + r, body.y + r)
    const old = this.membership.get(body.id)
    if (
      old &&
      old.left === bounds.left &&
      old.right === bounds.right &&
      old.top === bounds.top &&
      old.bottom === bounds.bottom
    )
      return
    this.remove(body)
    this.visit(bounds, (key) => {
      let bucket = this.buckets.get(key)
      if (!bucket) {
        bucket = new Set()
        this.buckets.set(key, bucket)
      }
      bucket.add(body)
    })
    this.membership.set(body.id, bounds)
  }
  clear() {
    this.buckets.clear()
    this.membership.clear()
  }
  remove(body: T) {
    const old = this.membership.get(body.id)
    if (!old) return
    this.visit(old, (key) => {
      const bucket = this.buckets.get(key)
      bucket?.delete(body)
      if (bucket?.size === 0) this.buckets.delete(key)
    })
    this.membership.delete(body.id)
  }
  private scan(left: number, top: number, right: number, bottom: number, add: (body: T) => void) {
    this.visit(this.range(left, top, right, bottom), (key) => {
      const bucket = this.buckets.get(key)
      if (!bucket) return
      for (const body of bucket) {
        const r = body.radius
        if (body.x + r >= left && body.x - r <= right && body.y + r >= top && body.y - r <= bottom)
          add(body)
      }
    })
  }
  /** Network subscribers deduplicate directly into their interest map. Physics still visits sorted IDs. */
  queryInto(found: Map<number, T>, left: number, top: number, right: number, bottom: number) {
    this.scan(left, top, right, bottom, (body) => found.set(body.id, body))
  }
  /** Earliest contact on one straight leg, with stable ID order breaking distance ties. */
  firstHit<U extends T>(from: Point, to: Point, radius: number, accepts: (body: T) => body is U) {
    const dx = to.x - from.x,
      dy = to.y - from.y
    const lengthSquared = dx * dx + dy * dy
    let hit: { body: U; x: number; y: number } | undefined
    let nearest = Infinity
    for (const body of this.query(
      Math.min(from.x, to.x) - radius,
      Math.min(from.y, to.y) - radius,
      Math.max(from.x, to.x) + radius,
      Math.max(from.y, to.y) + radius,
    )) {
      if (!accepts(body)) continue
      const x = from.x - body.x,
        y = from.y - body.y
      const outside = x * x + y * y - (radius + body.radius) ** 2
      let time = 0
      if (outside > 0) {
        const dot = x * dx + y * dy
        const discriminant = dot * dot - lengthSquared * outside
        if (!lengthSquared || dot >= 0 || discriminant < 0) continue
        time = (-dot - Math.sqrt(discriminant)) / lengthSquared
      }
      if (time > 1 || time >= nearest) continue
      nearest = time
      hit = { body, x: from.x + time * dx, y: from.y + time * dy }
    }
    return hit
  }
  query(left: number, top: number, right: number, bottom: number): T[] {
    const found = new Set<T>()
    this.scan(left, top, right, bottom, (body) => found.add(body))
    return [...found].sort((a, b) => a.id - b.id)
  }
}
