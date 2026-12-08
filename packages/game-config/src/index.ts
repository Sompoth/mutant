export * from './progression.js'
export * from './field.js'

export * from './evolution.js'
export * from './counter-tools.js'
export * from './world-events.js'

export * from './arena-settings.js'
export * from './modes.js'
export * from './survival.js'
export * from './ranked.js'
export * from './seasons.js'
export * from './battle-pass.js'
export * from './missions.js'
export * from './shop-catalog.js'
export * from './products.js'
export * from './commerce.js'
export * from './membership.js'
export * from './seasonal-events.js'
export * from './clans.js'
export * from './growth.js'
export * from './packs.js'

/** Server-controlled opponents choose ordinary player inputs at these intervals. */
export const botConfig = Object.freeze({
  targetPopulation: 40,
  defaultDifficulty: 'normal' as const,
  perceptionRadius: 810,
  populationIntervalTicks: 5,
  maxDecisionsPerTick: 8,
  respawnSeconds: 3,
  nearHumanDistance: 590,
  nearHumanLimit: 2,
  retirementRange: 360,
  quietSeconds: 3,
  foragePatchSize: 180,
  patchDensityBonus: 0.16,
  foodDistanceBias: 18,
  preyDistanceBias: 60,
  ordinaryThreatReach: 0.86,
  splitThreatReach: 1.55,
  breakOffHazardUrgency: 1.6,
  reactionJitter: 0.2,
  edgeClearance: 115,
  edgeRecoveryMargin: 74.75,
  escapeTurns: Object.freeze([0, 0.75, -0.75, 1.48, -1.48, 2.15, -2.15]),
  escapeTravelWeight: 0.52,
  escapeClearanceWeight: 0.25,
  escapeDistance: 480,
  hazardClearance: 48,
  hazardLaneMargin: 16.8,
  hazardShotRange: 360,
  hazardAlignment: 0.9,
  attackReach: 170,
  splitSafety: 1.09,
  regroupDistance: 135,
  explorationDistance: 560,
  explorationSeconds: 3,
  targetMemorySeconds: 1.6,
  /**
   * Age of the rival poses a bot perceives, in seconds. A human sees rivals through a network
   * round trip and an interpolation buffer; bots see them as a typical connected player would.
   */
  perceptionDelaySeconds: 0.2,
  maxDebugRows: 6,
})
export const botProfiles = {
  Farmer: {
    pursuit: 0.32,
    caution: 1.08,
    reactionSeconds: 0.42,
    persistence: 1.55,
    aimError: 16,
    splitChance: 0.18,
    hazardTactics: false,
  },
  Survivor: {
    pursuit: 0.65,
    caution: 1.35,
    reactionSeconds: 0.24,
    persistence: 1.15,
    aimError: 10,
    splitChance: 0.22,
    hazardTactics: false,
  },
  Hunter: {
    pursuit: 1.75,
    caution: 0.85,
    reactionSeconds: 0.3,
    persistence: 1.45,
    aimError: 13,
    splitChance: 0.87,
    hazardTactics: false,
  },
  Trickster: {
    pursuit: 1.25,
    caution: 0.95,
    reactionSeconds: 0.34,
    persistence: 1.2,
    aimError: 12,
    splitChance: 0.65,
    hazardTactics: true,
  },
  Opportunist: {
    pursuit: 1.08,
    caution: 1.14,
    reactionSeconds: 0.38,
    persistence: 1.38,
    aimError: 8,
    splitChance: 0.72,
    hazardTactics: true,
  },
} as const
export const botDifficulties = {
  easy: { reaction: 1.55, error: 1.8, split: 0.6 },
  normal: { reaction: 1, error: 1, split: 1 },
  hard: { reaction: 0.74, error: 0.45, split: 1.12 },
} as const
export type BotPersonality = keyof typeof botProfiles
export type BotDifficulty = keyof typeof botDifficulties

/** Local practice layout and developer tools, independent of the arena rules. */
export const sandboxConfig = Object.freeze({
  tutorialFoodCount: 24,
  tutorialRingRadii: 2,
  tutorialMoveDistance: 8,
  tutorialMergeSeconds: 1,
  starterFood: 140,
  starterFoodRange: 540,
  preyMass: 18,
  threatMass: 105,
  preyOffsetX: 220,
  threatOffsetX: -280,
  threatOffsetY: 75,
  hazardOffsetY: -195,
  maxToolMass: 3000,
  toolFoodCount: 12,
  toolSpawnGap: 16,
})

/**
 * Counts for a full-size arena, scaled with its nutrient population. Lowered from 64 each after
 * players found pickups everywhere; they are now an occasional find, not a constant supply.
 */
export const arenaPickupConfig = Object.freeze({ abilities: 16, counters: 16, radius: 14 })
export type ArenaPickup =
  | import('./evolution.js').Species
  | import('./counter-tools.js').CounterTool
