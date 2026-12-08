import { describe, expect, it } from 'vitest'
import { membershipDesigns, shopDesigns, type Cosmetic } from '@mutant-io/game-config'
import type { MarkBrush } from './cosmetic-marks'
import { paintItem } from './cosmetic-marks'
import { paintPattern } from './cosmetic-patterns'

/** Records every primitive so each design's cost and footprint can be checked without a GPU. */
function recorder() {
  const shapes: { kind: 'line' | 'dot'; extent: number; alpha: number; width: number }[] = []
  const brush: MarkBrush = {
    line(points, width, alpha) {
      let extent = 0
      for (let i = 0; i < points.length; i += 2)
        extent = Math.max(extent, Math.hypot(points[i]!, points[i + 1]!))
      shapes.push({ kind: 'line', extent: extent + width / 2, alpha, width })
    },
    dot(x, y, r, alpha) {
      shapes.push({ kind: 'dot', extent: Math.hypot(x, y) + r, alpha, width: r })
    },
  }
  return { brush, shapes }
}

// Slot footprints in specimen radii. Body-covering designs stay inside the cell so the outline,
// mass label and ability rings stay readable; effects outside the body stay near it.
const reach: Partial<Record<Cosmetic['slot'], number>> = {
  skin: 0.86,
  nucleus: 0.5,
  membrane: 1.3,
  trail: 3.2,
  spawn: 2.2,
  elimination: 2.6,
}
const drawn = shopDesigns.filter((d) => d.pattern && d.pattern !== 'glyph')
// VIP designs. Monthly rewards reuse shop patterns, so they are checked for bounds only.
const member = membershipDesigns.filter((d) => d.pattern)
const samples = Array.from({ length: 24 }, (_, i) => ({ time: i * 0.37, age: i / 23 }))

describe('procedural shop designs', () => {
  it.each([...drawn, ...member].map((d) => [d.id, d] as const))(
    '%s stays within budget and bounds',
    (_, d) => {
      for (const { time, age } of samples) {
        const { brush, shapes } = recorder()
        expect(paintPattern(brush, d.pattern!, time, age)).toBe(true)
        expect(shapes.length).toBeLessThanOrEqual(64)
        for (const s of shapes) {
          expect(Number.isFinite(s.extent)).toBe(true)
          expect(s.extent).toBeLessThanOrEqual(reach[d.slot] ?? 3)
          // Translucent so health, mass and threat outlines remain visible beneath.
          expect(s.alpha).toBeGreaterThanOrEqual(0)
          expect(s.alpha).toBeLessThanOrEqual(0.9)
        }
      }
    },
  )

  it('draws something visibly different for every design', () => {
    const signature = (d: Cosmetic) => {
      const { brush, shapes } = recorder()
      paintItem(brush, d, 1.25, 0.4)
      return shapes.map((s) => s.kind + s.extent.toFixed(2) + s.width.toFixed(2)).join('|')
    }
    const signatures = drawn.map(signature)
    expect(signatures.every((s) => s.length > 0)).toBe(true)
    expect(new Set(signatures).size).toBe(drawn.length)
  })

  it('paints all drawn designs for a crowded frame inside a small budget', () => {
    const brush: MarkBrush = { line() {}, dot() {} }
    // 60 organisms each wearing four drawn designs, repeated for 120 frames.
    // The best of five trials, so other test workers sharing the CPU do not decide the result.
    const loadout = drawn.slice(0, 4)
    let perFrame = Infinity
    for (let trial = 0; trial < 5; trial++) {
      const started = performance.now()
      for (let frame = 0; frame < 120; frame++)
        for (let organism = 0; organism < 60; organism++)
          for (const d of loadout) paintItem(brush, d, frame / 60 + organism, (frame % 60) / 60)
      perFrame = Math.min(perFrame, (performance.now() - started) / 120)
    }
    expect(perFrame).toBeLessThan(2)
  })
})
