import { Container, Graphics, type Texture } from 'pixi.js'
import { arenaConfig, counterTools, type CounterTool } from '@mutant-io/game-config'
import { pulseInView, type ArenaEvent, type Point, type ToolPulse } from '@mutant-io/simulation'
import type { Quality } from '../game/preferences'

interface Waypoint extends Point {
  distance: number
}
interface Cast {
  event: ArenaEvent
  tool: CounterTool
  local: boolean
  age: number
  path: Waypoint[]
}
const duration = { disruptor: 0.65, dust: 0.95, wave: 0.8 }
const tau = Math.PI * 2

function shotPath(event: ArenaEvent): Waypoint[] {
  const path = [{ x: event.fromX, y: event.fromY, distance: 0 }]
  for (const point of [...(event.ricochets ?? []), event]) {
    const prev = path[path.length - 1]!
    const length = Math.hypot(point.x - prev.x, point.y - prev.y)
    if (length) path.push({ x: point.x, y: point.y, distance: prev.distance + length })
  }
  return path
}
function pointAlong(path: Waypoint[], distance: number): Point {
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!,
      b = path[i]!
    if (distance <= b.distance) {
      const t = (distance - a.distance) / (b.distance - a.distance)
      return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) }
    }
  }
  return path[path.length - 1]!
}
function trace(g: Graphics, path: Waypoint[], start: number, end: number) {
  const a = pointAlong(path, start),
    b = pointAlong(path, end)
  g.moveTo(a.x, a.y)
  for (const p of path) if (p.distance > start && p.distance < end) g.lineTo(p.x, p.y)
  return g.lineTo(b.x, b.y)
}
function bolt(g: Graphics, cast: Cast, t: number, pixel: number, quiet: boolean) {
  const path = cast.path
  const reach = path[path.length - 1]!.distance
  const muzzle = 0
  const start = pointAlong(path, muzzle)
  const travel = quiet ? 1 : Math.min(1, t / 0.7)
  const end = muzzle + (reach - muzzle) * travel
  const head = pointAlong(path, end)
  const alpha = Math.min(1, (1 - t) / 0.3)
  // A lingering track makes the bank readable after the bright bolt has passed the wall.
  trace(g, path, muzzle, end).stroke({ color: 0x39cfff, width: 5 * pixel, alpha: 0.45 * alpha })
  const tail = quiet ? muzzle : Math.max(muzzle, end - 85 * pixel)
  trace(g, path, tail, end).stroke({ color: 0x8deeff, width: 6 * pixel, alpha, cap: 'round' })
  trace(g, path, tail, end).stroke({ color: 0xf3ffff, width: 2 * pixel, alpha, cap: 'round' })
  g.circle(start.x, start.y, 7 * pixel).stroke({ color: 0x68dfff, width: 2 * pixel, alpha })
  g.circle(head.x, head.y, 10 * pixel).fill({ color: 0x37cfff, alpha: 0.25 * alpha })
  g.circle(head.x, head.y, 5 * pixel).fill({ color: 0xe6ffff, alpha })
  for (const p of path.slice(1, -1)) {
    if (end >= p.distance)
      g.circle(p.x, p.y, 8 * pixel).stroke({ color: 0xb4f6ff, width: 2 * pixel, alpha })
  }
  if (travel === 1) {
    const r = (quiet ? 9 : 5 + (12 * (t - 0.7)) / 0.3) * pixel
    g.circle(head.x, head.y, r).stroke({
      color: cast.event.disrupted ? 0xffd88e : 0x83eaff,
      width: 2 * pixel,
      alpha,
    })
  }
}

