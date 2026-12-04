import { networkConfig as net, simulationConfig } from '@mutant-io/game-config'
import {
  moveWithinWalls,
  pelletImpact,
  pushHazard,
  SpatialHash,
  stepHazard,
  stepPellet,
  ticksFor,
  WorldEvents,
  type Arena,
  type Entity,
  type Hazard,
  type Pellet,
  type Point,
} from '@mutant-io/simulation'

interface Flight {
  origin: Pellet
  pose: Pellet
  launchStep: number
  sampleStep: number
  /** Host tick minus local step. The launch tick includes the first movement step. */
  host?: { id: number; tickOffset: number }
  hit?: number
}
interface HazardPose {
  pose: Hazard
  sampleStep: number
  driven: boolean
}

/** The firing client's draw-only scene. Snapshots replay to the age of each shot, even when inputs are idle. */
export class EjectionPrediction {
  private readonly flights = new Map<number, Flight>()
  private readonly confirmed = new Map<number, Flight>()
  private readonly hazards = new Map<number, HazardPose>()
  private readonly index: SpatialHash<Entity>
  /** Keep advancing a confirmed push on its original clock until the hazard settles. */
  private readonly pushes = new Map<number, { tickOffset: number; restingSince?: number }>()
  private readonly offsets = new Map<number, Point>()
  private readonly events: WorldEvents
  private readonly turns: Point[] = []
  private step = 0
  private alpha = 0
  constructor(private readonly arena: Arena) {
    this.index = new SpatialHash<Entity>(arena.size)
    this.events = new WorldEvents(0, 'off', arena.size)
  }

  launch(origin: Pellet) {
    if (!this.flights.size && !this.pushes.size)
      this.seedHazards(this.step, this.arena.tick, new Map())
    this.flights.set(origin.id, {
      origin,
      pose: { ...origin },
      launchStep: this.step,
      sampleStep: this.step,
    })
  }

  confirm(id: number, hostId: number, birth: number) {
    const flight = this.flights.get(id)
    if (!flight) return
    flight.host = { id: hostId, tickOffset: birth - flight.launchStep - 1 }
    this.confirmed.set(hostId, flight)
  }

  cancel(id: number) {
    const shot = this.flights.get(id)
    if (!shot) return
    this.flights.delete(id)
    if (shot.host) this.confirmed.delete(shot.host.id)
    this.offsets.delete(id)
    this.events.forget(id)
  }

  clear() {
    for (const id of this.flights.keys()) this.cancel(id)
    this.pushes.clear()
    this.hazards.clear()
    this.index.clear()
    this.offsets.clear()
  }

  previews() {
    const out: Pellet[] = []
    for (const f of this.flights.values()) if (!f.host && f.hit === undefined) out.push(f.pose)
    return out
  }

  hidden(id: number) {
    return this.confirmed.get(id)?.hit !== undefined
  }

  private sample(pose: Pellet | Hazard): Point {
    const at = { x: pose.x, y: pose.y, radius: pose.radius }
    const dt = this.alpha / simulationConfig.ticksPerSecond
    moveWithinWalls(at, pose.vx * dt, pose.vy * dt, undefined, this.arena.size)
    const offset = this.offsets.get(pose.id)
    return { x: at.x + (offset?.x ?? 0), y: at.y + (offset?.y ?? 0) }
  }

  position(body: Pellet | Hazard) {
    if (body.kind === 'pellet') {
      const f = this.flights.get(body.id) ?? this.confirmed.get(body.id)
      if (f) return this.sample(f.pose)
    } else {
      const h = this.hazards.get(body.id)
      if (h?.driven) return this.sample(h.pose)
    }
  }

  /** A tracked body can enter the viewport or contact range before its spatial-index entry does. */
  displacedIn(left: number, top: number, right: number, bottom: number) {
    const extra: Entity[] = []
    const inside = (point: Point, radius: number) =>
      point.x + radius >= left &&
      point.x - radius <= right &&
      point.y + radius >= top &&
      point.y - radius <= bottom
    const add = (id: number, pose: Pellet | Hazard) => {
      const raw = this.arena.entities.get(id)
      if (raw && !inside(raw, raw.radius) && inside(this.sample(pose), pose.radius)) extra.push(raw)
    }
    for (const [id, f] of this.confirmed) if (f.hit === undefined) add(id, f.pose)
    for (const [id, h] of this.hazards) if (h.driven) add(id, h.pose)
    return extra
  }

