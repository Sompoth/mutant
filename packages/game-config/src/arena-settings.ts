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
  /** Seconds between two emoji reactions from one owner. */
  reactionCooldownSeconds: 1,
  /** Seconds an emoji reaction stays above its owner's cells. */
  reactionDisplaySeconds: 3,
  inputTimeoutSeconds: 0.75,
  maxPredictionHistory: inputWindowTicks,
  /**
   * Remote playout delay, in ms. The floor covers the arrival jitter of a link up to about
   * 300 ms RTT, so every player from a fast link up to that one sees others move with the same
   * delay. Only a worse link raises it, up to `interpolationMaxMs`.
   */
  interpolationMs: 140,
  interpolationMinMs: 140,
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
  /**
   * Longest rival rewind the host applies to an attacker's absorption check, in ms. Covers a
   * round trip of about 500 ms plus the interpolation buffer and input batching. At 350 ms RTT
   * the attacker's view already trails the host by 550–700 ms, so 600 ms refused real covers.
   */
  lagCompensationMs: 1000,
  /** Upper bound accepted from server configuration for the rewind window, in ms. */
  maxLagCompensationMs: 1000,
  /**
   * How far back the host may take the attacker's own pose when it judges a viewed cover, in
   * ms. A late input makes the host repeat the previous steering, so the host's attacker can run
   * a few ticks ahead of the pose the attacker's screen predicted.
   */
  attackerPoseToleranceMs: 200,
  /** Unconfirmed local interaction predictions kept at once. */
  maxPendingInteractions: 64,
  /** Extra simulated ticks a position-dependent prediction waits for confirmation, in seconds. */
  interactionGraceSeconds: 0.3,
  /**
   * The same for a rival absorption, in seconds. The host may confirm a cover a few ticks after
   * the claim, once its own attacker reaches it; a short grace would let it slip out and back in.
   */
  consumeGraceSeconds: 0.5,
  /** Wall-clock limit for an unconfirmed prediction during a stalled stream, in seconds. */
  interactionTimeoutSeconds: 3,
})
