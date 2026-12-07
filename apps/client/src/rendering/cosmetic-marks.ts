import { cosmeticsById, type Cosmetic } from '@mutant-io/game-config'
import { paintPattern } from './cosmetic-patterns'

/** Coordinates use the specimen radius as one unit, for both the shop preview and arena renderer. */
export interface MarkBrush {
  line(points: number[], width: number, alpha: number): void
  dot(x: number, y: number, r: number, alpha: number): void
}
export function paintItem(brush: MarkBrush, item: Cosmetic, time: number, spawnAge = 0.5) {
  const v = item.variant
  if (item.pattern && item.pattern !== 'glyph') {
    // One-shot effects draw only during their 0 to 1 lifetime.
    const timed = item.slot === 'spawn' || item.slot === 'elimination'
    if (timed && (spawnAge < 0 || spawnAge >= 1)) return
    if (paintPattern(brush, item.pattern, time, spawnAge)) return
  }
  if (item.slot === 'skin') {
    for (let i = -1; i <= 1; i++) {
      if (v === 1)
        brush.line(
          [-0.57, i * 0.23, -0.27, i * 0.23 - 0.12, 0.04, i * 0.23 + 0.04, 0.38, i * 0.23 - 0.07],
          0.052,
          0.7,
        )
      else {
        const x = i * 0.25
        brush.line([x - 0.15, 0.45, x + 0.07, 0.03, x - 0.08, -0.35], 0.043, 0.78)
        brush.line([x + 0.07, 0.03, x + 0.24, -0.14], 0.035, 0.66)
      }
    }
  } else if (item.slot === 'membrane') {
    const count = v === 1 ? 12 : 8
    for (let i = 0; i < count; i++) {
      const a = time * 0.42 + (i / count) * Math.PI * 2
      if (v === 1) brush.dot(Math.cos(a) * 0.83, Math.sin(a) * 0.83, 0.046, 0.8)
      else
        brush.line(
          [
            0.7 * Math.cos(a),
            0.7 * Math.sin(a),
            0.85 * Math.cos(a + 0.12),
            0.85 * Math.sin(a + 0.12),
            0.71 * Math.cos(a + 0.24),
            0.71 * Math.sin(a + 0.24),
          ],
          0.048,
          0.83,
        )
    }
  } else if (item.slot === 'trail') {
    for (let i = 0; i < 4; i++) {
      const x = -0.97 - i * 0.25,
        y = Math.sin(time * 3 + i) * 0.14
      if (v === 1) brush.dot(x, y, 0.085 - i * 0.012, 0.74 - i * 0.13)
      else brush.line([x, y, x - 0.19, y + 0.06], 0.065, 0.76 - i * 0.12)
    }
  } else if (item.slot === 'spawn' && spawnAge >= 0 && spawnAge < 1) {
    const r = 0.94 + spawnAge * 0.82,
      count = v === 1 ? 28 : 8,
      pts: number[] = []
    for (let i = 0; i <= count; i++) {
      const a = (i * Math.PI * 2) / count,
        d = v === 2 && i % 2 ? r * 0.74 : r
      pts.push(Math.cos(a) * d, Math.sin(a) * d)
    }
    brush.line(pts, 0.05, 0.92 - spawnAge * 0.72)
  } else if (item.slot === 'elimination' && spawnAge >= 0 && spawnAge < 1) {
    // A burst that expands from the absorbed rival and fades within one second.
    const count = v === 1 ? 12 : 7,
      fade = 0.92 - spawnAge * 0.82
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + (v === 2 ? 0.3 + spawnAge : 0),
        inner = 0.35 + spawnAge * 0.95,
        outer = inner + (v === 1 ? 0.2 : 0.5)
      if (v === 1)
        brush.dot(Math.cos(a) * outer, Math.sin(a) * outer, 0.03 + 0.07 * (1 - spawnAge), fade)
      else
        brush.line(
          [Math.cos(a) * inner, Math.sin(a) * inner, Math.cos(a) * outer, Math.sin(a) * outer],
          0.07,
          fade,
        )
    }
  }
}
export function glyphFor(id?: string) {
  return id ? (cosmeticsById.get(id)?.glyph ?? '') : ''
}
