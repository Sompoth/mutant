import { arenaConfig } from '@mutant-io/game-config'
import type { Disc } from './entities.js'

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
  private readonly stride = Math.ceil(arenaConfig.size / arenaConfig.bucketSize) + 1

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
  query(left: number, top: number, right: number, bottom: number): T[] {
    const found = new Set<T>()
    this.scan(left, top, right, bottom, (body) => found.add(body))
    return [...found].sort((a, b) => a.id - b.id)
  }
}
