import { worldEventRules } from '@mutant-io/game-config'
import { eventRegion, type WorldEventState } from '@mutant-io/simulation'
import type { Graphics } from 'pixi.js'

export function drawEventField(
  layer: Graphics,
  event: WorldEventState,
  seconds: number,
  reduced: boolean,
  view: { left: number; right: number; top: number; bottom: number },
) {
  const region = eventRegion(event)
  layer.clear()
  if (!region) return
  const { x, y } = region.center,
    r = region.radius
  if (x + r < view.left || x - r > view.right || y + r < view.top || y - r > view.bottom) return
  const gold = region.kind === 'golden-rain',
    warn = event.phase === 'announced'
  const ink = gold ? 0xffc552 : 0xd5a3ff,
    time = reduced ? 0 : seconds
  layer
    .circle(x, y, r)
    .fill({ color: ink, alpha: warn ? 0.022 : 0.05 })
    .stroke({ width: 3, color: ink, alpha: 0.62 })
  for (let i = 0; i < 16; i++) {
    const a = (i * Math.PI) / 8
    layer
      .moveTo(x + Math.cos(a) * (r - 10), y + Math.sin(a) * (r - 10))
      .lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r)
  }
  layer.stroke({ width: 3, color: ink, alpha: 0.72 })
  if (gold) {
    if (warn) return
    // Fixed, low-contrast tracers sit behind collectible gold and every organism.
    for (let i = 0; i < 32; i++) {
      const a = i * 2.399963229728653,
        band = r * 0.89 * Math.sqrt((i + 0.5) / 32)
      const px = x + Math.cos(a) * band,
        py = y + Math.sin(a) * band + ((i * 23 + time * 26) % 42) - 21
      layer.moveTo(px + 2, py - 5).lineTo(px - 2, py + 5)
    }
    layer.stroke({ width: 2, color: ink, alpha: 0.38 })
    return
  }
  const core = worldEventRules['black-hole'].coreRadius
  layer
    .circle(x, y, core)
    .fill({ color: 0x29162e, alpha: warn ? 0.28 : 0.65 })
    .stroke({ color: 0xffaeca, width: 3, alpha: 0.87 })
  for (let arm = 0; arm < 3; arm++) {
    for (let i = 0; i <= 36; i++) {
      const t = i / 36,
        a = (arm * Math.PI * 2) / 3 + time * 0.18 + t * 2.6,
        ring = (0.1 + 0.8 * t) * r
      const px = x + Math.cos(a) * ring,
        py = y + Math.sin(a) * ring
      if (i === 0) layer.moveTo(px, py)
      else layer.lineTo(px, py)
    }
  }
  layer.stroke({ width: 2, color: ink, alpha: warn ? 0.14 : 0.29 })
  layer
    .circle(x, y, core * 0.3)
    .fill({ color: 0x120e21, alpha: 0.8 })
    .stroke({ width: 3, color: ink, alpha: 0.68 })
}
