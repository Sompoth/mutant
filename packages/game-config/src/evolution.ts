export const evolutionConfig = Object.freeze({
  distortionRadius: 240,
  dashSpeed: 600,
  dashStepRadiusFraction: 0.5,
})

export type Species = 'predator' | 'titan' | 'phantom'
export type AbilityEffect = 'dash' | 'shield' | 'phase'
interface SpeciesRules {
  name: string
  unlockMass: number
  description: string
  speed: number
  splitImpulse: number
  mergeTime: number
  excessDecay: number
  defenderRatio: number
  ability: {
    name: string
    effect: AbilityEffect
    target: 'aim' | 'self'
    cost: number
    duration: number
    cooldown: number
    windup: number
    cancelsOnAggression: boolean
    blocksDueling: boolean
    intangible: boolean
  }
}
export const speciesRules = {
  predator: {
    name: 'Predator',
    unlockMass: 150,
    description: 'Move faster. Split farther.',
    speed: 1.08,
    splitImpulse: 1.15,
    mergeTime: 1,
    excessDecay: 1.15,
    defenderRatio: 1,
    ability: {
      name: 'Rapid Dash',
      effect: 'dash',
      target: 'aim',
      cost: 6,
      duration: 0.4,
      cooldown: 12,
      windup: 0.1,
      cancelsOnAggression: false,
      blocksDueling: false,
      intangible: false,
    },
  },
  titan: {
    name: 'Titan',
    unlockMass: 300,
    description: 'Armored. Shield blocks absorption.',
    speed: 0.92,
    splitImpulse: 1,
    mergeTime: 1,
    excessDecay: 1,
    defenderRatio: 1.2,
    ability: {
      name: 'Energy Shield',
      effect: 'shield',
      target: 'self',
      cost: 0,
      duration: 2.5,
      cooldown: 20,
      windup: 0,
      cancelsOnAggression: false,
      blocksDueling: true,
      intangible: false,
    },
  },
  phantom: {
    name: 'Phantom',
    unlockMass: 500,
    description: 'Merge sooner. Attacks break stealth.',
    speed: 1.05,
    splitImpulse: 1,
    mergeTime: 0.75,
    excessDecay: 1,
    defenderRatio: 1,
    ability: {
      name: 'Phase Shift',
      effect: 'phase',
      target: 'self',
      cost: 0,
      duration: 3,
      cooldown: 18,
      windup: 0,
      cancelsOnAggression: true,
      blocksDueling: true,
      intangible: true,
    },
  },
} as const satisfies Record<Species, SpeciesRules>

export const speciesChoices = Object.freeze(Object.keys(speciesRules) as Species[])
export const firstUnlockMass = Math.min(...speciesChoices.map((id) => speciesRules[id].unlockMass))
export function isSpecies(value: unknown): value is Species {
  return typeof value === 'string' && Object.hasOwn(speciesRules, value)
}
