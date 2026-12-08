import { describe, expect, it } from 'vitest'
import { InteractionPredictionManager } from './interactions'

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
    const registry = new InteractionPredictionManager(4)
    const first = registry.add(feed(100), 0)!
    expect(registry.add(feed(100, 2), 1)).toBeUndefined()
    expect(registry.settle(first, 'confirmed', 30)).toBe(true)
    expect(registry.settle(first, 'rejected', 40)).toBe(false)
    expect(registry.stats).toMatchObject({ predicted: 1, confirmed: 1, rejected: 0, confirmMs: 30 })
    expect(registry.claimed(100)).toBe(false)
  })

  it('counts shown rival eats, their undo reasons and later re-catches', () => {
    const registry = new InteractionPredictionManager(4)
    const eat = (target: number) => registry.add({ ...feed(target), kind: 'consume', mass: 40 }, 0)!
    registry.settle(eat(5), 'confirmed', 10)
    registry.settle(eat(6), 'rejected', 10, 'guarded')
    registry.settle(eat(7), 'rejected', 10)
    expect(registry.stats.eats).toMatchObject({
      predicted: 3,
      confirmed: 1,
      undone: 2,
      reasons: { guarded: 1, reach: 1 },
    })
  })

  it('holds existing claims at capacity and resumes after settlement', () => {
    const registry = new InteractionPredictionManager(2)
    const a = registry.add(feed(1), 0)!
    registry.add(feed(2), 0)
    expect(registry.add(feed(3), 0)).toBeUndefined()
    expect(registry.size).toBe(2)
    expect(registry.claimed(1)).toBe(true)
    registry.settle(a, 'confirmed', 1)
    expect(registry.add(feed(3), 2)?.target).toBe(3)
    expect(new Set([...registry.values()].map((p) => p.id)).size).toBe(2)
  })
})
