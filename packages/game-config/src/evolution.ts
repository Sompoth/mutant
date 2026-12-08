export const evolutionConfig = Object.freeze({
  distortionRadius: 240,
  dashSpeed: 600,
  dashStepRadiusFraction: 0.5,
})

export type Species = 'predator' | 'titan' | 'spiky' | 'phantom'
export type AbilityEffect = 'dash' | 'shield' | 'spikes' | 'phase'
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
    charges: number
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
    description: 'Surge forward along your aim.',
    speed: 1.08,
    splitImpulse: 1.15,
    mergeTime: 1,
    excessDecay: 1.15,
    defenderRatio: 1,
    ability: {
      name: 'Rapid Dash',
      effect: 'dash',
      target: 'aim',
      cost: 12,
      charges: 3,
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
    description: 'Block cell absorption in both directions.',
    speed: 0.92,
    splitImpulse: 1,
    mergeTime: 1,
    excessDecay: 1,
    defenderRatio: 1.2,
    ability: {
      name: 'Energy Shield',
      effect: 'shield',
      target: 'self',
      cost: 20,
      charges: 2,
      duration: 2.5,
      cooldown: 20,
      windup: 0,
      cancelsOnAggression: false,
      blocksDueling: true,
      intangible: false,
    },
  },
  spiky: {
    name: 'Spiky',
    unlockMass: 400,
    description: 'Split a rival on contact, once per rival per cast.',
    speed: 1,
    splitImpulse: 1,
    mergeTime: 1,
    excessDecay: 1,
    defenderRatio: 1,
    ability: {
      name: 'Spiky Carapace',
      effect: 'spikes',
      target: 'self',
      cost: 28,
      charges: 2,
      duration: 3,
      cooldown: 18,
      windup: 0,
      cancelsOnAggression: false,
      blocksDueling: true,
      intangible: false,
    },
  },
  phantom: {
    name: 'Phantom',
    unlockMass: 500,
    description: 'Hide and pass through rivals. Attacking ends stealth. Dust reveals you briefly.',
    speed: 1.05,
    splitImpulse: 1,
    mergeTime: 0.75,
    excessDecay: 1,
    defenderRatio: 1,
    ability: {
      name: 'Stealth',
      effect: 'phase',
      target: 'self',
      cost: 36,
      charges: 1,
      duration: 3,
      cooldown: 18,
      windup: 0,
      cancelsOnAggression: true,
      blocksDueling: true,
      intangible: true,
    },
  },
} as const satisfies Record<Species, SpeciesRules>
/** One fixed key per ability (no cycling). WASD steering keeps W, so Energy Shield moves to F there. */
export const abilityKeys = Object.freeze({
  predator: 'Q',
  titan: 'W',
  spiky: 'E',
  phantom: 'R',
} as const satisfies Record<Species, string>)
export const wasdAbilityKeys = Object.freeze({
  ...abilityKeys,
  titan: 'F',
} as const satisfies Record<Species, string>)
export const formColors: Record<Species, number> = {
  predator: 0xff875d,
  titan: 0x91d6ff,
  spiky: 0xffcc62,
  phantom: 0xd6aaff,
}
export const counterplay: Record<AbilityEffect, string> = {
  dash: 'Step aside during windup or interrupt with Repulse Wave.',
  shield: 'Disruptor breaks the shield. The target cannot absorb while guarding.',
  spikes: 'Disruptor strips the carapace. Keep clear until it ends.',
  phase: 'Reveal Dust exposes the outline. Split or eject ends phase.',
}

export const speciesChoices = Object.freeze(Object.keys(speciesRules) as Species[])
export const firstUnlockMass = Math.min(...speciesChoices.map((id) => speciesRules[id].unlockMass))
export function isSpecies(value: unknown): value is Species {
  return typeof value === 'string' && Object.hasOwn(speciesRules, value)
}
