import {
  survivalRules as rules,
  simulationConfig,
  speciesChoices,
  counterToolIds,
  type SurvivalSchedule,
} from '@mutant-io/game-config'
import type { Arena } from './arena.js'
import type { Point } from './entities.js'
import { ticksFor } from './fixed-step.js'

export function survivalZone(size: number, tick: number, phases: SurvivalSchedule) {
  const t = Math.max(0, tick) / simulationConfig.ticksPerSecond
  let phase = 0,
    start = 0
  while (phase < phases.length - 1 && t >= start + phases[phase]!) {
    start += phases[phase]!
    phase++
  }
  const end = start + phases[phase]!,
    fraction = Math.min(1, (t - start) / phases[phase]!)
  const c = size / 2
  const middle = size * rules.middleRadius,
    inner = size * rules.innerRadius,
    outer = size * rules.outerRadius
  const finalX = c + size * rules.finalOffset
  const from = phase <= 2 ? outer : phase <= 4 ? middle : inner
  const to = phase <= 1 ? outer : phase <= 3 ? middle : phase === 4 ? inner : 0
  const closing = phase === 5 ? Math.min(1, fraction / (1 - rules.finalStormFraction)) : fraction
  const x = phase === 4 ? c + (finalX - c) * fraction : phase === 5 ? finalX : c
  const shrinking = phase === 2 || phase >= 4
  const targetRadius = phase <= 2 ? middle : phase <= 4 ? inner : 0
  const remaining = Math.max(0, end - t)
  const untilContraction = phase === 0 ? remaining + phases[1] : remaining
  return {
    phase,
    x,
    y: c,
    radius: from + (to - from) * closing,
    stormTicksLeft:
      phase === 5 && closing === 1
        ? Math.max(1, Math.round((end - t) * simulationConfig.ticksPerSecond) + 1)
        : null,
    nextX: phase <= 2 ? c : finalX,
    nextY: c,
    nextRadius: targetRadius,
    shrinking,
    secondsToChange:
      phase === 5 && closing < 1
        ? Math.max(0, start + phases[5] * (1 - rules.finalStormFraction) - t)
        : shrinking
          ? remaining
          : untilContraction,
    warning: !shrinking && untilContraction <= rules.warningSeconds,
    phaseSecondsLeft: remaining,
  }
}
export type SurvivalZone = ReturnType<typeof survivalZone>
export function survivalDrain(cell: Point & { mass: number }, zone: SurvivalZone) {
  if (zone.radius > 0 && (cell.x - zone.x) ** 2 + (cell.y - zone.y) ** 2 <= zone.radius ** 2)
    return 0
  const pressure =
    Math.max(
      rules.minimumDrainPerSecond,
      cell.mass * (zone.phase === 5 ? rules.finalDrainFraction : rules.drainFraction),
    ) / simulationConfig.ticksPerSecond
  return Math.min(
    cell.mass,
    Math.max(pressure, zone.stormTicksLeft ? cell.mass / zone.stormTicksLeft : 0),
  )
}
function polar(size: number, sector: number, count: number, radius: number, turn = 0): Point {
  const angle = (2 * Math.PI * (sector + turn)) / count
  return { x: size * (0.5 + radius * Math.cos(angle)), y: size * (0.5 + radius * Math.sin(angle)) }
}
export const survivalSpawn = (size: number, sector: number, players: number) =>
  polar(size, sector, players, rules.spawnRadius)
/** Draw a free sector without replacement so arrival order cannot select the closest route to the last circle. */
export function survivalSeatSector(arena: Arena, occupied: ReadonlySet<number | undefined>) {
  const free = Array.from({ length: arena.mode.maxPlayers }, (_, sector) => sector).filter(
    (sector) => !occupied.has(sector),
  )
  return free.length ? free[Math.floor(arena.random() * free.length)] : undefined
}
export function survivalFoodRing(arena: Arena, outer: number = rules.outerFoodRadius) {
  const count = arena.mode.maxPlayers,
    radius =
      Math.min(outer, rules.outerFoodRadius) *
      Math.sqrt(rules.foodInnerAreaFraction + (1 - rules.foodInnerAreaFraction) * arena.random()),
    turn = arena.random()
  for (let i = 0; i < count; i++) arena.addFood(polar(arena.size, i, count, radius, turn))
}
export function seedSurvivalField(arena: Arena) {
  const n = arena.mode.maxPlayers
  for (let i = 0; i < n; i++) {
    for (
      let j = 0;
      j < Math.min(rules.startingFoodPerSector, Math.floor(arena.foodTarget / n));
      j++
    )
      arena.addFood(
        polar(
          arena.size,
          i,
          n,
          rules.spawnRadius - (j + 1) * rules.trailSpacing,
          ((j % 3) - 1) * 0.022,
        ),
      )
    arena.addHazard(polar(arena.size, i, n, rules.outerHazardRadius, 0.5))
    arena.addHazard(polar(arena.size, i, n, rules.innerHazardRadius))
  }
  while (arena.foodCount + n <= arena.foodTarget) survivalFoodRing(arena)
  const ability = speciesChoices[Math.floor(arena.random() * speciesChoices.length)]!
  const counter = counterToolIds[Math.floor(arena.random() * counterToolIds.length)]!
  for (let i = 0; i < n; i++) {
    arena.addPickup(polar(arena.size, i, n, rules.pickupRadius, 0.2), ability)
    arena.addPickup(polar(arena.size, i, n, rules.pickupRadius, -0.2), counter)
  }
}
/** The same temporary supply opens on every radial approach. The normal food and expiry ledger owns its mass. */
export class SurvivalSupplies {
  private phase = -1
  private expires = 0
  private drops: number[] = []
  step(arena: Arena, zone: SurvivalZone) {
    if (this.drops.length && arena.tick >= this.expires) this.clear(arena)
    if (this.phase === zone.phase) return
    this.phase = zone.phase
    if (zone.phase !== 1 && zone.phase !== 3) return
    this.clear(arena)
    this.expires = arena.tick + ticksFor(rules.supplyLifetimeSeconds)
    const radius = zone.phase === 1 ? rules.explorationSupplyRadius : rules.midgameSupplyRadius
    for (let i = 0; i < arena.mode.maxPlayers; i++)
      for (let j = 0; j < rules.supplyFoodPerSector; j++)
        this.drops.push(
          arena.addFood(
            polar(arena.size, i, arena.mode.maxPlayers, radius + j * rules.trailSpacing, 0.5),
            -1,
          ).id,
        )
  }
  clear(arena: Arena) {
    for (const id of this.drops) arena.expireEventFood(id)
    this.drops.length = 0
  }
}
