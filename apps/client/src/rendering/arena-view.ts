import { arenaConfig, simulationConfig } from '@mutant-io/game-config'
import { activeAbility, dashHeading, isHidden, toolInView } from '@mutant-io/simulation'
import { Container, Graphics, Sprite, Text } from 'pixi.js'
import type { GameSession } from '../game/session'
import type { PresentationSettings } from '../game/preferences'
import { Organism, type Morphology } from './specimens'
import { glyphFor } from './cosmetic-marks'
import { drawCosmetics } from './cosmetic-layer'
import { drawEventField } from './event-field'
import { openSurface } from './surface'
import { FieldFeedback } from './feedback'
import { ToolEffects } from './tool-effects'
import { CollisionOverlay } from './collision-overlay'

interface SpecimenView {
  body: Organism
  label: Text
  kind: Morphology
  frame: number
}
const foodColors = [0x75ffe0, 0xb5e8a4, 0x94b8fc]

export async function mountArena(
  host: HTMLElement,
  session: GameSession,
  signal: AbortSignal,
  settings: PresentationSettings,
) {
  const scene = await openSurface(
    host,
    signal,
    settings,
    session.network ? 'Playable online specimen arena' : 'Playable local specimen arena',
  )
  if (!scene || signal.aborted) return
  const { app, art, lights, mesh, atmosphere } = scene
  const world = new Container(),
    boundary = new Graphics(),
    eventField = new Graphics(),
    goldMarks = new Graphics(),
    nutrients = new Container(),
    creatures = new Container(),
    labels = new Container(),
    overlay = new Graphics()
  const fx = new FieldFeedback(lights, settings)
  const tools = new ToolEffects(lights.haze)
  world.addChild(
    boundary,
    eventField,
    nutrients,
    goldMarks,
    fx.node,
    creatures,
    tools.node,
    labels,
    overlay,
  )
  const collisions = import.meta.env.DEV ? new CollisionOverlay() : undefined
  if (collisions) world.addChild(collisions.node)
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
  const merging: { view: SpecimenView; target: number; age: number; x: number; y: number }[] = []
  function clear() {
    for (const { view } of merging) view.body.destroy()
    merging.length = 0
    for (const [id, v] of views) dropView(id, v)
    fx.clear()
    tools.clear()
  }
  let arena = session.world.arena,
    frame = 0,
    seconds = 0,
    lastTrail = 0
  const spawnTimes = new Map<number, number>()
  const receive = session.onFeedback((event) => {
    if (arena !== session.world.arena) {
      clear()
      arena = session.world.arena
    }
    const { x, y, zoom } = session.camera
    const local = event.owner === session.world.player.id
    const halfWidth = scene.size.width / (2 * zoom),
      halfHeight = scene.size.height / (2 * zoom)
    if (event.kind === 'tool') {
      if (event.tool && (local || toolInView(event, session.camera, halfWidth, halfHeight))) {
        tools.play(event, event.tool, arena.entities.get(event.cellId)?.radius ?? 0, local)
        views.get(event.cellId)?.body.kick(0.05)
      }
      return
    }
    if (
      !local &&
      (Math.abs(event.x - x) > halfWidth + event.radius ||
        Math.abs(event.y - y) > halfHeight + event.radius)
    )
      return
    if (event.kind === 'spawn') spawnTimes.set(event.owner, seconds)
    fx.event(event, local)
    if (event.kind === 'merge' && event.sourceId && !settings.reduced) {
      const view = views.get(event.sourceId)
      if (view) {
        views.delete(event.sourceId)
        view.label.destroy()
        merging.push({
          view,
          target: event.cellId,
          age: 0,
          x: view.body.node.x,
          y: view.body.node.y,
        })
      }
    }
    const kick = {
      evolve: 0.18,
      'ability-start': 0.09,
      'ability-end': 0.025,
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
    for (const [id, start] of spawnTimes) if (seconds - start >= 1) spawnTimes.delete(id)
    frame++
    if (arena !== session.world.arena) {
      clear()
      arena = session.world.arena
    }
    atmosphere.update(width, height, x, y, seconds, settings)
    const shake = fx.update(dt, seconds, (id) => arena.entities.get(id))
    tools.update(dt, zoom, settings.get().quality, settings.reduced)
    world.pivot.set(x, y)
    world.position.set(width / 2 + shake.x, height / 2 + shake.y)
    world.scale.set(zoom)
    const left = x - width / (2 * zoom),
      top = y - height / (2 * zoom),
      right = x + width / (2 * zoom),
      bottom = y + height / (2 * zoom)
    drawEventField(eventField, arena.worldEvents.state, seconds, settings.reduced, {
      left,
      right,
      top,
      bottom,
    })
    goldMarks.clear()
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
    const visible = session.bodiesIn(left - margin, top - margin, right + margin, bottom + margin)
    visible.push(...session.previewCells())
    for (const raw of visible) {
      if (raw.kind === 'pellet' && session.hiddenPellet(raw.id)) continue
      const e = session.visualBody(raw)
      const { x: px, y: py } = session.positionOf(e, alpha)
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
        const gold = e.kind === 'food' && e.eventId !== undefined
        sprite.tint = gold
          ? 0xffc450
          : e.kind === 'food'
            ? foodColors[e.id % foodColors.length]!
            : 0xffc36b
        if (gold) {
          const r = e.radius * 1.4
          goldMarks
            .poly([px, py - r, px + r * 0.68, py, px, py + r, px - r * 0.68, py])
            .fill(0xffdf81)
            .stroke({ width: 1, color: 0xfff0c0 })
        }
        sprite.width = sprite.height = e.radius * (e.kind === 'food' ? 4.7 : 3.4)
        sprite.position.set(px, py)
      } else {
        const own = e.kind === 'cell' && e.owner === session.world.player.id
        const player = e.kind === 'cell' ? arena.players.get(e.owner) : undefined
        if (!own && isHidden(player, arena.tick)) continue
        const kind =
          e.kind === 'hazard'
            ? 'phage'
            : player?.species && player.abilityUntil > arena.tick
              ? player.species
              : own
                ? 'protoform'
                : 'vesicle'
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
        const budding =
          e.kind === 'cell' && !settings.reduced && (e.birthX !== e.x || e.birthY !== e.y)
        const fraction = budding
          ? Math.min(
              1,
              Math.max(
                0,
                (session.presentationTick(e) - e.bornAt + alpha) /
                  (simulationConfig.ticksPerSecond * 0.22),
              ),
            )
          : 1
        const t = 1 - (1 - fraction) ** 3
        if (e.kind === 'cell' && t < 1) {
          view.body.node.position.set(
            e.birthX + (px - e.birthX) * t,
            e.birthY + (py - e.birthY) * t,
          )
          view.body.node.scale.set(0.48 + 0.52 * t)
        } else {
          view.body.node.position.set(px, py)
          view.body.node.scale.set(1)
        }
        const effect = activeAbility(player, arena.tick)?.effect
        const revealed = effect === 'phase' && (player?.revealedUntil ?? 0) > arena.tick
        view.body.node.alpha = effect === 'phase' && !revealed ? 0.32 : 1
        if (revealed) overlay.circle(px, py, e.radius + 5).stroke({ width: 2.5, color: 0xe2adff })
        const look = e.kind === 'cell' ? session.appearances.get(e.owner) : undefined
        if (look && e.kind === 'cell' && !effect) {
          const born = spawnTimes.get(e.owner)
          drawCosmetics(
            overlay,
            look,
            px,
            py,
            e.radius,
            vx,
            vy,
            seconds,
            born === undefined ? -1 : seconds - born,
            settings.reduced,
          )
        }
        if (effect === 'spikes') {
          for (let i = 0; i < 14; i++) {
            const a = (i * 2 * Math.PI) / 14,
              r = e.radius
            overlay
              .moveTo(px + r * Math.cos(a - 0.1), py + r * Math.sin(a - 0.1))
              .lineTo(px + (r + 8 / zoom) * Math.cos(a), py + (r + 8 / zoom) * Math.sin(a))
              .lineTo(px + r * Math.cos(a + 0.1), py + r * Math.sin(a + 0.1))
              .fill(0xffcc62)
          }
        } else if (effect === 'shield') {
          const r = e.radius + 6 / zoom
          overlay
            .regularPoly(px, py, r, 8, Math.PI / 8)
            .fill({ color: 0x63baff, alpha: 0.13 })
            .stroke({ color: 0x96dfff, width: 3 / zoom, alpha: 0.96 })
          overlay
            .circle(px, py, r + 4 / zoom)
            .stroke({ color: 0x72bfff, width: 1 / zoom, alpha: 0.78 })
        } else if (effect === 'dash' && player && e.kind === 'cell') {
          const { x: dx, y: dy } = dashHeading(e, player, arena.tick)
          const tip = e.radius + 17 / zoom,
            base = e.radius - 2 / zoom,
            wing = 12 / zoom
          overlay
            .moveTo(px + dx * base - dy * wing, py + dy * base + dx * wing)
            .lineTo(px + dx * tip, py + dy * tip)
            .lineTo(px + dx * base + dy * wing, py + dy * base - dx * wing)
            .stroke({ color: 0xffb389, width: 4 / zoom })
        }
        if (e.kind === 'cell' && session.guards.has(e.owner))
          overlay
            .circle(px, py, e.radius + 5 / zoom)
            .stroke({ color: 0x8cddff, width: 2 / zoom, alpha: 0.85 })
        const badge = glyphFor(look?.badge)
        view.label.text =
          (badge ? badge + ' ' : '') +
          (e.kind === 'hazard' ? 'HAZARD  ' : own ? ownLabel : session.nameOf(e.owner) + '  ') +
          Math.round(e.mass)
        view.label.scale.set(1 / zoom)
        view.label.position.set(px, py - e.radius - 8 / zoom)
        if (own && trail && Math.hypot(vx, vy) > 80) fx.trail(px, py, e.radius)
      }
      if (session.showBounds)
        overlay.circle(e.x, e.y, e.radius).stroke({ color: 0x91f7df, width: 1 / zoom, alpha: 0.85 })
    }
    for (let i = merging.length - 1; i >= 0; i--) {
      const m = merging[i]!,
        target = views.get(m.target)?.body.node
      m.age += dt
      const t = Math.min(1, m.age / 0.26)
      if (!target || t === 1 || settings.reduced) {
        m.view.body.destroy()
        merging.splice(i, 1)
        continue
      }
      const blend = t * t * (3 - 2 * t)
      m.view.body.node.position.set(m.x + (target.x - m.x) * blend, m.y + (target.y - m.y) * blend)
      m.view.body.node.scale.set(1 - 0.8 * blend)
      m.view.body.node.alpha = 1 - blend
    }
    collisions?.update(session, alpha, zoom)
    if (trail) lastTrail = seconds
    for (let i = foodCount; i < foodSprites.length; i++) foodSprites[i]!.visible = false
    for (const [id, view] of views) if (view.frame !== frame) dropView(id, view)
    if (app.canvas.hasAttribute('data-profile')) {
      app.canvas.dispatchEvent(
        new CustomEvent('arena-profile', {
          bubbles: true,
          detail: {
            entities: arena.entities.size,
            drawn: foodCount + views.size,
            particles: fx.node.children.filter((p) => p.visible).length,
            pool: fx.node.children.length,
          },
        }),
      )
    }
  })
}