function dust(
  g: Graphics,
  haze: Texture,
  grains: Float32Array,
  event: ToolPulse,
  t: number,
  pixel: number,
  quality: Quality,
  quiet: boolean,
) {
  const { x, y, radius } = event
  const inner = Math.max(0, radius - counterTools.dust.range)
  const progress = quiet ? 1 : 1 - (1 - Math.min(1, t / 0.85)) ** 2
  const spread = inner + (radius - inner) * progress
  const alpha = Math.min(1, (1 - t) / 0.32)
  const plumes = quality === 'low' ? 8 : 12
  g.setFillStyle({ alpha: 0.44 * alpha })
  for (let i = 0; i < plumes; i++) {
    const angle = event.cellId + (i * tau) / plumes + 0.22 * Math.sin(i * 5 + progress)
    const dx = Math.cos(angle),
      dy = Math.sin(angle)
    const distance = inner + (spread - inner) * (0.5 + 0.27 * Math.sin(i * 3.7))
    const px = x + dx * distance,
      py = y + dy * distance
    const size = Math.min((radius - inner) * 0.23, 50 * pixel) * (0.35 + 0.65 * progress)
    // Layer soft gradients under the faster grains to show a spreading cloud.
    g.texture(haze, 0xb585f2, px - size, py - size, 2 * size, 2 * size)
    g.texture(
      haze,
      0xd9adff,
      px + dy * size * 0.55 - size * 0.8,
      py - dx * size * 0.55 - size * 0.6,
      size * 1.6,
      size * 1.2,
    )
  }
  const count = plumes * 5
  for (let i = 0; i < count; i++) {
    const fraction = Math.sqrt((i + 0.5) / count),
      a = i * 2.39996 + event.cellId + 0.2 * progress * Math.sin(i)
    const dx = Math.cos(a),
      dy = Math.sin(a),
      distance = inner + (spread - inner) * fraction
    const n = i * 4
    grains[n] = x + dx * distance
    grains[n + 1] = y + dy * distance
    grains[n + 2] = dx
    grains[n + 3] = dy
  }
  // Each color and width is one path, including every grain in the original cloud.
  for (let band = 0; band < 3; band++) {
    const size = (1.4 + band * 0.65) * pixel
    for (let i = band; i < count; i += 3) {
      const n = i * 4,
        px = grains[n]!,
        py = grains[n + 1]!
      g.moveTo(px - grains[n + 2]! * size * 3, py - grains[n + 3]! * size * 3).lineTo(px, py)
    }
    g.stroke({ color: 0xd29aef, width: size * 1.4, alpha: 0.55 * alpha })
    for (let i = band; i < count; i += 3) g.circle(grains[i * 4]!, grains[i * 4 + 1]!, size)
    g.fill({ color: band ? 0xd5a0ff : 0xffdefc, alpha: 0.95 * alpha })
  }
}

function wave(
  g: Graphics,
  event: ToolPulse,
  t: number,
  pixel: number,
  quality: Quality,
  quiet: boolean,
) {
  const { x, y, radius } = event
  const inner = Math.max(0, radius - counterTools.wave.range)
  const travel = quiet ? 1 : Math.min(1, t / 0.72)
  const crest = inner + (radius - inner) * (1 - (1 - travel) ** 2)
  const wake = crest - (crest - inner) * (0.22 + 0.12 * (1 - travel))
  const alpha = Math.min(1, (1 - t) / 0.35)
  // The narrow leading edge marks the reach. A broader band and broken wake follow it.
  const band = Math.min(16 * pixel, crest - inner)
  if (band > 0)
    g.circle(x, y, crest - band / 2).stroke({
      color: 0x23db9a,
      width: band,
      alpha: 0.36 * alpha,
    })
  g.circle(x, y, crest).stroke({ color: 0xc6ffeb, width: 3 * pixel, alpha })
  const lobes = quality === 'low' ? 8 : 12
  const step = tau / lobes
  if (!quiet && travel < 1) {
    for (let i = 0; i < lobes; i++) {
      const a = event.cellId + i * step
      g.moveTo(x + radius * Math.cos(a), y + radius * Math.sin(a)).arc(
        x,
        y,
        radius,
        a,
        a + step * 0.16,
      )
    }
    g.stroke({ color: 0x63e7b9, width: 1.5 * pixel, alpha: 0.5 * (1 - travel) })
  }
  for (let i = 0; i < lobes; i++) {
    const angle = event.cellId + i * step
    const start = angle - step * 0.33
    g.moveTo(x + wake * Math.cos(start), y + wake * Math.sin(start)).arc(
      x,
      y,
      wake,
      start,
      angle + step * 0.16,
    )
  }
  g.stroke({ color: 0x6cf3c2, width: 2 * pixel, alpha: 0.8 * alpha })
  // Curved streamlines and suspended grains show the outward push between pulses.
  for (let i = 0; i < lobes; i++) {
    const a = event.cellId + i * step
    const dx = Math.cos(a),
      dy = Math.sin(a)
    const tip = wake + (crest - wake) * (0.48 + 0.22 * Math.sin(i * 3.7))
    const tail = Math.max(inner, tip - Math.min(28 * pixel, (crest - inner) * 0.32))
    const bend = (tip - tail) * 0.28
    g.moveTo(x + tail * dx - bend * dy, y + tail * dy + bend * dx).quadraticCurveTo(
      x + tail * dx,
      y + tail * dy,
      x + tip * dx,
      y + tip * dy,
    )
  }
  g.stroke({ color: 0x83f8d1, width: 2 * pixel, alpha: 0.78 * alpha, cap: 'round' })
  if (!quiet) {
    for (let i = 0; i < lobes * 2; i++) {
      const a = event.cellId + i * 2.39996
      const r = inner + (crest - inner) * (0.38 + 0.52 * ((i % 7) / 6))
      g.circle(x + Math.cos(a) * r, y + Math.sin(a) * r, (1.2 + (i % 3) * 0.6) * pixel)
    }
    g.fill({ color: 0xbdffdf, alpha: 0.8 * alpha })
  }
}

