import { describe, expect, it } from 'vitest'
import type { Cell } from '@mutant-io/simulation'
import { CaptureSet, catchTiming } from './capture'

const rival = { id: 9, kind: 'cell', owner: 2, x: 100, y: 0, radius: 20, mass: 40 } as Cell
const hunter = { id: 4, x: 0, y: 0, radius: 60 }
const still = (set: CaptureSet, now: number) =>
  set.step(
    now,
    () => undefined,
    () => undefined,
  )
const progress = (set: CaptureSet, now: number) => {
  const pose = set.pose(rival.id, now)!
  return (rival.x - pose.x) / (rival.x - hunter.x)
}

describe('absorption presentation', () => {
  it('holds a predicted catch short of complete until the host decides', () => {
    const set = new CaptureSet()
    set.begin(rival, hunter, rival.mass, 0)
    expect(progress(set, 0)).toBe(0)
    expect(progress(set, catchTiming.catchMs)).toBeCloseTo(catchTiming.hold)
    expect(progress(set, 2000)).toBeCloseTo(catchTiming.hold)
    still(set, 2000)
    expect(set.has(rival.id)).toBe(true)
    // The attacker grows with the pull rather than at contact.
    expect(set.growth(hunter.id, catchTiming.catchMs)).toBeCloseTo(
      -rival.mass * (1 - catchTiming.hold),
    )
  })

  it('looks the same on a fast and a 300 ms link up to the held pose', () => {
    const fast = new CaptureSet(),
      slow = new CaptureSet()
    fast.begin(rival, hunter, 0, 0)
    slow.begin(rival, hunter, 0, 0)
    fast.confirm(rival.id, 80)
    slow.confirm(rival.id, 430)
    for (let t = 0; t <= 600; t += 10) {
      still(fast, t)
      still(slow, t)
    }
    expect(fast.visibleDurations).toEqual([catchTiming.catchMs])
    expect(slow.visibleDurations).toEqual([catchTiming.catchMs])
    expect(fast.durations[0]).toBeLessThanOrEqual(catchTiming.catchMs)
    expect(slow.durations[0]).toBeLessThanOrEqual(430 + catchTiming.finishMs + 10)
    expect(fast.size + slow.size).toBe(0)
  })

  it('lets a refused catch slip back out without a jump', () => {
    const set = new CaptureSet()
    set.begin(rival, hunter, rival.mass, 0)
    const before = progress(set, 300)
    set.release(rival.id, 300)
    expect(progress(set, 300)).toBeCloseTo(before)
    // Mass handed back gradually: predicted growth is gone, the remaining pull is shown instead.
    expect(set.growth(hunter.id, 300)).toBeCloseTo(rival.mass * before)
    expect(progress(set, 300 + catchTiming.releaseMs)).toBeCloseTo(0)
    still(set, 300 + catchTiming.releaseMs)
    expect(set.has(rival.id)).toBe(false)
  })

  it('continues a slipped catch the host confirms later from the current pose', () => {
    const set = new CaptureSet()
    set.begin(rival, hunter, 0, 0)
    set.release(rival.id, 400)
    const at = progress(set, 450)
    set.confirm(rival.id, 450)
    expect(progress(set, 450)).toBeCloseTo(at)
    expect(progress(set, 450 + catchTiming.lateMs)).toBeCloseTo(1)
  })

  it('finishes an unpredicted host absorption as a short pull and keeps the ghost until then', () => {
    const set = new CaptureSet()
    set.begin(rival, hunter, 0, 0, true)
    expect(set.ghosts(() => false).map((c) => c.id)).toEqual([rival.id])
    expect(progress(set, catchTiming.lateMs / 2)).toBeGreaterThan(0.3)
    still(set, catchTiming.lateMs)
    expect(set.has(rival.id)).toBe(false)
  })
})
