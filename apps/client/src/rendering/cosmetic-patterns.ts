import type { MarkBrush } from './cosmetic-marks'

/**
 * Stage 10.5 procedural designs. Coordinates use the specimen radius as one unit. Skins stay
 * inside 0.8 and nuclei inside 0.45 so the body outline, mass label and ability rings stay
 * readable. Every design draws at most 64 primitives per frame.
 */
const TAU = Math.PI * 2
function ring(brush: MarkBrush, x: number, y: number, r: number, width: number, alpha: number) {
  const pts: number[] = []
  for (let i = 0; i <= 10; i++)
    pts.push(x + Math.cos((i / 10) * TAU) * r, y + Math.sin((i / 10) * TAU) * r)
  brush.line(pts, width, alpha)
}

/** Returns false when the pattern is unknown, so the caller can fall back to its slot default. */
export function paintPattern(
  brush: MarkBrush,
  pattern: string,
  time: number,
  age: number,
): boolean {
  switch (pattern) {
    case 'lattice': {
      // Seven calcified chambers on a hexagonal grid.
      const centres = [[0, 0]]
      for (let i = 0; i < 6; i++)
        centres.push([Math.cos((i / 6) * TAU) * 0.4, Math.sin((i / 6) * TAU) * 0.4])
      for (const [cx, cy] of centres) {
        const pts: number[] = []
        for (let k = 0; k <= 6; k++)
          pts.push(
            cx! + Math.cos((k / 6) * TAU + Math.PI / 6) * 0.19,
            cy! + Math.sin((k / 6) * TAU + Math.PI / 6) * 0.19,
          )
        brush.line(pts, 0.032, 0.6)
      }
      return true
    }
    case 'filament': {
      for (let s = -2; s <= 2; s++) {
        const y0 = s * 0.22,
          span = Math.sqrt(Math.max(0, 0.72 * 0.72 - y0 * y0)),
          pts: number[] = []
        for (let i = 0; i <= 6; i++) {
          const x = -span + (i / 6) * span * 2
          pts.push(x, y0 + 0.07 * Math.sin(x * 4 + time * 1.3 + s))
        }
        brush.line(pts, 0.05 - Math.abs(s) * 0.008, 0.72)
      }
      return true
    }
    case 'bloom': {
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * TAU + time * 0.15,
          length = 0.44 + 0.06 * Math.sin(time * 1.1 + i),
          pts: number[] = []
        for (let k = 0; k <= 6; k++) {
          const t = k / 6,
            side = Math.sin(t * Math.PI) * 0.11
          const along = t * length
          pts.push(
            Math.cos(a) * along - Math.sin(a) * side,
            Math.sin(a) * along + Math.cos(a) * side,
          )
        }
        brush.line(pts, 0.035, 0.7)
      }
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * TAU - time * 0.2
        brush.dot(
          Math.cos(a) * 0.64,
          Math.sin(a) * 0.64,
          0.028,
          0.45 + 0.35 * Math.sin(time * 2 + i),
        )
      }
      return true
    }
    case 'cilia': {
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * TAU,
          bend = Math.sin(time * 4 + i * 0.8) * 0.16
        brush.line(
          [
            Math.cos(a) * 0.9,
            Math.sin(a) * 0.9,
            Math.cos(a + bend) * 1.04,
            Math.sin(a + bend) * 1.04,
          ],
          0.03,
          0.8,
        )
      }
      return true
    }
    case 'aurora': {
      for (const [base, lobes, speed, alpha] of [
        [0.8, 6, 2, 0.8],
        [0.92, 5, -1.6, 0.55],
      ] as const) {
        const pts: number[] = []
        for (let i = 0; i <= 36; i++) {
          const a = (i / 36) * TAU,
            r = base + 0.045 * Math.sin(lobes * a + time * speed)
          pts.push(Math.cos(a) * r, Math.sin(a) * r)
        }
        brush.line(pts, 0.045, alpha)
      }
      return true
    }
    case 'ember': {
      brush.dot(0, 0, 0.12 + 0.02 * Math.sin(time * 3), 0.62)
      for (let i = 0; i < 3; i++) {
        const a = time * 0.9 + (i / 3) * TAU
        brush.dot(Math.cos(a) * 0.26, Math.sin(a) * 0.26, 0.045, 0.7)
      }
      return true
    }
    case 'helix': {
      const strands: number[][] = [[], []]
      for (let i = 0; i <= 10; i++) {
        const x = -0.32 + i * 0.064,
          y = 0.1 * Math.sin(x * 9 + time * 2)
        strands[0]!.push(x, y)
        strands[1]!.push(x, -y)
        if (i % 2 === 0) brush.line([x, y, x, -y], 0.02, 0.45)
      }
      for (const s of strands) brush.line(s, 0.035, 0.78)
      return true
    }
    case 'binary': {
      const path: number[] = []
      for (let i = 0; i <= 24; i++) {
        const t = (i / 24) * TAU
        path.push(0.28 * Math.cos(t), 0.14 * Math.sin(2 * t))
      }
      brush.line(path, 0.018, 0.28)
      for (const offset of [0, Math.PI])
        brush.dot(0.28 * Math.cos(time + offset), 0.14 * Math.sin(2 * (time + offset)), 0.075, 0.78)
      return true
    }
    case 'quasar': {
      const spin = time * 0.7,
        star: number[] = []
      for (let i = 0; i <= 10; i++) {
        const a = spin + (i / 10) * TAU,
          r = i % 2 ? 0.09 : 0.21
        star.push(Math.cos(a) * r, Math.sin(a) * r)
      }
      brush.line(star, 0.03, 0.85)
      for (let i = 0; i < 6; i++) {
        const a = -spin * 0.6 + (i / 6) * TAU
        brush.line(
          [Math.cos(a) * 0.26, Math.sin(a) * 0.26, Math.cos(a) * 0.4, Math.sin(a) * 0.4],
          0.022,
          0.35 + 0.35 * Math.abs(Math.sin(time * 3 + i)),
        )
      }
      return true
    }
    case 'bubbles': {
      for (let i = 0; i < 5; i++)
        ring(
          brush,
          -1.02 - i * 0.24,
          Math.sin(time * 2 + i * 1.7) * 0.13 - i * 0.04,
          0.085 - i * 0.012,
          0.022,
          0.75 - i * 0.12,
        )
      return true
    }
    case 'ribbon': {
      const pts: number[] = []
      for (let i = 0; i <= 10; i++)
        pts.push(-0.92 - i * 0.12, 0.2 * Math.sin(time * 4 - i * 0.7) * (i / 10))
      brush.line(pts, 0.07, 0.72)
      return true
    }
    case 'mitosis': {
      if (age < 0 || age >= 1) return true
      const gap = (1 - age) * 0.55,
        fade = 0.88 - age * 0.68
      for (const side of [-1, 1]) {
        const pts: number[] = []
        for (let i = 0; i <= 12; i++) {
          const a = -Math.PI / 2 + (i / 12) * Math.PI
          pts.push(side * (gap + Math.cos(a) * 1.05), Math.sin(a) * 1.05)
        }
        brush.line(pts, 0.05, fade)
      }
      return true
    }
    case 'spores': {
      if (age < 0 || age >= 1) return true
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * TAU + age * 0.9,
          r = 0.3 + age * 1.25
        brush.dot(Math.cos(a) * r, Math.sin(a) * r, 0.055 * (1 - age) + 0.015, 0.9 - age * 0.8)
      }
      return true
    }
    case 'spiral': {
      if (age < 0 || age >= 1) return true
      const pts: number[] = []
      for (let k = 0; k <= 30; k++) {
        const r = (k / 30) * 1.5 * (1 - age * 0.8),
          a = k * 0.42 + age * 4
        pts.push(Math.cos(a) * r, Math.sin(a) * r)
      }
      brush.line(pts, 0.05, 0.9 - age * 0.8)
      return true
    }
    case 'crown': {
      // VIP: five slow points of light circling the nucleus, with a faint halo between them.
      const spin = time * 0.35
      ring(brush, 0, 0, 0.3, 0.018, 0.35)
      for (let i = 0; i < 5; i++) {
        const a = spin + (i / 5) * TAU
        brush.line(
          [Math.cos(a) * 0.3, Math.sin(a) * 0.3, Math.cos(a) * 0.42, Math.sin(a) * 0.42],
          0.03,
          0.55 + 0.3 * Math.sin(time * 2.2 + i),
        )
      }
      return true
    }
    case 'stardust': {
      // VIP: motes that drift behind the cell and twinkle as they fade.
      for (let i = 0; i < 9; i++) {
        const back = 1.0 + i * 0.22,
          fade = 1 - i / 9
        brush.dot(
          -back,
          Math.sin(time * 1.7 + i * 2.3) * 0.22 * (i / 9),
          0.05 * fade + 0.012,
          Math.max(0, 0.85 * fade * (0.6 + 0.4 * Math.sin(time * 5 + i * 1.9))),
        )
      }
      return true
    }
    default:
      return false
  }
}
