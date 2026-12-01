export type WorldEventKind = 'golden-rain' | 'black-hole'
/** Radii use arena units, durations use seconds. Pull is integrated after self-propelled movement. */
export const worldEventRules = {
  'golden-rain': {
    name: 'Golden Rain',
    radius: 620,
    duration: 45,
    foodMultiplier: 3,
    waveSeconds: 1,
    waveCount: 4,
    maxLive: 64,
    maxSpawned: 160,
    lifetime: 18,
  },
  'black-hole': {
    name: 'Black Hole',
    radius: 700,
    duration: 30,
    coreRadius: 170,
    // Peak inward acceleration (units/s²), falling linearly to zero at the outer radius.
    acceleration: 160,
    maxPullSpeed: 110,
    escapeSpeedFraction: 0.55,
    coreDrainPerSecond: 0.018,
  },
} as const
export const worldEventConfig = Object.freeze({
  frequentIntervalScale: 0.5,
  minInterval: 180,
  maxInterval: 300,
  announcement: 15,
  ending: 5,
  summary: 6,
  cooldown: 20,
  edgeMargin: 120,
  positionAttempts: 24,
  farmerApproachRange: 2400,
  hunterApproachRange: 1800,
  hunterPatrolRadius: 0.72,
  survivorBuffer: 140,
})
export function isWorldEventKind(value: unknown): value is WorldEventKind {
  return value === 'golden-rain' || value === 'black-hole'
}
