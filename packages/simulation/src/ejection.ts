import { arenaConfig as rules } from '@mutant-io/game-config'
import {
  confine,
  radiusForMass,
  type Entity,
  type Hazard,
  type Pellet,
  type Point,
  type PlayerInput,
} from './entities.js'
import { stepSeconds as dt, ticksFor } from './fixed-step.js'
import type { SpatialHash } from './spatial-hash.js'
import { moveWithinWalls } from './walls.js'
import type { WorldEvents } from './world-events.js'

const pelletDrag = Math.exp(-rules.ejectDrag * dt)
const hazardDrag = Math.exp(-rules.hazardDrag * dt)

export function launchPellet(
  id: number,
  owner: number,
  tick: number,
  cell: Point,
  remainingRadius: number,
  heading: Point,
  input: PlayerInput,
  size: number = rules.size,
): Pellet {
  const target =
    input.ejectTarget ?? (input.steering.mode === 'target' ? input.steering : undefined)
  const dx = target ? target.x - cell.x : 0,
    dy = target ? target.y - cell.y : 0
  const length = Math.hypot(dx, dy)
  const aim = length ? { x: dx / length, y: dy / length } : heading
  const radius = radiusForMass(rules.ejectMass)
  const distance = remainingRadius + radius + rules.ejectClearance
  const x = cell.x + aim.x * distance,
    y = cell.y + aim.y * distance
  const pellet: Pellet = {
    kind: 'pellet',
    id,
    owner,
    x,
    y,
    previousX: x,
    previousY: y,
    radius,
    mass: rules.ejectMass,
    vx: aim.x * rules.ejectImpulse,
    vy: aim.y * rules.ejectImpulse,
    edibleByOwnerAt: tick + ticksFor(rules.ejectOwnerGrace),
    expiresAt: tick + ticksFor(rules.ejectLifetime),
  }
  confine(pellet, size)
  return pellet
}

export function stepHazard(hazard: Hazard, size: number = rules.size) {
  hazard.previousX = hazard.x
  hazard.previousY = hazard.y
  if (!hazard.vx && !hazard.vy) return
  const bounce = moveWithinWalls(hazard, hazard.vx * dt, hazard.vy * dt, undefined, size)
  hazard.vx *= hazardDrag * bounce.x
  hazard.vy *= hazardDrag * bounce.y
  if (Math.hypot(hazard.vx, hazard.vy) < 1) hazard.vx = hazard.vy = 0
}

/** Ordered wall and gravity legs for one simulation tick. */
export function stepPellet(pellet: Pellet, turns: Point[], events: WorldEvents) {
  pellet.previousX = pellet.x
  pellet.previousY = pellet.y
  turns.length = 0
  const bounce = moveWithinWalls(pellet, pellet.vx * dt, pellet.vy * dt, turns, events.size)
  pellet.vx *= pelletDrag * bounce.x
  pellet.vy *= pelletDrag * bounce.y
  if (events.pulling) {
    const before = { x: pellet.x, y: pellet.y }
    events.pullPellet(pellet)
    if (before.x !== pellet.x || before.y !== pellet.y) turns.push(before)
  } else if (pellet.pullSpeed) delete pellet.pullSpeed
  turns.push(pellet)
}

/** Sweep each traveled leg separately so a reflected hit pushes in its incident direction. */
export function pelletImpact(pellet: Pellet, turns: readonly Point[], index: SpatialHash<Entity>) {
  let from: Point = { x: pellet.previousX, y: pellet.previousY }
  for (const to of turns) {
    const hit = index.firstHit(
      from,
      to,
      pellet.radius,
      (body): body is Hazard => body.kind === 'hazard',
    )
    if (hit) return { hazard: hit.body, dx: to.x - from.x, dy: to.y - from.y }
    from = to
  }
}

export function pushHazard(hazard: Hazard, dx: number, dy: number) {
  const length = Math.hypot(dx, dy)
  if (!length) return
  hazard.vx += (dx / length) * rules.hazardPush
  hazard.vy += (dy / length) * rules.hazardPush
  const scale = Math.max(1, Math.hypot(hazard.vx, hazard.vy) / rules.hazardMaxSpeed)
  hazard.vx /= scale
  hazard.vy /= scale
}
