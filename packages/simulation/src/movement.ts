import { arenaConfig as rules, evolutionConfig, speciesRules } from '@mutant-io/game-config'
import { confine, type Cell, type Player, type Point, type Steering } from './entities.js'
import { stepSeconds as dt, ticksFor } from './fixed-step.js'

const speedAtUnitMass = rules.speedAtStartMass * rules.startMass ** rules.speedMassExponent

export function movementSpeed(mass: number, player?: Player) {
  return (
    ((player?.species ? speciesRules[player.species].speed : 1) * speedAtUnitMass) /
    mass ** rules.speedMassExponent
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

export function moveCell(cell: Cell, input: Steering, center: Point, player?: Player, tick = 0) {
  const form = player?.species ? speciesRules[player.species] : undefined
  const speed = movementSpeed(cell.mass, player)
  if (
    player &&
    form?.ability.effect === 'dash' &&
    tick < player.abilityUntil &&
    tick >= player.abilityStartedAt + ticksFor(form.ability.windup)
  ) {
    const stride = Math.min(
      evolutionConfig.dashSpeed * dt,
      cell.radius * evolutionConfig.dashStepRadiusFraction,
    )
    cell.x += player.abilityAim.x * stride
    cell.y += player.abilityAim.y * stride
    cell.vx = player.abilityAim.x * speed
    cell.vy = player.abilityAim.y * speed
    cell.impulseX = cell.impulseY = 0
    confine(cell)
    return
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
  cell.x += (cell.vx + cell.impulseX) * dt
  cell.y += (cell.vy + cell.impulseY) * dt
  const drag = Math.exp(-rules.impulseDrag * dt)
  cell.impulseX *= drag
  cell.impulseY *= drag
  confine(cell)
}

/** Soft separation for a pair that is still on its merge cooldown. */
export function separateSiblings(a: Cell, b: Cell, dx: number, dy: number, distance: number) {
  const fraction = b.mass / (a.mass + b.mass)
  const separation = (a.radius + b.radius - distance) * Math.min(1, rules.separationPerSecond * dt)
  const sx = distance ? dx / distance : 1,
    sy = distance ? dy / distance : 0
  a.x -= sx * separation * fraction
  a.y -= sy * separation * fraction
  b.x += sx * separation * (1 - fraction)
  b.y += sy * separation * (1 - fraction)
  confine(a)
  confine(b)
}
export function updateAim(player: Player, steering: Steering, center: Point) {
  const aim = aimVector(steering, center)
  const length = Math.hypot(aim.x, aim.y)
  if (length > 0) player.aim = { x: aim.x / length, y: aim.y / length }
}
