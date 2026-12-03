import type { Species } from '@mutant-io/game-config'
export type Morphology = 'protoform' | 'vesicle' | 'phage' | Species
export const anatomy = {
  lancer: { slot: 0, centerX: 292, centerY: 248, radius: 210, eyeX: 0.88 },
  bastion: { slot: 1, centerX: 255, centerY: 252, radius: 203, eyeX: 0.5 },
  wisp: { slot: 2, centerX: 294, centerY: 253, radius: 212, eyeX: 0.85 },
  predator: { slot: 0, centerX: 292, centerY: 248, radius: 210, eyeX: 0.88 },
  titan: { slot: 1, centerX: 255, centerY: 252, radius: 203, eyeX: 0.5 },
  phantom: { slot: 2, centerX: 294, centerY: 253, radius: 212, eyeX: 0.85 },
  protoform: { slot: 0, centerX: 313, centerY: 248, radius: 181, eyeX: 0.87 },
  vesicle: { slot: 1, centerX: 292, centerY: 252, radius: 178, eyeX: 0.82 },
  spiky: { slot: 2, centerX: 255, centerY: 248, radius: 222, eyeX: 0 },
  phage: { slot: 2, centerX: 255, centerY: 248, radius: 222, eyeX: 0 },
}
