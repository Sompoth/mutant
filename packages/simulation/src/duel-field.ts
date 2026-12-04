import {
  arenaConfig,
  arenaPickupConfig,
  duelConfig,
  speciesChoices,
  counterToolIds,
  type ArenaPickup,
} from '@mutant-io/game-config'
import { teamSpawn } from './team-territory.js'
import type { Arena } from './arena.js'
import { radiusForMass, type Point } from './entities.js'

export function duelSpawn(size: number, right: boolean): Point {
  const left = size * duelConfig.spawnFraction
  return { x: right ? size - left : left, y: size / 2 }
}

/** Both members of a pair come from the same seeded draw and have the same value. */
function pair(arena: Arena, radius: number, add: (point: Point) => void) {
  const size = arena.size,
    mid = size / 2
  const spawns =
    arena.mode.teamSize === 1
      ? [duelSpawn(size, false)]
      : Array.from({ length: arena.mode.teamSize }, (_, i) =>
          teamSpawn(size, 1, 2, i, arena.mode.teamSize),
        )
  const clearance =
    radiusForMass(arena.mode.startingMass) +
    radius +
    (arena.mode.teamSize === 1 ? duelConfig.spawnClearance : arenaConfig.spawnClearance)
  let point: Point = { x: mid - 2 * radius, y: size / 4 }
  for (let n = 0; n < arenaConfig.spawnAttempts; n++) {
    const x = radius + arena.random() * (mid - 2 * radius)
    const y = radius + arena.random() * (size - 2 * radius)
    if (spawns.every((p) => Math.hypot(x - p.x, y - p.y) >= clearance)) {
      point = { x, y }
      break
    }
  }
  add(point)
  add({ x: size - point.x, y: size - point.y })
}

export function duelFood(arena: Arena, count: number) {
  for (let n = 1; n < count; n += 2) pair(arena, arenaConfig.foodRadius, (p) => arena.addFood(p))
}
export function duelPickup(arena: Arena, counters: boolean) {
  const pool: readonly ArenaPickup[] = counters ? counterToolIds : speciesChoices
  const pickup = pool[Math.floor(arena.random() * pool.length)]!
  pair(arena, arenaPickupConfig.radius, (p) => arena.addPickup(p, pickup))
}
export function seedDuelField(arena: Arena) {
  duelFood(arena, arena.foodTarget)
  if (arena.foodTarget % 2) arena.addFood({ x: arena.size / 2, y: arena.size / 2 })
  for (let n = 1; n < arena.mode.hazards; n += 2)
    pair(arena, arenaConfig.hazardRadius, (p) => arena.addHazard(p))
  if (arena.mode.hazards % 2) arena.addHazard({ x: arena.size / 2, y: arena.size / 2 })
  for (let n = 0; n < duelConfig.abilityPairs; n++) duelPickup(arena, false)
  for (let n = 0; n < duelConfig.counterPairs; n++) duelPickup(arena, true)
}
