export const worldEventKinds = [
  'golden-rain',
  'black-hole',
  'treasure-zone',
  'world-boss',
  'portals',
  'king-arena',
] as const
export type WorldEventKind = (typeof worldEventKinds)[number]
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
  'treasure-zone': {
    name: 'Treasure Vault',
    radius: 440,
    duration: 36,
    waveSeconds: 5,
    waveCount: 5,
    maxLive: 16,
    maxSpawned: 36,
    lifetime: 12,
    quota: 3,
  },
  'world-boss': {
    name: 'The Broodheart',
    radius: 400,
    duration: 55,
    coreRadius: 105,
    health: 12,
    minHits: 2,
    pulseSeconds: 5,
    pulseImpulse: 220,
  },
  portals: { name: 'Twin Gates', radius: 100, duration: 35, span: 2100, transitCooldown: 7 },
  'king-arena': { name: 'Crown Circle', radius: 330, duration: 45, captureSeconds: 8 },
} as const
export const objectiveHints: Record<WorldEventKind, string> = {
  'golden-rain':
    'Collect gold for ' + worldEventRules['golden-rain'].foodMultiplier + '× food mass.',
  'black-hole': 'Move out of the inner ring to avoid mass loss.',
  'treasure-zone':
    'Collect ' + worldEventRules['treasure-zone'].quota + ' caches inside the vault.',
  'world-boss': 'Eject pellets at the core. Leave the ring before each pulse.',
  portals: 'Enter either gate to cross the arena. Occupied exits block transit.',
  'king-arena':
    'Hold the circle alone for ' +
    worldEventRules['king-arena'].captureSeconds +
    ' consecutive seconds.',
}
export const objectiveColors: Record<WorldEventKind, number> = {
  'golden-rain': 0xffc552,
  'black-hole': 0xd5a3ff,
  'treasure-zone': 0xf1bf68,
  'world-boss': 0xff805c,
  portals: 0x74dded,
  'king-arena': 0xbfe477,
}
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
  return typeof value === 'string' && Object.hasOwn(worldEventRules, value)
}
