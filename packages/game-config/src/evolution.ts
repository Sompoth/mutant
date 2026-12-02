export const evolutionConfig = Object.freeze({
  distortionRadius: 240,
  dashSpeed: 600,
  dashStepRadiusFraction: 0.5,
})

export type Species = 'predator' | 'titan' | 'spiky' | 'phantom' | 'lancer' | 'bastion' | 'wisp'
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
  lancer: {
    name: 'Lancer',
    unlockMass: 340,
    description:
      'Longer split reach and a committed, telegraphed charge. Siblings merge more slowly.',
    speed: 1.04,
    splitImpulse: 1.22,
    mergeTime: 1.3,
    excessDecay: 1.18,
    defenderRatio: 1,
    ability: {
      name: 'Lance Rush',
      effect: 'dash',
      target: 'aim',
      charges: 2,
      cost: 24,
      duration: 0.86,
      cooldown: 18,
      windup: 0.32,
      cancelsOnAggression: false,
      blocksDueling: false,
      intangible: false,
    },
  },
  bastion: {
    name: 'Bastion',
    unlockMass: 460,
    description: 'Armoured membrane and a longer guard. Heavy tissue limits speed and split reach.',
    speed: 0.83,
    splitImpulse: 0.78,
    mergeTime: 1.12,
    excessDecay: 1,
    defenderRatio: 1.12,
    ability: {
      name: 'Anchor Shell',
      effect: 'shield',
      target: 'self',
      charges: 2,
      cost: 32,
      duration: 3.4,
      cooldown: 25,
      windup: 0,
      cancelsOnAggression: false,
      blocksDueling: true,
      intangible: false,
    },
  },
  wisp: {
    name: 'Wisp',
    unlockMass: 420,
    description: 'Swift tissue and early recombination. A thin membrane is easier to absorb.',
    speed: 1.11,
    splitImpulse: 0.83,
    mergeTime: 0.82,
    excessDecay: 1.12,
    defenderRatio: 0.94,
    ability: {
      name: 'Slip Veil',
      effect: 'phase',
      target: 'self',
      charges: 3,
      cost: 25,
      duration: 1.55,
      cooldown: 15,
      windup: 0,
      cancelsOnAggression: true,
      blocksDueling: true,
      intangible: true,
    },
  },
} as const satisfies Record<Species, SpeciesRules>
export const mutationParents: Partial<Record<Species, readonly Species[]>> = {
  lancer: ['predator', 'spiky'],
  bastion: ['titan', 'spiky', 'phantom'],
  wisp: ['predator', 'titan', 'phantom'],
}
export const formColors: Record<Species, number> = {
  predator: 0xff875d,
  titan: 0x91d6ff,
  spiky: 0xffcc62,
  phantom: 0xd6aaff,
  lancer: 0xffc358,
  bastion: 0x70d4b2,
  wisp: 0xc1a2ff,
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
