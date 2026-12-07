import type { Graphics } from 'pixi.js'
import { cosmeticsById, type Appearance } from '@mutant-io/game-config'
import { paintItem, type MarkBrush } from './cosmetic-marks'

function brushAt(g: Graphics, color: string, x: number, y: number, r: number): MarkBrush {
  return {
    line(pts, width, alpha) {
      g.moveTo(x + pts[0]! * r, y + pts[1]! * r)
      for (let i = 2; i < pts.length; i += 2) g.lineTo(x + pts[i]! * r, y + pts[i + 1]! * r)
      g.stroke({ color, width: Math.max(0.65, width * r), alpha })
    },
    dot(a, b, size, alpha) {
      g.circle(x + a * r, y + b * r, size * r).fill({ color, alpha })
    },
  }
}
/** The eliminator's equipped effect where a rival's last cell was absorbed. `age` runs from 0 to 1. */
export function drawElimination(
  g: Graphics,
  item: string,
  x: number,
  y: number,
  r: number,
  age: number,
) {
  const design = cosmeticsById.get(item)
  if (design?.slot === 'elimination') paintItem(brushAt(g, design.color, x, y, r), design, 0, age)
}

export function drawCosmetics(
  g: Graphics,
  look: Appearance,
  x: number,
  y: number,
  r: number,
  vx: number,
  vy: number,
  time: number,
  age: number,
  reduced: boolean,
) {
  // The nucleus sits over the skin pattern. Every slot keeps inside its documented footprint.
  for (const slot of ['skin', 'nucleus', 'membrane', 'trail', 'spawn'] as const) {
    const id = look[slot],
      item = id && cosmeticsById.get(id)
    if (
      !item ||
      (slot === 'trail' && (reduced || Math.hypot(vx, vy) < 10)) ||
      (slot === 'spawn' && (age < 0 || age >= 1))
    )
      continue
    const angle = slot === 'trail' ? Math.atan2(vy, vx) : 0,
      c = Math.cos(angle) * r,
      s = Math.sin(angle) * r
    const dx = (a: number, b: number) => x + a * c - b * s,
      dy = (a: number, b: number) => y + a * s + b * c
    paintItem(
      {
        line(pts, width, alpha) {
          g.moveTo(dx(pts[0]!, pts[1]!), dy(pts[0]!, pts[1]!))
          for (let i = 2; i < pts.length; i += 2)
            g.lineTo(dx(pts[i]!, pts[i + 1]!), dy(pts[i]!, pts[i + 1]!))
          g.stroke({ color: item.color, width: Math.max(0.65, width * r), alpha })
        },
        dot(a, b, size, alpha) {
          g.circle(dx(a, b), dy(a, b), size * r).fill({ color: item.color, alpha })
        },
      },
      item,
      reduced ? 0 : time,
      reduced ? 0.35 : age,
    )
  }
}
