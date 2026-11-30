import { Application, Container, Graphics, RendererType, Sprite, Text, Texture } from 'pixi.js'
import type { FieldCamera } from '../input/camera'
import { makeSpecimen, seededRandom, type Morphology } from './specimens'

export interface RenderStats {
  renderer: string
  fps: number
  width: number
  height: number
}

const catalog: {
  kind: Morphology
  label: string
  color: number
  x: number
  y: number
  size: number
}[] = [
  { kind: 'protoform', label: 'SPC–001', color: 0x63dac3, x: 0.503, y: 0.5, size: 0.47 },
  { kind: 'vesicle', label: 'SPC–002', color: 0xaf87de, x: 0.265, y: 0.64, size: 0.242 },
  { kind: 'phage', label: 'SPC–003', color: 0xd9a753, x: 0.719, y: 0.4, size: 0.205 },
]

// Fixed-seed field illustrations are local scene art, with no entity or network state.
export function drawFieldBackground(width: number, height: number) {
  const backdrop = document.createElement('canvas')
  backdrop.width = width
  backdrop.height = height
  const ctx = backdrop.getContext('2d')!
  ctx.fillStyle = '#080f17'
  ctx.fillRect(0, 0, width, height)
  const bloom = ctx.createRadialGradient(
    width * 0.49,
    height * 0.53,
    0,
    width * 0.49,
    height * 0.53,
    Math.max(width, height) * 0.6,
  )
  bloom.addColorStop(0, '#102728')
  bloom.addColorStop(0.46, '#0b1a20')
  bloom.addColorStop(1, '#080e16')
  ctx.fillStyle = bloom
  ctx.fillRect(0, 0, width, height)
  const random = seededRandom(19304)
  for (let i = 0; i < (width * height) / 110; i++) {
    ctx.fillStyle = random() > 0.48 ? 'rgba(162,199,192,.045)' : 'rgba(1,4,8,.13)'
    ctx.fillRect(random() * width, random() * height, 1.5, 1.5)
  }
  return backdrop
}

function drawGraticule(width: number, height: number, g: Graphics) {
  const spacing = 64
  g.clear()
  for (let x = width / 2 - Math.ceil(width / spacing) * spacing; x < width * 1.5; x += spacing) {
    g.moveTo(x, -height / 2).lineTo(x, height * 1.5)
  }
  for (let y = height / 2 - Math.ceil(height / spacing) * spacing; y < height * 1.5; y += spacing) {
    g.moveTo(-width / 2, y).lineTo(width * 1.5, y)
  }
  g.stroke({ color: 0x52797c, width: 0.65, alpha: 0.14 })
  for (let x = width / 2 - Math.ceil(width / spacing) * spacing; x < width * 1.5; x += spacing) {
    for (
      let y = height / 2 - Math.ceil(height / spacing) * spacing;
      y < height * 1.5;
      y += spacing
    ) {
      g.moveTo(x - 2.1, y)
        .lineTo(x + 2.1, y)
        .moveTo(x, y - 2.1)
        .lineTo(x, y + 2.1)
    }
  }
  g.stroke({ color: 0x89a6a2, width: 0.8, alpha: 0.28 })
}

function drawParticles(width: number, height: number, g: Graphics) {
  const random = seededRandom(30531)
  const colors = [0x61bca6, 0xa488c5, 0xc19e61, 0x648d94]
  g.clear()
  for (let i = 0; i < 620; i++) {
    const x = (random() * 1.6 - 0.3) * width,
      y = (random() * 1.6 - 0.3) * height
    const r = random() < 0.08 ? 2.6 + random() * 4 : 0.5 + random() * 1.2
    const color = colors[Math.floor(random() * colors.length)]!
    const alpha = 0.14 + random() * 0.42
    if (r > 2) {
      g.circle(x, y, r * 2).fill({ color, alpha: 0.025 })
      g.circle(x, y, r)
        .fill({ color, alpha: 0.1 })
        .stroke({ color, alpha: alpha * 0.9, width: 0.9 })
      g.circle(x - r * 0.18, y - r * 0.17, r * 0.4).fill({ color, alpha: alpha * 0.68 })
    } else g.circle(x, y, r).fill({ color, alpha })
  }
}

