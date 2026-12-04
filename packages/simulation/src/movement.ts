import { arenaConfig as rules, evolutionConfig, speciesRules } from '@mutant-io/game-config'
import { moveWithinWalls } from './walls.js'
import { activeAbility, activeForm } from './evolution.js'
import { confine, type Cell, type Player, type Point, type Steering } from './entities.js'
import { stepSeconds as dt, ticksFor } from './fixed-step.js'

const speedAtUnitMass = rules.speedAtStartMass * rules.startMass ** rules.speedMassExponent

export function mergeReadyAt(mass: number, player: Player, tick: number) {
  return (
    tick +
    ticksFor(
      (rules.mergeBase + Math.sqrt(mass) * rules.mergePerSqrtMass) *
        (activeForm(player, tick)?.mergeTime ?? 1),
    )
  )
}
export function splitLaunch(parent: Cell, angle: number, impulse: number) {
  const dx = Math.cos(angle),
    dy = Math.sin(angle)
  return {
    x: parent.x + dx * parent.radius,
    y: parent.y + dy * parent.radius,
    birthX: parent.x,
    birthY: parent.y,
    vx: parent.vx,
    vy: parent.vy,
    impulseX: dx * impulse,
    impulseY: dy * impulse,
  }
}
export function movementSpeed(mass: number, player?: Player, tick = 0) {
  return (
    ((activeForm(player, tick)?.speed ?? 1) * speedAtUnitMass) / mass ** rules.speedMassExponent
  )
}

export function aimVector(input: Steering, origin: Point): Point {
  if (input.mode === 'idle' || !Number.isFinite(input.x) || !Number.isFinite(input.y))
    return { x: 0, y: 0 }
  const targeted = input.mode === 'target'
  const x = targeted ? input.x - origin.x : input.x
  const y = targeted ? input.y - origin.y : input.y
  const length = Math.hypot(x, y)
  if (!Number.isFinite(length) || length === 0 || (targeted && length <= rules.targetDeadZone))
    return { x: 0, y: 0 }
  const divisor = targeted ? length : Math.max(1, length)
  return { x: x / divisor, y: y / divisor }
}

/** Each split cell carries its own reflected dash heading in its velocity after windup. */
export function dashHeading(cell: Cell, player: Player, tick: number): Point {
  const speed = Math.hypot(cell.vx, cell.vy)
  if (
    !speed ||
    tick <
      player.abilityStartedAt +
        ticksFor(speciesRules[player.fieldSpecies ?? player.species ?? 'predator'].ability.windup)
  )
    return player.abilityAim
  return { x: cell.vx / speed, y: cell.vy / speed }
}

export function moveCell(
  cell: Cell,
  input: Steering,
  center: Point,
  player?: Player,
  tick = 0,
  turns?: Point[],
  size: number = rules.size,
) {
  const ability = activeAbility(player, tick)
  const speed = movementSpeed(cell.mass, player, tick)
  if (
    player &&
    ability?.effect === 'dash' &&
    tick < player.abilityUntil &&
    tick >= player.abilityStartedAt + ticksFor(ability.windup)
  ) {
    const stride = Math.min(
      evolutionConfig.dashSpeed * dt,
      cell.radius * evolutionConfig.dashStepRadiusFraction,
    )
    const aim = dashHeading(cell, player, tick - 1)
    const bounce = moveWithinWalls(cell, aim.x * stride, aim.y * stride, turns, size)
    cell.vx = aim.x * speed * bounce.x
    cell.vy = aim.y * speed * bounce.y
    cell.impulseX = cell.impulseY = 0
    return bounce
  }
  const aim = aimVector(input, cell)
  let desiredX = aim.x * speed,
    desiredY = aim.y * speed
  if (input.mode === 'target' && (aim.x || aim.y)) {
    const distance = Math.max(
      0,
      Math.hypot(input.x - cell.x, input.y - cell.y) - rules.targetDeadZone,
    )
    const approach = Math.min(speed, Math.sqrt(2 * rules.braking * distance), distance / dt)
    desiredX = aim.x * approach
    desiredY = aim.y * approach
  } else {
    // Siblings return to their shared center even after directional input stops.
    desiredX += (center.x - cell.x) * rules.cohesionPerSecond
    desiredY += (center.y - cell.y) * rules.cohesionPerSecond
  }
  const limit = Math.max(1, Math.hypot(desiredX, desiredY) / speed)
  const dx = desiredX / limit - cell.vx,
    dy = desiredY / limit - cell.vy
  const acceleration = aim.x || aim.y ? rules.acceleration : rules.braking
  const factor = Math.min(1, (acceleration * dt) / (Math.hypot(dx, dy) || 1))
  cell.vx += dx * factor
  cell.vy += dy * factor
  const bounce = moveWithinWalls(
    cell,
    (cell.vx + cell.impulseX) * dt,
    (cell.vy + cell.impulseY) * dt,
    turns,
    size,
  )
  const drag = Math.exp(-rules.impulseDrag * dt)
  cell.vx *= bounce.x
  cell.vy *= bounce.y
  cell.impulseX *= drag * bounce.x
  cell.impulseY *= drag * bounce.y
  return bounce
}

/** Soft separation for a pair that is still on its merge cooldown. */
export function separateSiblings(
  a: Cell,
  b: Cell,
  dx: number,
  dy: number,
  distance: number,
  size: number = rules.size,
) {
  const fraction = b.mass / (a.mass + b.mass)
  const separation = (a.radius + b.radius - distance) * Math.min(1, rules.separationPerSecond * dt)
  const sx = distance ? dx / distance : 1,
    sy = distance ? dy / distance : 0
  a.x -= sx * separation * fraction
  a.y -= sy * separation * fraction
  b.x += sx * separation * (1 - fraction)
  b.y += sy * separation * (1 - fraction)
  confine(a, size)
  confine(b, size)
}
export function updateAim(player: Player, steering: Steering, center: Point) {
  const aim = aimVector(steering, center)
  const length = Math.hypot(aim.x, aim.y)
  if (length > 0) player.aim = { x: aim.x / length, y: aim.y / length }
}
