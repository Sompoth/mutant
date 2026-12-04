import { Container, Graphics, Text } from 'pixi.js'
import { arenaConfig } from '@mutant-io/game-config'
import type { FieldCamera } from '../input/camera'
import type { PresentationSettings } from '../game/preferences'
import { Organism, type Morphology } from './specimens'
import { openSurface } from './surface'

export interface RenderStats {
  renderer: string
  fps: number
  width: number
  height: number
}
const catalog: {
  kind: Morphology
  color: number
  title: string
  x: number
  y: number
  radius: number
}[] = [
  {
    kind: 'protoform',
    title: 'PROTOFORM  /  001',
    color: 0x89f1d3,
    x: 0.55,
    y: 0.52,
    radius: 0.17,
  },
  { kind: 'vesicle', title: 'VESICLE  /  002', color: 0xc4a2fc, x: 0.3, y: 0.69, radius: 0.074 },
  { kind: 'phage', title: 'PHAGE  /  003', color: 0xf7b78c, x: 0.76, y: 0.36, radius: 0.064 },
]
export async function createObservationField(
  host: HTMLElement,
  camera: FieldCamera,
  onStats: (value: RenderStats) => void,
  signal: AbortSignal,
  settings: PresentationSettings,
) {
  const scene = await openSurface(
    host,
    signal,
    settings,
    'Microscopy observation field with three illustrated specimens',
  )
  if (!scene || signal.aborted) return
  const { app, art, mesh, atmosphere } = scene
  const group = new Container()
  app.stage.addChild(group)
  const specimens = catalog.map((entry, i) => {
    const body = new Organism(entry.kind, art, mesh, i + 1)
    const leader = new Graphics(),
      label = new Text({
        text: entry.title,
        style: { fontFamily: 'monospace', fontSize: 10, letterSpacing: 1.2, fill: entry.color },
      })
    label.anchor.set(0, 0.5)
    group.addChild(body.node, leader, label)
    return { ...entry, body, leader, label }
  })
  scene.resources.push(() => specimens.forEach((spec) => spec.body.destroy()))
  let previousW = 0,
    previousH = 0,
    time = 0,
    elapsed = 0,
    frames = 0
  const renderer = mesh ? 'WebGL' : 'Canvas 2D'
  onStats({ renderer, fps: 0, ...scene.size })
  app.ticker.add((ticker) => {
    scene.update(ticker.elapsedMS)
    const { width: w, height: h } = scene.size,
      { x, y, zoom } = camera.get(),
      compact = w < 700,
      portraitLobby = compact && h > w
    const dt = Math.min(ticker.elapsedMS / 1000, 0.1)
    time += dt
    const basis = Math.min(compact ? w * 1.17 : w * 0.81, h, 1050)
    group.pivot.set(w / 2, h / 2)
    group.position.set(w / 2 + x, h / 2 + y)
    group.scale.set(zoom)
    atmosphere.update(w, h, arenaConfig.size / 2 - x, arenaConfig.size / 2 - y, time, settings)
    for (const [i, s] of specimens.entries()) {
      const r = basis * s.radius * (portraitLobby && i === 0 ? 0.62 : 1)
      if (w !== previousW || h !== previousH) {
        // The mode grid fills the middle of a portrait screen. Frame the specimens around it.
        const px = (portraitLobby ? [0.83, 0.2, 0.78][i]! : s.x) * w,
          py = portraitLobby ? [Math.min(106, h * 0.2), h * 0.91, h * 0.86][i]! : s.y * h
        s.body.node.position.set(px, py)
        const dir = s.kind === 'vesicle' ? -1 : 1
        const lx = px + dir * (r * 1.28 + 20),
          ly = py + dir * (r * 0.84 + 12)
        s.leader
          .clear()
          .moveTo(px + dir * r * 0.7, py + dir * r * 0.65)
          .lineTo(lx - dir * 12, ly)
          .lineTo(lx, ly)
          .stroke({ width: 1, color: s.color, alpha: 0.55 })
        s.label.anchor.set(dir < 0 ? 1 : 0, 0.5)
        s.label.position.set(lx + dir * 5, ly)
        s.label.visible = s.leader.visible = !compact
      }
      s.body.pose(r, 0, 0, time, dt, settings.get().quality, settings.reduced)
    }
    previousW = w
    previousH = h
    if (import.meta.env.DEV) {
      elapsed += ticker.elapsedMS
      frames++
      if (elapsed >= 1000) {
        onStats({ renderer, fps: Math.round((frames * 1000) / elapsed), width: w, height: h })
        elapsed = 0
        frames = 0
      }
    }
  })
}
