import { gameModes, type GameModeRules } from '@mutant-io/game-config'
import { Arena } from '@mutant-io/simulation'

/** Endless rules with packs bought from mass, for tests of ability and counter-tool mechanics. */
export const massPackEndless: GameModeRules = { ...gameModes.endless, packCurrency: 'mass' }
/** An Endless arena whose packs cost mass. Crystal packs are covered in arena-packs.test.ts. */
export class MassArena extends Arena {
  constructor(
    seed: number,
    food?: number,
    events?: 'standard' | 'frequent' | 'off',
    mode: GameModeRules = massPackEndless,
  ) {
    super(
      seed,
      food,
      events,
      mode.packCurrency === 'crystals' ? { ...mode, packCurrency: 'mass' } : mode,
    )
  }
}
