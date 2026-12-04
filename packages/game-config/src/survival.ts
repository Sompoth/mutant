export const survivalPhaseNames = [
  'Early growth',
  'Exploration',
  'First arena contraction',
  'Midgame competition',
  'Final arena contraction',
  'Final confrontation',
] as const
export type SurvivalSchedule = readonly [number, number, number, number, number, number]
export const survivalRules = Object.freeze({
  minimumPlayers: 8,
  maximumPlayers: 16,
  defaultPlayers: 8,
  phaseSeconds: Object.freeze([45, 45, 45, 55, 50, 60] as const),
  finalStormFraction: 1 / 3,
  hostOverrunSeconds: 10,
  outerRadius: 0.48,
  middleRadius: 0.3,
  innerRadius: 0.075,
  finalOffset: 0.032,
  spawnRadius: 0.385,
  warningSeconds: 15,
  recapDelaySeconds: 15,
  drainFraction: 0.055,
  finalDrainFraction: 0.14,
  minimumDrainPerSecond: 1.4,
  supplyLifetimeSeconds: 14,
  supplyFoodPerSector: 5,
  startingFoodPerSector: 12,
  // Resource ring radii and radial spacing are fractions of the square arena's side.
  outerFoodRadius: 0.44,
  foodInnerAreaFraction: 0.035,
  trailSpacing: 0.003,
  outerHazardRadius: 0.245,
  innerHazardRadius: 0.15,
  pickupRadius: 0.3,
  explorationSupplyRadius: 0.27,
  midgameSupplyRadius: 0.16,
  scheduleLimitSeconds: 900,
  dailyPlacementXp: 25,
  rewardMinimumSeconds: 60,
})
export function survivalSchedule(values: readonly number[]): SurvivalSchedule {
  if (
    values.length !== 6 ||
    values.some((n) => !Number.isInteger(n) || n < 1 || n > survivalRules.scheduleLimitSeconds)
  )
    throw Error('Survival requires six positive phase lengths in seconds.')
  const [a, b, c, d, e, f] = values
  return Object.freeze([a!, b!, c!, d!, e!, f!])
}
