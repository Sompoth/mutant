import { Application, RendererType } from 'pixi.js'
import { graphicsPresets, type PresentationSettings } from '../game/preferences'
import { Atmosphere, makeLightArt } from './atmosphere'
import { loadFieldArt } from './specimens'

export async function openSurface(
  host: HTMLElement,
  signal: AbortSignal,
  settings: PresentationSettings,
  label: string,
) {
  const app = new Application()
  await app.init({
    width: Math.max(1, host.clientWidth),
    height: Math.max(1, host.clientHeight),
    autoDensity: true,
    antialias: false,
    preference: ['webgl', 'canvas'],
    backgroundColor: 0x090f23,
  })
  if (signal.aborted) {
    app.destroy(true, { children: true })
    return
  }
  let art
  try {
    art = await loadFieldArt()
  } catch (error) {
    app.destroy(true, { children: true })
    throw error
  }
  if (signal.aborted) {
    app.destroy(true, { children: true })
    art.dispose()
    return
  }
  const lights = makeLightArt(),
    atmosphere = new Atmosphere(art.plate, lights)
  app.stage.addChild(atmosphere.node)
  app.canvas.setAttribute('aria-label', label)
  host.appendChild(app.canvas)
  const size = { width: 0, height: 0 }
  function resize() {
    const width = Math.max(1, host.clientWidth),
      height = Math.max(1, host.clientHeight)
    const quality = settings.get().quality,
      motion = settings.reduced ? 'reduced' : 'full'
    if (app.canvas.dataset.quality !== quality) app.canvas.dataset.quality = quality
    if (app.canvas.dataset.motion !== motion) app.canvas.dataset.motion = motion
    const resolution = Math.min(devicePixelRatio || 1, graphicsPresets[quality].dpr)
    if (width !== size.width || height !== size.height || resolution !== app.renderer.resolution) {
      size.width = width
      size.height = height
      app.renderer.resize(width, height, resolution)
    }
  }
  resize()
  const resources: (() => void)[] = []
  signal.addEventListener(
    'abort',
    () => {
      for (const release of resources) release()
      app.destroy(true, { children: true })
      art.dispose()
      lights.dispose()
    },
    { once: true },
  )
  // Pixi rounds frame intervals down to whole milliseconds. Accept a 16 ms
  // interval to keep a normal 60 Hz refresh and still cap high-refresh displays.
  app.ticker.maxFPS = 1000 / 16
  return {
    app,
    art,
    lights,
    atmosphere,
    size,
    resize,
    resources,
    mesh: app.renderer.type !== RendererType.CANVAS,
  }
}
