import { arenaConfig } from '@mutant-io/game-config'
import { Application, Container, Graphics, Sprite, Text, Texture } from 'pixi.js'
import type { LocalSession } from '../game/local-session'
import { drawFieldBackground } from './field'
import { makeSpecimen, specimenWidth } from './specimens'

function drawGrid(
  graphics: Graphics,
  left: number,
  top: number,
  right: number,
  bottom: number,
  step: number,
  color: number,
  alpha: number,
  zoom: number,
) {
  for (let x = Math.ceil(left / step) * step; x <= right; x += step)
    graphics.moveTo(x, top).lineTo(x, bottom)
  for (let y = Math.ceil(top / step) * step; y <= bottom; y += step)
    graphics.moveTo(left, y).lineTo(right, y)
  graphics.stroke({ color, width: 1 / zoom, alpha })
}

/** Paint only the visible spatial query. World coordinates and hit radii belong to simulation. */
export async function mountArena(host: HTMLElement, session: LocalSession, signal: AbortSignal) {
  const app = new Application()
  await app.init({
    width: host.clientWidth,
    height: host.clientHeight,
    antialias: true,
    autoDensity: true,
    resolution: Math.min(devicePixelRatio || 1, 2),
    preference: ['webgl', 'canvas'],
    backgroundColor: 0x080f17,
  })
  if (signal.aborted) {
    app.destroy(true, { children: true })
    return
  }
  app.canvas.setAttribute('aria-label', 'Playable local specimen arena')
  host.appendChild(app.canvas)
  const backdrop = new Sprite(),
    world = new Container(),
    ground = new Graphics(),
    overlay = new Graphics(),
    specimens = new Container()
  world.addChild(ground, specimens, overlay)
  app.stage.addChild(backdrop, world)
  const textures = {
    protoform: Texture.from(makeSpecimen('protoform')),
    vesicle: Texture.from(makeSpecimen('vesicle')),
    phage: Texture.from(makeSpecimen('phage')),
  }
  const views = new Map<number, { sprite: Sprite; label: Text }>()
  let width = 0,
    height = 0
  function resize() {
    const w = Math.max(1, host.clientWidth),
      h = Math.max(1, host.clientHeight),
      dpr = Math.min(devicePixelRatio || 1, 2)
    if (w === width && h === height && app.renderer.resolution === dpr) return
    width = w
    height = h
    app.renderer.resize(w, h, dpr)
    const previous = backdrop.texture
    backdrop.texture = Texture.from(drawFieldBackground(w, h))
    if (previous !== Texture.EMPTY) previous.destroy(true)
  }
  resize()
  app.ticker.maxFPS = 60
  app.ticker.add((ticker) => {
    resize()
    session.frame(ticker.elapsedMS, width, height)
    const { arena, player } = session.world
    const { x, y, zoom } = session.camera
    const halfW = width / (2 * zoom),
      halfH = height / (2 * zoom)
    const left = Math.max(0, x - halfW),
      top = Math.max(0, y - halfH),
      right = Math.min(arenaConfig.size, x + halfW),
      bottom = Math.min(arenaConfig.size, y + halfH)
    world.pivot.set(x, y)
    world.position.set(width / 2, height / 2)
    world.scale.set(zoom)
    ground.clear()
    overlay.clear()
    drawGrid(ground, left, top, right, bottom, 64, 0x56828c, 0.14, zoom)
    if (session.showBuckets)
      drawGrid(overlay, left, top, right, bottom, arenaConfig.bucketSize, 0xb793ff, 0.7, zoom)
    ground
      .rect(0, 0, arenaConfig.size, arenaConfig.size)
      .stroke({ color: 0x73dfcf, alpha: 0.75, width: 3 / zoom })
    const available = new Set(views.keys())
    const alpha = session.clock.alpha
    // Include an extra bucket for interpolating shapes moving across the viewport edge.
    const margin = arenaConfig.bucketSize
    for (const body of arena.index.query(
      left - margin,
      top - margin,
      right + margin,
      bottom + margin,
    )) {
      const px = 'previousX' in body ? body.previousX + (body.x - body.previousX) * alpha : body.x
      const py = 'previousY' in body ? body.previousY + (body.y - body.previousY) * alpha : body.y
      if (body.kind === 'food' || body.kind === 'pellet') {
        const color =
          body.kind === 'pellet' ? 0xe7ce92 : [0x83e6c4, 0x8acfe0, 0xabd692][body.id % 3]!
        ground.circle(px, py, body.radius * 1.8).fill({ color, alpha: 0.13 })
        ground.circle(px, py, body.radius).fill({ color, alpha: 0.9 })
      } else {
        const own = body.kind === 'cell' && body.owner === player.id
        const kind = body.kind === 'hazard' ? 'phage' : own ? 'protoform' : 'vesicle'
        let view = views.get(body.id)
        if (!view) {
          const sprite = new Sprite(textures[kind])
          sprite.anchor.set(0.5)
          const label = new Text({
            text: '',
            style: {
              fontFamily: 'monospace',
              fontSize: 11,
              letterSpacing: 0.7,
              fill: own ? 0x9affdc : kind === 'phage' ? 0xe6ba73 : 0xc9b3de,
            },
          })
          label.anchor.set(0.5, 1)
          specimens.addChild(sprite, label)
          view = { sprite, label }
          views.set(body.id, view)
        }
        available.delete(body.id)
        view.sprite.texture = textures[kind]
        view.sprite.position.set(px, py)
        view.sprite.width = view.sprite.height = specimenWidth(kind, body.radius)
        view.label.text =
          body.kind === 'hazard' ? 'HAZARD' : (own ? 'YOU' : 'DUMMY') + '  ' + Math.round(body.mass)
        view.label.scale.set(1 / zoom)
        view.label.position.set(px, py - body.radius - 5 / zoom)
      }
      if (session.showBounds)
        overlay
          .circle(body.x, body.y, body.radius)
          .stroke({ color: 0x79e6d5, width: 1 / zoom, alpha: 0.85 })
    }
    for (const id of available) {
      const view = views.get(id)!
      view.sprite.destroy()
      view.label.destroy()
      views.delete(id)
    }
  })
  signal.addEventListener(
    'abort',
    () => {
      const bg = backdrop.texture
      app.destroy(true, { children: true })
      bg.destroy(true)
      for (const texture of Object.values(textures)) texture.destroy(true)
    },
    { once: true },
  )
}
