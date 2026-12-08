import {
  arenaConfig as rules,
  type Species,
  type CounterTool,
  type ArenaPickup,
} from '@mutant-io/game-config'

export interface Point {
  x: number
  y: number
}
export interface Disc extends Point {
  id: number
  radius: number
}
interface Moving extends Disc {
  previousX: number
  previousY: number
  vx: number
  vy: number
}
export interface Cell extends Moving {
  kind: 'cell'
  owner: number
  mass: number
  impulseX: number
  impulseY: number
  mergeAt: number
  /** Presentation origin of a newly divided cell. */
  birthX: number
  birthY: number
  bornAt: number
}
export interface Food extends Disc {
  kind: 'food'
  mass: number
  pickup?: ArenaPickup
  eventId?: number
  movedAt?: number
}
export interface Pellet extends Moving {
  kind: 'pellet'
  mass: number
  owner: number
  /** Inward speed accumulated while inside an active black hole. */
  pullSpeed?: number
  edibleByOwnerAt: number
  expiresAt: number
}
export interface Hazard extends Moving {
  kind: 'hazard'
  mass: number
}
export type Entity = Cell | Food | Pellet | Hazard
export type Steering = { mode: 'idle' } | ({ mode: 'direction' | 'target' } & Point)
export interface PlayerInput {
  steering: Steering
  split?: boolean
  eject?: boolean
  /** World cursor for a shot when steering independently by keyboard. */
  ejectTarget?: Point
  evolve?: Species
  ability?: boolean
  toolTarget?: Point
  tool?: CounterTool
  buyTool?: CounterTool
  buyAbility?: Species
  /**
   * Tick of the remote interpolation buffer when this input was produced. A host may inspect
   * its own bounded history. Local draw offsets and absorption claims never travel with it.
   */
  view?: number
  /**
   * View ticks of commands the host retired against steps it already ran on held steering.
   * Set by the host only, so a claim made on such a command is still judged.
   */
  lateViews?: readonly number[]
}
export const idleInput: Readonly<PlayerInput> = Object.freeze({
  steering: Object.freeze({ mode: 'idle' as const }),
})

export function neutralEvolution(startingUses = 0) {
  return {
    charges: {} as Partial<Record<Species, number>>,
    species: null as Species | null,
    fieldSpecies: null as Species | null,
    abilityStartedAt: 0,
    abilityUntil: 0,
    abilityReadyAt: {} as Partial<Record<Species, number>>,
    revealedUntil: 0,
    toolReadyAt: {} as Partial<Record<CounterTool, number>>,
    toolCharges: {
      disruptor: startingUses,
      dust: startingUses,
      wave: startingUses,
    } satisfies Record<CounterTool, number>,
    abilityAim: { x: 1, y: 0 },
  }
}
export interface CombatStats {
  bestMulti: number
  escapes: number
  lastEscape: number
}
export interface Player extends ReturnType<typeof neutralEvolution> {
  id: number
  /** Mass each new life starts with, when the host grants a growth boost. Else the mode's. */
  startMass?: number
  /** Largest mass one of this owner's cells may hold. Excess is removed at the end of a step. */
  cellMassLimit?: number
  /** Food growth multiplier of the current life from a one-time boost. Absent means 1. */
  foodGrowth?: number
  cells: Set<Cell>
  aim: Point
  splitAt: number
  ejectAt: number
  bornAt: number
  diedAt: number | null
  protectedUntil: number
  peakMass: number
  foodEaten: number
  cellsEaten: number
  combat?: CombatStats | null
  opponentsDefeated: number
  partialLosses: number
  bestRank: number | null
  lastSpecies: Species | null
}

export const fittingMass = (size: number) => (size / (2 * rules.radiusPerSqrtMass)) ** 2
export const largestFittingMass = fittingMass(rules.size)

export function radiusForMass(mass: number) {
  if (!Number.isFinite(mass) || mass <= 0) throw new RangeError('Mass must be positive and finite')
  return Math.sqrt(mass) * rules.radiusPerSqrtMass
}

export function setMass(cell: Cell, mass: number, size: number = rules.size) {
  const radius = radiusForMass(mass)
  cell.radius = radius
  cell.mass = mass
  confine(cell, size)
}

export function confine(body: Disc, size: number = rules.size) {
  const inset = Math.min(body.radius, size / 2)
  body.x = Math.max(inset, Math.min(size - inset, body.x))
  body.y = Math.max(inset, Math.min(size - inset, body.y))
}

export function rankingMass(mass: number) {
  return Math.round(mass * 100) / 100
}

export function groupCenter(player: Player) {
  let mass = 0,
    x = 0,
    y = 0
  for (const cell of player.cells) {
    mass += cell.mass
    x += cell.x * cell.mass
    y += cell.y * cell.mass
  }
  return { x: mass ? x / mass : 0, y: mass ? y / mass : 0, mass }
}
