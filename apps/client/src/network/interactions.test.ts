import { describe, expect, it } from 'vitest'
import { InteractionRegistry } from './interactions'

const feed = (target: number, seq = 1) => ({
  kind: 'feed' as const,
  seq,
  tick: seq,
  cellId: 7,
  target,
  mass: 2,
  deadline: seq + 9,
})

describe('pending interaction registry', () => {
  it('claims a target once and settles an entry exactly once', () => {
    const registry = new InteractionRegistry(4)
    const first = registry.add(feed(100), 0)!.stored
    expect(registry.add(feed(100, 2), 1)).toBeUndefined()
    expect(registry.massFor(7)).toBe(2)
    expect(registry.settle(first, 'confirmed', 30)).toBe(true)
    expect(registry.settle(first, 'rejected', 40)).toBe(false)
    expect(registry.stats).toMatchObject({ predicted: 1, confirmed: 1, rejected: 0, confirmMs: 30 })
    expect(registry.claimed(100)).toBe(false)
    expect(registry.massFor(7)).toBe(0)
  })

  it('stays bounded by evicting the oldest entry for rollback', () => {
    const registry = new InteractionRegistry(2)
    const a = registry.add(feed(1), 0)!.stored
    registry.add(feed(2), 0)
    const third = registry.add(feed(3), 0)!
    expect(third.evicted).toBe(a)
    expect(registry.size).toBe(2)
    expect(registry.claimed(1)).toBe(false)
    expect(new Set([...registry.values()].map((p) => p.id)).size).toBe(2)
  })

  it('counts only spending toward eligibility', () => {
    const registry = new InteractionRegistry()
    registry.add(feed(5), 0)
    registry.add({ kind: 'eject', seq: 1, tick: 1, cellId: 7, mass: -4, deadline: 1 }, 0)
    expect(registry.massFor(7)).toBe(-2)
    expect(registry.spentBy(7)).toBe(4)
  })
})
