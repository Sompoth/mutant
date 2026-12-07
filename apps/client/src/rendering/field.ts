import { Container, Graphics } from 'pixi.js'
import { arenaConfig, type Appearance } from '@mutant-io/game-config'
import type { FieldCamera } from '../input/camera'
import type { PresentationSettings } from '../game/preferences'
import { Organism } from './specimens'
import { drawCosmetics } from './cosmetic-layer'
import { openSurface } from './surface'

export interface RenderStats {
  renderer: string
  fps: number
  width: number
  height: number
}
export async function createObservationField(
  host: HTMLElement,
  camera: FieldCamera,
  onStats: (s: RenderStats) => void,
  signal: AbortSignal,
  settings: PresentationSettings,
  anchor: HTMLElement,
  presentation: () => { appearance: Appearance | undefined; paused: boolean },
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
  const specimens = (['protoform', 'vesicle', 'phage'] as const).map(
    (kind, i) => new Organism(kind, art, mesh, i + 1),
  )
  const cosmetics = new Graphics()
  group.addChild(...specimens.map((s) => s.node), cosmetics)
  let box = anchor.getBoundingClientRect(),
    inView = true
  const layout = () => {
    box = anchor.getBoundingClientRect()
  }
  const resize = new ResizeObserver(layout)
  resize.observe(anchor)
  resize.observe(host)
  const sync = () => {
    const stopped = document.hidden || !inView || presentation().paused
    app.canvas.dataset.observation = stopped ? 'paused' : 'active'
    if (stopped) app.ticker.stop()
    else {
      layout()
      app.ticker.maxFPS = settings.reduced ? 15 : 0
      app.ticker.start()
    }
  }
  const visibility = new IntersectionObserver((entries) => {
    inView = entries[0]?.isIntersecting ?? false
    sync()
  })
  visibility.observe(anchor)
  // Geometry reads only follow layout and scrolling. The ticker uses the cached rectangle.
  document.addEventListener('scroll', layout, { capture: true, passive: true })
  document.addEventListener('visibilitychange', sync)
  const unsubscribe = settings.subscribe(sync)
  scene.resources.push(() => {
    unsubscribe()
    visibility.disconnect()
    resize.disconnect()
    document.removeEventListener('scroll', layout, true)
    document.removeEventListener('visibilitychange', sync)
    specimens.forEach((s) => s.destroy())
  })
  let time = 0,
    elapsed = 0,
    frames = 0,
    look: Appearance | undefined,
    lastRadius = -1,
    lastPose = -1
  const renderer = mesh ? 'WebGL' : 'Canvas 2D'
  onStats({ renderer, fps: 0, ...scene.size })
  app.ticker.add((ticker) => {
    scene.update(ticker.elapsedMS)
    const { width: w, height: h } = scene.size,
      { x, y, zoom } = camera.get()
    const dt = Math.min(ticker.elapsedMS / 1000, 0.1)
    const reduced = settings.reduced
    if (!reduced) time += dt
    const compact = w <= 620
    const cx = box.left + box.width * (compact ? 0.62 : 0.56),
      cy = box.top + box.height * (compact ? 0.44 : 0.51)
    const r = Math.max(1, Math.min(box.width * 0.293, box.height * 0.32, 248))
    group.pivot.set(cx, cy)
    group.position.set(cx + x, cy + y)
    group.scale.set(zoom)
    atmosphere.update(w, h, arenaConfig.size / 2 - x, arenaConfig.size / 2 - y, time, settings)
    const primary = specimens[0]!
    primary.node.position.set(cx, cy)
    specimens[1]!.node.position.set(
      box.left + box.width * (compact ? 0.14 : 0.1),
      box.top + box.height * (compact ? 0.23 : 0.85),
    )
    specimens[2]!.node.position.set(box.left + box.width * 0.88, box.top + box.height * 0.17)
    for (let i = 0; i < specimens.length; i++)
      specimens[i]!.pose(
        i === 0 ? r : i === 1 ? r * 0.27 : r * 0.21,
        0,
        0,
        time,
        dt,
        settings.get().quality,
        reduced,
      )
    const equipped = presentation().appearance
    cosmetics.position.set(cx, cy)
    if (
      equipped !== look ||
      r !== lastRadius ||
      ((equipped?.membrane || equipped?.trail) && !reduced && time - lastPose >= 1 / 12)
    ) {
      cosmetics.clear()
      if (equipped) drawCosmetics(cosmetics, equipped, 0, 0, r, 18, 0, time, 1, reduced)
      look = equipped
      lastRadius = r
      lastPose = time
    }
    if (import.meta.env.DEV) {
      elapsed += ticker.elapsedMS
      frames++
      if (elapsed >= 1000) {
        onStats({ renderer, fps: Math.round((frames * 1000) / elapsed), width: w, height: h })
        elapsed = frames = 0
      }
    }
  })
  sync()
  return sync
}