/** Foreground action cues have a separate budget so ambient particles cannot hide a cast. */
export class ToolEffects {
  readonly node = new Container()
  private ink = new Graphics()
  private readonly bounds = new Graphics()
  private casts: Cast[] = []
  private readonly grains = new Float32Array(12 * 5 * 4)
  private redrawIn = 0
  constructor(
    private readonly haze: Texture,
    size: number = arenaConfig.size,
  ) {
    this.bounds.rect(0, 0, size, size).fill(0xffffff)
    this.node.addChild(this.ink)
    this.node.visible = false
  }
  play(event: ArenaEvent, tool: CounterTool, local: boolean) {
    if (this.casts.length >= 16) {
      const oldestRemote = this.casts.findIndex((cast) => !cast.local)
      if (oldestRemote < 0 && !local) return
      this.casts.splice(Math.max(0, oldestRemote), 1)
    }
    this.casts.push({
      event,
      tool,
      local,
      age: 0,
      path: tool === 'disruptor' ? shotPath(event) : [],
    })
    this.node.visible = true
    this.redrawIn = 0
  }
  update(
    dt: number,
    zoom: number,
    quality: Quality,
    quiet: boolean,
    atEdge: boolean,
    center: Point,
    halfWidth: number,
    halfHeight: number,
  ) {
    if (!this.node.visible) return
    if (atEdge && !this.bounds.parent) {
      this.node.addChild(this.bounds)
      this.ink.mask = this.bounds
    } else if (!atEdge && this.bounds.parent) {
      this.ink.mask = null
      this.node.removeChild(this.bounds)
    }
    this.redrawIn -= dt
    for (let i = this.casts.length - 1; i >= 0; i--) {
      const cast = this.casts[i]!
      cast.age += dt
      if (cast.age >= duration[cast.tool]) {
        this.casts.splice(i, 1)
        this.redrawIn = 0
      }
    }
    if (this.redrawIn > 0.001) return
    this.redrawIn =
      1 / (quiet || quality === 'low' || quality === 'medium' ? 30 : quality === 'ultra' ? 120 : 60)
    const g = this.ink.clear(),
      pixel = 1 / zoom
    for (const cast of this.casts) {
      const t = cast.age / duration[cast.tool]
      if (cast.tool === 'disruptor') bolt(g, cast, t, pixel, quiet)
      else
        for (const pulse of cast.event.pulses ?? [cast.event]) {
          if (!pulseInView(pulse, center, halfWidth, halfHeight)) continue
          if (cast.tool === 'dust') dust(g, this.haze, this.grains, pulse, t, pixel, quality, quiet)
          else wave(g, pulse, t, pixel, quality, quiet)
        }
    }
    this.node.visible = this.casts.length > 0
  }
  destroy() {
    this.ink.mask = null
    this.bounds.destroy()
  }
  clear() {
    this.casts.length = 0
    this.ink.clear()
    this.node.visible = false
  }
}
