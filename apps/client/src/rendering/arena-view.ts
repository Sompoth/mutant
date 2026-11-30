import { arenaConfig } from '@mutant-io/game-config'
import { Container, Graphics, Sprite, Text } from 'pixi.js'
import type { LocalSession } from '../game/local-session'
import type { PresentationSettings } from '../game/preferences'
import { Organism, type Morphology } from './specimens'
import { openSurface } from './surface'
import { FieldFeedback } from './feedback'

interface SpecimenView {
  body: Organism
  label: Text
  kind: Morphology
  frame: number
}
const foodColors = [0x75ffe0, 0xb5e8a4, 0x94b8fc]

export async function mountArena(
  host: HTMLElement,
  session: LocalSession,
  signal: AbortSignal,
  settings: PresentationSettings,
) {
  const scene = await openSurface(host, signal, settings, 'Playable local specimen arena')
  if (!scene || signal.aborted) return
  const { app, art, lights, mesh, atmosphere } = scene
  const world = new Container(),
    boundary = new Graphics(),
    nutrients = new Container(),
    creatures = new Container(),
    labels = new Container(),
    overlay = new Graphics()
  const fx = new FieldFeedback(lights, settings)
  world.addChild(boundary, nutrients, fx.node, creatures, labels, overlay)
  app.stage.addChild(world)
  boundary
    .rect(1, 1, arenaConfig.size - 2, arenaConfig.size - 2)
    .stroke({ width: 5, color: 0x7de4de, alpha: 0.95 })
  boundary
    .rect(10, 10, arenaConfig.size - 20, arenaConfig.size - 20)
    .stroke({ width: 2, color: 0x8d9fe9, alpha: 0.65 })
  const views = new Map<number, SpecimenView>(),
    foodSprites: Sprite[] = []
  function dropView(id: number, v: SpecimenView) {
    v.body.destroy()
    v.label.destroy()
    views.delete(id)
  }
  function clear() {
    for (const [id, v] of views) dropView(id, v)
    fx.clear()
  }
  let arena = session.world.arena,
    frame = 0,
    seconds = 0,
    lastTrail = 0
  const receive = session.onFeedback((event) => {
    if (arena !== session.world.arena) {
      clear()
      arena = session.world.arena
    }
    const { x, y, zoom } = session.camera
    const local = event.owner === session.world.player.id
    if (
      !local &&
      (Math.abs(event.x - x) > scene.size.width / (2 * zoom) + event.radius ||
        Math.abs(event.y - y) > scene.size.height / (2 * zoom) + event.radius)
    )
      return
    fx.event(event, local)
    const kick = {
      split: 0.14,
      merge: 0.1,
      consume: 0.065,
      feed: 0.022,
      fracture: 0.13,
      eject: 0.06,
      spawn: 0.08,
      death: 0,
    }
    views.get(event.cellId)?.body.kick(kick[event.kind])
  })
  scene.resources.push(receive, clear)
  session.signalSpawn()
  app.ticker.add((ticker) => {
    scene.resize()
    const { width, height } = scene.size
    session.frame(ticker.elapsedMS, width, height)
    const { x, y, zoom } = session.camera
    const dt = Math.min(0.1, ticker.elapsedMS / 1000)
    seconds += dt
    frame++
    if (arena !== session.world.arena) {
      clear()
      arena = session.world.arena
    }
    atmosphere.update(width, height, x, y, seconds, settings)
    const shake = fx.update(dt, seconds, (id) => arena.entities.get(id))
    world.pivot.set(x, y)
    world.position.set(width / 2 + shake.x, height / 2 + shake.y)
    world.scale.set(zoom)
    const left = x - width / (2 * zoom),
      top = y - height / (2 * zoom),
      right = x + width / (2 * zoom),
      bottom = y + height / (2 * zoom)
    overlay.clear()
    if (session.showBuckets) {
      const step = arenaConfig.bucketSize
      for (
        let gx = Math.max(0, Math.ceil(left / step) * step);
        gx <= Math.min(arenaConfig.size, right);
        gx += step
      )
        overlay.moveTo(gx, Math.max(0, top)).lineTo(gx, Math.min(bottom, arenaConfig.size))
      for (
        let gy = Math.max(0, Math.ceil(top / step) * step);
        gy <= Math.min(arenaConfig.size, bottom);
        gy += step
      )
        overlay.moveTo(Math.max(0, left), gy).lineTo(Math.min(right, arenaConfig.size), gy)
      overlay.stroke({ color: 0xad8cfa, alpha: 0.72, width: 1 / zoom })
    }
    const margin = arenaConfig.bucketSize,
      alpha = session.clock.alpha
    let foodCount = 0
    const ownLabel = session.world.player.cells.size === 1 ? 'YOU  ' : ''
    const trail = seconds - lastTrail > 0.11
    for (const e of arena.index.query(
      left - margin,
      top - margin,
      right + margin,
      bottom + margin,
    )) {
      const px = 'previousX' in e ? e.previousX + (e.x - e.previousX) * alpha : e.x
      const py = 'previousY' in e ? e.previousY + (e.y - e.previousY) * alpha : e.y
      if (e.kind === 'food' || e.kind === 'pellet') {
        let sprite = foodSprites[foodCount++]
        if (!sprite) {
          sprite = new Sprite()
          sprite.anchor.set(0.5)
          nutrients.addChild(sprite)
          foodSprites.push(sprite)
        }
        sprite.visible = true
        sprite.texture = e.kind === 'food' ? lights.food : lights.pellet
        sprite.tint = e.kind === 'food' ? foodColors[e.id % foodColors.length]! : 0xffc36b
        sprite.width = sprite.height = e.radius * (e.kind === 'food' ? 4.7 : 3.4)
        sprite.position.set(px, py)
      } else {
        const own = e.kind === 'cell' && e.owner === session.world.player.id
        const kind = e.kind === 'hazard' ? 'phage' : own ? 'protoform' : 'vesicle'
        let view = views.get(e.id)
        if (view && view.kind !== kind) {
          dropView(e.id, view)
          view = undefined
        }
        if (!view) {
          const body = new Organism(kind, art, mesh, e.id)
          const label = new Text({
            text: '',
            style: {
              fontFamily: 'monospace',
              fontSize: 11,
              letterSpacing: 0.7,
              fill: own ? 0xaeffe4 : kind === 'phage' ? 0xffc893 : 0xdfc5ff,
              stroke: { color: 0x0c1023, width: 2 },
            },
          })
          label.anchor.set(0.5, 1)
          creatures.addChild(body.node)
          labels.addChild(label)
          view = { body, label, kind, frame }
          views.set(e.id, view)
        }
        view.frame = frame
        const vx = e.kind === 'cell' ? e.vx + e.impulseX : 0,
          vy = e.kind === 'cell' ? e.vy + e.impulseY : 0
        view.body.pose(e.radius, vx, vy, seconds, dt, settings.get().quality, settings.reduced)
        view.body.node.position.set(px, py)
        view.label.text =
          e.kind === 'hazard' ? 'HAZARD' : (own ? ownLabel : 'DUMMY  ') + Math.round(e.mass)
        view.label.scale.set(1 / zoom)
        view.label.position.set(px, py - e.radius - 8 / zoom)
        if (own && trail && Math.hypot(vx, vy) > 80) fx.trail(px, py, e.radius)
      }
      if (session.showBounds)
        overlay.circle(e.x, e.y, e.radius).stroke({ color: 0x91f7df, width: 1 / zoom, alpha: 0.85 })
    }
    if (trail) lastTrail = seconds
    for (let i = foodCount; i < foodSprites.length; i++) foodSprites[i]!.visible = false
    for (const [id, view] of views) if (view.frame !== frame) dropView(id, view)
  })
}
