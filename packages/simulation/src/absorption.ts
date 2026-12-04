import { arenaConfig as rules } from '@mutant-io/game-config'
import { largestFittingMass, type Cell, type Entity, type Player, type Point } from './entities.js'
import { absorptionRatio, activeAbility, isPhased } from './evolution.js'

/** Why a contact did not absorb. Listed in the order the host evaluates them. */
export type AbsorptionRejection =
  | 'attacker-phased'
  | 'same-owner'
  | 'attacker-protected'
  | 'target-protected'
  | 'attacker-defending'
  | 'target-defending'
  | 'target-phased'
  | 'mass-ratio'
  | 'owner-grace'
  | 'distance'
  | 'world-fit'

export interface AbsorptionVerdict {
  reason: AbsorptionRejection | undefined
  /** Attacker mass divided by target mass. */
  ratio: number
  /** Minimum ratio for a cell target, including defensive form modifiers. 0 for food and pellets. */
  requiredRatio: number
  /** Center distance in world units. */
  distance: number
  /** Largest center distance that absorbs: attacker radius − target radius × consumeDepth. */
  reach: number
}

export type DuelOwner = Pick<Player, 'species' | 'protectedUntil' | 'abilityUntil'> &
  Partial<Pick<Player, 'fieldSpecies'>>

export type DuelCell = Pick<
  Cell,
  'kind' | 'id' | 'owner' | 'bornAt' | 'x' | 'y' | 'radius' | 'mass'
>

export interface AbsorptionWorld {
  readonly maxCellMass?: number
  readonly tick: number
  readonly players: Pick<ReadonlyMap<number, DuelOwner>, 'get'>
}

/**
 * The single absorption rule for food, pellets and rival cells. Hazards are handled separately.
 * `at` can provide a presentation pose for diagnostics or a predicted nutrient pickup.
 */
export function absorptionVerdict(
  world: AbsorptionWorld,
  cell: DuelCell,
  target: DuelCell | Exclude<Entity, { kind: 'hazard' | 'cell' }>,
  at: Point = target,
  targetRadius: number = target.radius,
  targetMass: number = target.mass,
): AbsorptionVerdict {
  const distance = Math.hypot(cell.x - at.x, cell.y - at.y)
  const reach = cell.radius - targetRadius * rules.consumeDepth
  const ratio = cell.mass / targetMass
  const verdict = (reason: AbsorptionRejection | undefined, requiredRatio = 0) => ({
    reason,
    ratio,
    requiredRatio,
    distance,
    reach,
  })
  const player = world.players.get(cell.owner)
  if (target.kind === 'cell') {
    const rival = world.players.get(target.owner)
    const required = rival ? absorptionRatio(rival, world.tick) : rules.consumeRatio
    if (isPhased(player, world.tick)) return verdict('attacker-phased', required)
    if (target.owner === cell.owner) return verdict('same-owner', required)
    if ((player?.protectedUntil ?? 0) > world.tick) return verdict('attacker-protected', required)
    if ((rival?.protectedUntil ?? 0) > world.tick) return verdict('target-protected', required)
    if (activeAbility(player, world.tick)?.blocksDueling)
      return verdict('attacker-defending', required)
    if (isPhased(rival, world.tick)) return verdict('target-phased', required)
    if (activeAbility(rival, world.tick)?.blocksDueling)
      return verdict('target-defending', required)
    if (cell.mass < targetMass * required) return verdict('mass-ratio', required)
    if (cell.mass + targetMass > (world.maxCellMass ?? largestFittingMass))
      return verdict('world-fit', required)
    if (distance > reach) return verdict('distance', required)
    return verdict(undefined, required)
  }
  if (isPhased(player, world.tick)) return verdict('attacker-phased')
  if (
    target.kind === 'pellet' &&
    target.owner === cell.owner &&
    world.tick < target.edibleByOwnerAt
  )
    return verdict('owner-grace')
  if (distance > reach) return verdict('distance')
  if (cell.mass + targetMass > (world.maxCellMass ?? largestFittingMass))
    return verdict('world-fit')
  return verdict(undefined)
}

/** Whether a cell touching a hazard fractures on it, and how many equal pieces result. */
export function hazardPieces(
  player: Player,
  cell: Cell,
  hazard: Entity,
  tick: number,
  maxCellMass = largestFittingMass,
) {
  if (Math.hypot(cell.x - hazard.x, cell.y - hazard.y) > cell.radius + hazard.radius) return 0
  if (
    isPhased(player, tick) ||
    player.protectedUntil > tick ||
    cell.mass < rules.hazardMinMass ||
    cell.mass + hazard.mass > maxCellMass
  )
    return 0
  return Math.min(rules.hazardPieces, 1 + rules.maxCells - player.cells.size)
}

/**
 * Deterministic launch heading for hazard pieces, so a client can predict the same fracture.
 * Pieces leave along the cell's travel direction, or away from the hazard when the cell is at rest.
 */
export function hazardAngle(cell: Cell, hazard: Point) {
  const vx = cell.vx + cell.impulseX,
    vy = cell.vy + cell.impulseY
  if (Math.hypot(vx, vy) > 1) return Math.atan2(vy, vx)
  return Math.atan2(cell.y - hazard.y, cell.x - hazard.x)
}