  private seedHazards(first: number, hostTick: number, hitAt: Map<number, number>) {
    this.index.clear()
    this.hazards.clear()
    for (const hazard of this.arena.hazards) {
      const push = this.pushes.get(hazard.id)
      const sampleStep = push ? hostTick - push.tickOffset : (hitAt.get(hazard.id) ?? first)
      const pose = { ...hazard }
      this.hazards.set(pose.id, {
        pose,
        sampleStep: Math.max(first, Math.min(this.step, sampleStep)),
        driven: !!push,
      })
      this.index.update(pose)
    }
  }

  /** Rewind to the host sample and advance to the same local age. A newer sample also
   * withdraws a missed impact, a pickup by another player or a hazard that left interest. */
  reconcile(tick: number) {
    if (!this.flights.size && !this.pushes.size && !this.hazards.size) return
    const previous = new Map<number, Point>()
    const hitAt = new Map<number, number>()
    let first = this.step
    for (const [id, h] of this.hazards) if (h.driven) previous.set(id, this.sample(h.pose))
    for (const f of this.flights.values()) {
      previous.set(f.origin.id, this.sample(f.pose))
      if (f.host) {
        const host = this.arena.entities.get(f.host.id)
        if (host?.kind !== 'pellet') {
          const hazard = f.hit === undefined ? undefined : this.arena.entities.get(f.hit)
          if (hazard?.kind === 'hazard' && (hazard.vx || hazard.vy))
            this.pushes.set(hazard.id, { tickOffset: f.host.tickOffset })
          this.cancel(f.origin.id)
          continue
        }
        f.sampleStep = Math.max(
          this.step - net.maxPredictionHistory,
          Math.min(this.step, tick - f.host.tickOffset),
        )
        // Preserve the local ID across the receipt so presentation has one continuous track.
        f.pose = { ...host, id: f.origin.id }
      } else {
        f.sampleStep = Math.max(f.launchStep, this.step - ticksFor(net.interactionTimeoutSeconds))
        f.pose = { ...f.origin }
      }
      if (f.hit !== undefined) hitAt.set(f.hit, f.sampleStep)
      first = Math.min(first, f.sampleStep)
      delete f.hit
    }
    for (const [id, push] of this.pushes) {
      const h = this.arena.entities.get(id)
      if (h?.kind !== 'hazard') {
        this.pushes.delete(id)
        continue
      }
      if (h.vx || h.vy) delete push.restingSince
      else if (tick - (push.restingSince ??= tick) > net.maxSnapshots) {
        this.pushes.delete(id)
        continue
      }
      first = Math.min(
        first,
        Math.max(this.step - net.maxPredictionHistory, tick - push.tickOffset),
      )
    }
    this.offsets.clear()
    if (!this.flights.size && !this.pushes.size) {
      this.hazards.clear()
      this.index.clear()
      return
    }
    this.seedHazards(first, tick, hitAt)
    this.events.state = this.arena.worldEvents.state
    for (let t = first + 1; t <= this.step; t++) this.advance(t)
    for (const [id, before] of previous) {
      const f = this.flights.get(id),
        h = this.hazards.get(id)
      const pose = f?.pose ?? (h?.driven ? h.pose : undefined)
      if (!pose) continue
      const after = this.sample(pose)
      const x = before.x - after.x,
        y = before.y - after.y
      const distance = Math.hypot(x, y)
      if (distance > 0.01 && distance < net.snapDistance) this.offsets.set(id, { x, y })
    }
  }

  private advance(t: number) {
    for (const h of this.hazards.values()) {
      if (t <= h.sampleStep || (!h.pose.vx && !h.pose.vy)) continue
      stepHazard(h.pose, this.arena.size)
      this.index.update(h.pose)
    }
    for (const f of this.flights.values()) {
      if (t <= f.sampleStep || f.hit !== undefined) continue
      stepPellet(f.pose, this.turns, this.events)
      const hit = pelletImpact(f.pose, this.turns, this.index)
      if (!hit) continue
      f.hit = hit.hazard.id
      this.hazards.get(f.hit)!.driven = true
      pushHazard(hit.hazard, hit.dx, hit.dy)
    }
  }

  stepPrediction() {
    this.alpha = 0
    this.events.state = this.arena.worldEvents.state
    this.advance(++this.step)
  }
  present(ms: number, alpha: number) {
    this.alpha = alpha
    const decay = Math.exp(-ms / net.correctionMs)
    for (const [id, offset] of this.offsets) {
      offset.x *= decay
      offset.y *= decay
      if (Math.abs(offset.x) + Math.abs(offset.y) < 0.01) this.offsets.delete(id)
    }
  }
}
