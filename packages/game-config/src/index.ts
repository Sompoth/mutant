export * from './progression.js'
export * from './field.js'

export * from './evolution.js'
export * from './counter-tools.js'
export * from './world-events.js'

/** The server and local simulation advance at the same fixed tick rate. */
export const simulationConfig = Object.freeze({ ticksPerSecond: 30 })

/** Distances are world units, speeds are units/second and timers are seconds. */
export const arenaConfig = Object.freeze({
  size: 12_000,
  bucketSize: 160,
  defaultSeed: 1701,
  foodTarget: 6400,
  foodPerTick: 8,
  foodMass: 2,
  foodRadius: 4,
  hazardCount: 64,
  dummyCount: 52,
  startMass: 40,
  radiusPerSqrtMass: 4.8,
  consumeRatio: 1.25,
  consumeDepth: 0.35,
  speedAtStartMass: 235,
  speedMassExponent: 0.22,
  acceleration: 1050,
  braking: 1450,
  targetDeadZone: 10,
  cohesionPerSecond: 1.8,
  separationPerSecond: 9,
  metabolicFloor: 10,
  metabolicRatePerSecond: 0.002,
  apexMassThreshold: 1200,
  apexSurplusDecayPerSecond: 0.0015,
  decayAboveMass: 240,
  decayPerSecond: 0.004,
  maxCells: 16,
  minSplitMass: 32,
  splitImpulse: 430,
  splitCooldown: 0.27,
  actionBufferSeconds: 0.5,
  maxBufferedActions: 3,
  impulseDrag: 3.2,
  mergeBase: 10,
  mergePerSqrtMass: 0.28,
  mergeOverlap: 0.48,
  ejectMass: 4,
  ejectMinRemaining: 10,
  ejectCooldown: 0.14,
  ejectImpulse: 740,
  ejectDrag: 1.9,
  ejectClearance: 5,
  ejectOwnerGrace: 1.15,
  ejectLifetime: 32,
  hazardRadius: 34,
  hazardMinMass: 64,
  hazardPieces: 4,
  hazardMass: 20,
  hazardPush: 420,
  hazardMaxSpeed: 680,
  hazardDrag: 1.2,
  hazardRelocationDistance: 600,
  spawnClearance: 130,
  respawnMinDistance: 2400,
  spawnAttempts: 32,
  maxCatchUpTicks: 5,
})

// A reliable stream can deliver the client's entire unacknowledged window in one burst.
// Retaining its intervening steps preserves host cooldown spacing between action edges.
const inputWindowTicks = 48

export const networkConfig = Object.freeze({
  snapshotHz: 20,
  capacity: 50,
  graceSeconds: 12,
  reconnectRetryMs: 650,
  protectionSeconds: 3,
  interestRadius: 1400,
  maxInterestRadius: 3500,
  nearSpawnRange: 540,
  maxInputRate: 66,
  maxInputQueue: inputWindowTicks,
  signalCooldownSeconds: 3,
  signalDisplaySeconds: 4,
  maxVisibleSignals: 3,
  inputTimeoutSeconds: 0.75,
  maxPredictionHistory: inputWindowTicks,
  interpolationMs: 85,
  interpolationMinMs: 55,
  interpolationMaxMs: 240,
  jitterMultiplier: 2.5,
  extrapolationMs: 75,
  correctionMs: 90,
  snapDistance: 140,
  inputBatchTicks: 3,
  maxBlockedMs: 3000,
  socketHighWaterBytes: 64 * 1024,
  socketHardLimitBytes: 1024 * 1024,
  maxSnapshots: 16,
  standingsMs: 500,
  pingMs: 1000,
  maxInboundBytes: 2048,
  maxEventsPerFrame: 128,
  /** Longest rival rewind the host applies to a lagging attacker's absorption check, in ms. */
  lagCompensationMs: 0,
  /** Upper bound accepted from server configuration for the rewind window, in ms. */
  maxLagCompensationMs: 250,
  /** Unconfirmed local interaction predictions kept at once. */
  maxPendingInteractions: 64,
  /** Extra simulated ticks a position-dependent prediction waits for confirmation, in seconds. */
  interactionGraceSeconds: 0.3,
  /** Wall-clock limit for an unconfirmed prediction during a stalled stream, in seconds. */
  interactionTimeoutSeconds: 3,
})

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

/** Counts for a full-size arena, scaled with its nutrient population. */
export const arenaPickupConfig = Object.freeze({ abilities: 64, counters: 64, radius: 14 })
export type ArenaPickup =
  | import('./evolution.js').Species
  | import('./counter-tools.js').CounterTool
