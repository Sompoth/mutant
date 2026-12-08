import { teamColor } from '../game/team-colors'
import { arenaConfig, clanLogosById, simulationConfig, teamRules } from '@mutant-io/game-config'
import { reactionEntry } from '@mutant-io/shared'
import {
  activeAbility,
  dashHeading,
  isHidden,
  toolInView,
  ticksFor,
  type Entity,
} from '@mutant-io/simulation'
import { Container, Graphics, Sprite } from 'pixi.js'
import type { GameSession } from '../game/session'
import type { PresentationSettings } from '../game/preferences'
import { Organism, drawMembraneEdge, type Morphology } from './specimens'
import { makeLabelArt, SpecimenLabel } from './specimen-label'
import { glyphFor } from './cosmetic-marks'
import { drawCosmetics, drawElimination } from './cosmetic-layer'
import { EventField } from './event-field'
import { openSurface } from './surface'
import { FieldFeedback } from './feedback'
import { ToolEffects } from './tool-effects'
import { CollisionOverlay } from './collision-overlay'
import { CellMarks, ClanLogoTextures } from './cell-marks'

interface SpecimenView {
  body: Organism
  label: SpecimenLabel
  marks: CellMarks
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
    eventField = new EventField(),
    nutrients = new Container(),
    creatures = new Container({ sortableChildren: true }),
    labels = new Container(),
    overlay = new Graphics()
  const fx = new FieldFeedback(lights, settings)
  const size = session.world.arena.size
  const tools = new ToolEffects(lights.haze, size)
  world.addChild(
    boundary,
    eventField.node,
    nutrients,
    fx.node,
    creatures,
    tools.node,
    labels,
    overlay,
  )
  const collisions = import.meta.env.DEV ? new CollisionOverlay() : undefined
  if (collisions) world.addChild(collisions.node)
  app.stage.addChild(world)
  boundary.rect(1, 1, size - 2, size - 2).stroke({ width: 5, color: 0x7de4de, alpha: 0.95 })
  boundary.rect(10, 10, size - 20, size - 20).stroke({ width: 2, color: 0x8d9fe9, alpha: 0.65 })
  const views = new Map<number, SpecimenView>(),
    foodSprites: Sprite[] = []
  const candidates = new Map<number, Entity>()
  const idle: SpecimenView[] = []
  const labelArt = makeLabelArt()
  const clanLogos = new ClanLogoTextures()
  let created = 0,
    reused = 0,
    shownFood = 0
  function destroyView(view: SpecimenView) {
    view.body.destroy()
    view.label.node.destroy({ children: true })
    view.marks.destroy()
  }
  function releaseView(view: SpecimenView) {
    if (idle.length >= 32) {
      destroyView(view)
      return
    }
    view.body.node.visible = view.label.node.visible = false
    view.marks.hide()
    idle.push(view)
  }
  function acquireView(kind: Morphology, id: number) {
    const slot = idle.findIndex((v) => v.kind === kind)
    if (slot >= 0) {
      const view = idle.splice(slot, 1)[0]!
      view.body.reset(id)
      view.label.node.visible = true
      reused++
      return view
    }
    const body = new Organism(kind, art, mesh, id),
      label = new SpecimenLabel(labelArt),
      marks = new CellMarks()
    creatures.addChild(body.node)
    labels.addChild(label.node, marks.node)
    created++
    return { body, label, marks, kind, frame }
  }
  const merging: { view: SpecimenView; target: number; age: number; x: number; y: number }[] = []
  function clear() {
    for (const { view } of merging) releaseView(view)
    merging.length = 0
    for (const v of views.values()) releaseView(v)
    views.clear()
    spawnTimes.clear()
    eliminations.length = 0
    fx.clear()
    tools.clear()
  }
  let arena = session.world.arena,
    frame = 0,
    seconds = 0,
    lastTrail = 0
  const spawnTimes = new Map<number, number>()
  // Cosmetic only. Visible eliminations play the eliminator's equipped effect for one second.
  const eliminations: { item: string; x: number; y: number; r: number; at: number }[] = []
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
        tools.play(event, event.tool, local)
        for (const pulse of event.pulses ?? [event]) views.get(pulse.cellId)?.body.kick(0.05)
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
    const finisher =
      event.kind === 'consume' && event.finish && !settings.reduced
        ? session.appearances.get(event.owner)?.elimination
        : undefined
    if (finisher && eliminations.length < 12)
      eliminations.push({ item: finisher, x: event.x, y: event.y, r: event.radius, at: seconds })
    fx.event(event, local)
    if (event.kind === 'merge' && event.sourceId && !settings.reduced) {
      const view = views.get(event.sourceId)
      if (view) {
        views.delete(event.sourceId)
        view.label.node.visible = false
        view.marks.hide()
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
      transit: 0.1,
      death: 0,
    }
    views.get(event.cellId)?.body.kick(kick[event.kind])
  })
  scene.resources.push(
    receive,
    () => {
      clear()
      for (const view of idle) destroyView(view)
      idle.length = 0
    },
    labelArt.dispose,
    () => clanLogos.destroy(),
    () => tools.destroy(),
  )
  session.signalSpawn()
  app.ticker.add((ticker) => {
    scene.update(ticker.elapsedMS)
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
    const shake = fx.update(dt, seconds, (id) => views.get(id)?.body.node ?? arena.entities.get(id))
    world.pivot.set(x, y)
    world.position.set(width / 2 + shake.x, height / 2 + shake.y)
    world.scale.set(zoom)
    const left = x - width / (2 * zoom),
      top = y - height / (2 * zoom),
      right = x + width / (2 * zoom),
      bottom = y + height / (2 * zoom)
    const edgeX = Math.abs(shake.x) / zoom,
      edgeY = Math.abs(shake.y) / zoom
    tools.update(
      dt,
      zoom,
      settings.get().quality,
      settings.reduced,
      left <= edgeX || top <= edgeY || right >= size - edgeX || bottom >= size - edgeY,
      session.camera,
      width / (2 * zoom),
      height / (2 * zoom),
    )
    eventField.update(
      arena.worldEvents.state,
      seconds,
      settings.reduced,
      left,
      top,
      right,
      bottom,
      arena.tick,
    )
    overlay.clear()
    for (let i = eliminations.length - 1; i >= 0; i--) {
      const e = eliminations[i]!,
        age = seconds - e.at
      if (age >= 1) eliminations.splice(i, 1)
      else drawElimination(overlay, e.item, e.x, e.y, Math.max(24, e.r * 1.4), age)
    }
    const safe = session.getSnapshot().survivalZone
    if (safe) {
      if (safe.nextRadius > 0 && (safe.warning || safe.shrinking))
        overlay
          .circle(safe.nextX, safe.nextY, safe.nextRadius)
          .stroke({ color: 0xe9b064, width: 1.5 / zoom, alpha: 0.6 })
      if (safe.radius > 0)
        overlay
          .circle(safe.x, safe.y, safe.radius)
          .stroke({ color: 0x79e9d5, width: 3 / zoom, alpha: 0.92 })
    }
    for (const zone of session.network?.team?.zones ?? []) {
      const r = teamRules.zoneRadius
      if (zone.x + r < left || zone.x - r > right || zone.y + r < top || zone.y - r > bottom)
        continue
      const tint = teamColor(zone.owner)
      overlay
        .circle(zone.x, zone.y, r)
        .fill({ color: tint, alpha: 0.07 })
        .stroke({ color: zone.contested ? '#ffffff' : tint, width: 2 / zoom, alpha: 0.8 })
      if (zone.progress)
        overlay
          .arc(
            zone.x,
            zone.y,
            r + 4 / zoom,
            -Math.PI / 2,
            -Math.PI / 2 + (2 * Math.PI * zone.progress) / ticksFor(teamRules.captureSeconds),
          )
          .stroke({ color: teamColor(zone.challenger), width: 4 / zoom })
    }
    if (session.showBuckets) {
      const step = arenaConfig.bucketSize
      for (
        let gx = Math.max(0, Math.ceil(left / step) * step);
        gx <= Math.min(size, right);
        gx += step
      )
        overlay.moveTo(gx, Math.max(0, top)).lineTo(gx, Math.min(bottom, size))
      for (
        let gy = Math.max(0, Math.ceil(top / step) * step);
        gy <= Math.min(size, bottom);
        gy += step
      )
        overlay.moveTo(Math.max(0, left), gy).lineTo(Math.min(right, size), gy)
      overlay.stroke({ color: 0xad8cfa, alpha: 0.72, width: 1 / zoom })
    }
    const margin = Math.max(arenaConfig.bucketSize, 100 / zoom),
      alpha = session.clock.alpha
    let foodCount = 0
    const trail = seconds - lastTrail > 0.11
    session.collectDrawBodies(
      candidates,
      left - margin,
      top - margin,
      right + margin,
      bottom + margin,
    )
    for (const raw of candidates.values()) {
      if (raw.kind === 'pellet' && session.hiddenPellet(raw.id)) continue
      const e = session.visualBody(raw)
      const { x: px, y: py } = session.positionOf(e, alpha)
      const small = e.kind === 'food' || e.kind === 'pellet'
      const pad = small ? e.radius * 2.4 : e.radius * 1.75 + 100 / zoom
      if (px + pad < left || py + pad < top || px - pad > right || py - pad > bottom) continue
      if (e.kind === 'food' || e.kind === 'pellet') {
        let sprite = foodSprites[foodCount++]
        if (!sprite) {
          sprite = new Sprite()
          sprite.anchor.set(0.5)
          nutrients.addChild(sprite)
          foodSprites.push(sprite)
        }
        sprite.visible = true
        const gold = e.kind === 'food' && e.eventId !== undefined
        const pickup = e.kind === 'food' ? e.pickup : undefined
        sprite.texture = pickup
          ? lights.pickups.get(pickup)!
          : gold
            ? lights.gold
            : e.kind === 'food'
              ? lights.food
              : lights.pellet
        sprite.tint =
          gold || pickup
            ? 0xffffff
            : e.kind === 'food'
              ? foodColors[e.id % foodColors.length]!
              : 0xffc36b
        sprite.setSize(e.radius * (pickup ? 3.3 : e.kind === 'food' ? 4.7 : 3.4))
        sprite.position.set(px, py)
      } else {
        const own = e.kind === 'cell' && e.owner === session.world.player.id
        const player = own
          ? session.world.player
          : e.kind === 'cell'
            ? arena.players.get(e.owner)
            : undefined
        const abilityTick = own ? session.presentationTick(e) : arena.tick
        if (!own && isHidden(player, arena.tick)) continue
        const kind =
          e.kind === 'hazard'
            ? 'phage'
            : player?.species
              ? player.species
              : own
                ? 'protoform'
                : 'vesicle'
        let view = views.get(e.id)
        if (view && view.kind !== kind) {
          releaseView(view)
          views.delete(e.id)
          view = undefined
        }
        if (!view) {
          view = acquireView(kind, e.id)
          views.set(e.id, view)
        }
        view.frame = frame
        const vx = e.kind === 'cell' ? e.vx + e.impulseX : 0,
          vy = e.kind === 'cell' ? e.vy + e.impulseY : 0
        view.body.pose(e.radius, vx, vy, seconds, dt, settings.get().quality, settings.reduced)
        // Keep the visible centres of split children and opponents on their collision poses.
        // Their membranes, trails and event particles carry the split animation.
        view.body.node.position.set(px, py)
        // Larger bodies draw over smaller ones, so a cell being absorbed sinks under its attacker.
        if (view.body.node.zIndex !== e.radius) view.body.node.zIndex = e.radius
        const side = e.kind === 'cell' ? arena.teams.get(e.owner) : undefined
        const ability = activeAbility(player, abilityTick)
        const effect = ability?.effect
        const revealed = effect === 'phase' && (player?.revealedUntil ?? 0) > arena.tick
        const fade = effect === 'phase' && !revealed ? 0.32 : 1
        view.body.node.alpha = fade
        // Hazards keep their spiked silhouette. Team edges stay strong, because they carry the side.
        if (e.kind === 'cell')
          drawMembraneEdge(
            overlay,
            px,
            py,
            e.radius,
            zoom,
            side ? teamColor(side) : own ? 0x8fffd8 : 0xd2b8ff,
            fade * (side ? 1 : 0.55),
            settings.get().quality !== 'low',
          )
        if (side) {
          const color = teamColor(side)
          if (!own && side === arena.teams.get(session.world.player.id)) {
            const top = py - e.radius - 8 / zoom
            overlay
              .moveTo(px, top)
              .lineTo(px - 4 / zoom, top - 5 / zoom)
              .lineTo(px + 4 / zoom, top - 5 / zoom)
              .closePath()
              .fill(color)
          }
        }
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
          const { x: dx, y: dy } = dashHeading(e, player, abilityTick)
          const winding = abilityTick < player.abilityStartedAt + ticksFor(ability!.windup)
          if (winding)
            overlay
              .moveTo(px + dx * e.radius, py + dy * e.radius)
              .lineTo(px + dx * (e.radius + 65 / zoom), py + dy * (e.radius + 65 / zoom))
              .stroke({ color: 0xffcb86, width: 2 / zoom, alpha: 0.85 })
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
        // The clan's logo when it has one, else its name. A custom logo draws beside the label.
        const clan = e.kind === 'cell' ? session.clans.get(e.owner) : undefined,
          clanImage = clan?.image ? clanLogos.get(clan.image) : undefined,
          clanGlyph = clan?.logo ? clanLogosById.get(clan.logo)?.glyph : undefined
        const prefix =
          (badge ? badge + ' ' : '') +
          (clan && !clanImage ? (clanGlyph ?? '[' + clan.name + ']') + ' ' : '') +
          (e.kind === 'hazard' ? 'HAZARD  ' : own ? '' : session.isBot(e.owner) ? 'AI  ' : '')
        // Opponents' mass shows only with a scout pass, with their cell limit when the host sent it.
        const limit = e.kind === 'cell' && !own ? session.limits.get(e.owner) : undefined
        view.label.set(
          prefix,
          own || e.kind !== 'cell' || session.seesMass ? Math.round(e.mass) : null,
          own ? 0xaeffe4 : kind === 'phage' ? 0xffc893 : 0xdfc5ff,
          limit === undefined ? '' : ' / ' + limit,
        )
        view.label.node.scale.set(1 / zoom)
        view.label.node.position.set(px, py - e.radius - 8 / zoom)
        view.marks.setLogo(
          clanImage,
          px - view.label.node.width / 2 - 3 / zoom,
          py - e.radius - 6 / zoom,
          zoom,
        )
        if (e.kind === 'cell') {
          view.marks.setName(session.plainName(e.owner), px, py, e.radius, zoom, fade)
          const shown = session.reactionOf(e.owner)
          view.marks.setReaction(
            shown && reactionEntry(shown.reaction)?.glyph,
            px,
            py - e.radius - 26 / zoom,
            zoom,
            shown ? (performance.now() - shown.shownAt) / 1000 : 0,
            shown ? (shown.until - arena.tick) / simulationConfig.ticksPerSecond : 0,
            settings.reduced,
          )
        } else view.marks.hide()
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
        releaseView(m.view)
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
    for (let i = foodCount; i < shownFood; i++) foodSprites[i]!.visible = false
    shownFood = foodCount
    if (foodSprites.length > foodCount + 96) foodSprites.pop()!.destroy()
    for (const [id, view] of views)
      if (view.frame !== frame) {
        views.delete(id)
        releaseView(view)
      }
    session.visibleEntities = foodCount + views.size
    if (app.canvas.hasAttribute('data-profile')) {
      const target = Number(app.canvas.dataset.profileRival)
      const membranes =
        target > 0
          ? [...session.displayCells()]
              .map((c) => c.id)
              .concat(target)
              .flatMap((id) => {
                const view = views.get(id)
                return view?.frame === frame ? [{ id, ...view.body.membranePose() }] : []
              })
          : undefined
      app.canvas.dispatchEvent(
        new CustomEvent('arena-profile', {
          bubbles: true,
          detail: {
            entities: arena.entities.size,
            drawn: session.visibleEntities,
            ...(membranes ? { membranes } : {}),
            created,
            reused,
            particles: fx.live,
            pool: fx.node.children.length,
          },
        }),
      )
    }
  })
}