export async function createObservationField(
  host: HTMLElement,
  camera: FieldCamera,
  onStats: (value: RenderStats) => void,
  signal: AbortSignal,
) {
  const app = new Application()
  await app.init({
    width: host.clientWidth,
    height: host.clientHeight,
    antialias: true,
    autoDensity: true,
    resolution: Math.min(window.devicePixelRatio || 1, 2),
    preference: ['webgl', 'canvas'],
    backgroundColor: 0x080f17,
  })
  if (signal.aborted) {
    app.destroy(true, { children: true })
    return
  }
  const view = app.canvas
  view.setAttribute('aria-label', 'Microscopy observation field with three illustrated specimens')
  host.appendChild(view)
  const world = new Container()
  const backdrop = new Sprite()
  const grid = new Graphics(),
    dust = new Graphics()
  app.stage.addChild(backdrop, world)
  world.addChild(grid, dust)
  const specimens = catalog.map((entry) => {
    const sprite = new Sprite(Texture.from(makeSpecimen(entry.kind)))
    sprite.anchor.set(0.5)
    const leader = new Graphics()
    const label = new Text({
      text: entry.label,
      style: { fontFamily: 'monospace', fontSize: 10, letterSpacing: 1.1, fill: entry.color },
    })
    label.alpha = 0.89
    world.addChild(sprite, leader, label)
    return { ...entry, sprite, leader, label }
  })
  let w = 0,
    h = 0
  const positionCamera = () => {
    const { zoom, x, y } = camera.get()
    world.pivot.set(w / 2, h / 2)
    world.position.set(w / 2 + x, h / 2 + y)
    world.scale.set(zoom)
  }
  const resize = () => {
    const width = Math.max(1, host.clientWidth),
      height = Math.max(1, host.clientHeight)
    if (width === w && height === h) return
    w = width
    h = height
    app.renderer.resize(w, h)
    const old = backdrop.texture
    backdrop.texture = Texture.from(drawFieldBackground(w, h))
    if (old !== Texture.EMPTY) old.destroy(true)
    drawGraticule(w, h, grid)
    drawParticles(w, h, dust)
    const compact = w < 700
    const basis = Math.min(compact ? w * 1.17 : w * 0.74, h, 970)
    specimens.forEach(({ kind, sprite, x, y, size, leader, label, color }) => {
      const px = (compact && kind === 'vesicle' ? 0.18 : compact && kind === 'phage' ? 0.81 : x) * w
      const py = (compact && kind === 'vesicle' ? 0.68 : compact && kind === 'phage' ? 0.35 : y) * h
      const d = basis * size
      sprite.position.set(px, py)
      sprite.width = sprite.height = d
      const dir = kind === 'vesicle' ? -1 : 1
      const vertical = kind === 'phage' ? 1 : -1
      const sx = px + dir * d * 0.22,
        sy = py + vertical * d * 0.22
      const arm = compact ? 12 : 22
      const elbowX = sx + dir * arm,
        ly = sy + vertical * arm
      const lx = elbowX + dir * (compact ? 9 : 23)
      leader
        .clear()
        .circle(sx, sy, 2)
        .fill({ color, alpha: 0.9 })
        .moveTo(sx, sy)
        .lineTo(elbowX, ly)
        .lineTo(lx, ly)
        .stroke({ color, alpha: 0.65, width: 0.85 })
      label.anchor.set(dir < 0 ? 1 : 0, 0.5)
      label.position.set(lx + dir * 5, ly)
      label.visible = leader.visible = !compact || kind === 'protoform'
    })
    positionCamera()
  }
  resize()
  const observer = new ResizeObserver(resize)
  observer.observe(host)
  const unsubscribe = camera.subscribe(positionCamera)
  const renderer = app.renderer.type === RendererType.WEBGL ? 'WebGL' : 'Canvas 2D'
  let sampleTime = performance.now(),
    frames = 0
  onStats({ renderer, fps: 0, width: w, height: h })
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
  app.ticker.maxFPS = 60
  app.ticker.add(() => {
    const now = performance.now(),
      elapsed = now - sampleTime
    // Slow optical drift belongs only to the display artwork.
    specimens.forEach(({ sprite }, index) => {
      sprite.rotation = motion.matches ? 0 : 0.035 * Math.sin(now / 6600 + index * 2)
    })
    if (!import.meta.env.DEV) return
    frames++
    if (elapsed < 1000) return
    onStats({ renderer, fps: Math.round((frames * 1000) / elapsed), width: w, height: h })
    frames = 0
    sampleTime = now
  })
  signal.addEventListener(
    'abort',
    () => {
      observer.disconnect()
      unsubscribe()
      app.destroy(true, { children: true, texture: true, textureSource: true })
    },
    { once: true },
  )
}
