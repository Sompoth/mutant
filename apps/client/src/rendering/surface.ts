import { Application, RendererType } from 'pixi.js'
import { graphicsPresets, type PresentationSettings } from '../game/preferences'
import { AdaptiveResolution } from './adaptive-resolution'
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
    autoDensity: false,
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
  const size = { width: Math.max(1, host.clientWidth), height: Math.max(1, host.clientHeight) }
  const density = new AdaptiveResolution()
  let quality = settings.get().quality
  let deviceDpr = devicePixelRatio || 1
  let reduced = settings.reduced
  const ceiling = () => Math.min(deviceDpr, graphicsPresets[quality].dpr)
  density.reset(ceiling(), graphicsPresets[quality].minDpr)
  app.canvas.dataset.quality = quality
  app.canvas.dataset.motion = reduced ? 'reduced' : 'full'
  const apply = () => {
    app.renderer.resize(size.width, size.height, density.value)
    // Fractional backing densities must not resize the CSS input and compositing surface.
    app.canvas.style.width = size.width + 'px'
    app.canvas.style.height = size.height + 'px'
  }
  apply()
  const observer = new ResizeObserver(() => {
    const width = Math.max(1, host.clientWidth),
      height = Math.max(1, host.clientHeight)
    if (size.width === width && size.height === height) return
    size.width = width
    size.height = height
    apply()
  })
  observer.observe(host)
  function update(elapsedMs: number) {
    const current = settings.get().quality,
      dpr = devicePixelRatio || 1
    if (current !== quality || deviceDpr !== dpr) {
      quality = current
      deviceDpr = dpr
      app.canvas.dataset.quality = current
      density.reset(ceiling(), graphicsPresets[quality].minDpr)
    } else density.sample(document.hidden ? 0 : elapsedMs)
    if (density.value !== app.renderer.resolution) apply()
    if (reduced !== settings.reduced) {
      reduced = settings.reduced
      app.canvas.dataset.motion = reduced ? 'reduced' : 'full'
    }
  }
  const resources: (() => void)[] = [() => observer.disconnect()]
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
  // Presentation follows the display. Simulation and transport keep their own fixed clocks.
  app.ticker.maxFPS = 0
  return {
    app,
    art,
    lights,
    atmosphere,
    size,
    update,
    resources,
    mesh: app.renderer.type !== RendererType.CANVAS,
  }
}
