import { simulationConfig } from '@mutant-io/game-config'

export {
  groupCenter,
  rankingMass,
  idleInput,
  radiusForMass,
  neutralEvolution,
  setMass,
  confine,
} from './entities.js'
export type {
  Cell,
  Disc,
  Entity,
  Food,
  Hazard,
  Pellet,
  Player,
  PlayerInput,
  Point,
  Steering,
} from './entities.js'
export * from './arena.js'
export * from './team-territory.js'
export * from './survival.js'
export * from './ejection.js'
export * from './absorption.js'
export { maxTravel, rewindTicks, type RewindDecision } from './absorption-history.js'
export * from './evolution.js'
export { counterCast, counterToolFailure, toolOrigin, traceDisruptor } from './counter-tools.js'
export { moveWithinWalls } from './walls.js'
export * from './world-events.js'
export {
  pulseInView,
  toolInView,
  type ToolPulse,
  type ArenaEvent,
  type ArenaEventKind,
} from './events.js'
export * from './fixed-step.js'
export * from './sandbox.js'
export {
  dashHeading,
  moveCell,
  separateSiblings,
  mergeReadyAt,
  splitLaunch,
  updateAim,
} from './movement.js'
export { SpatialHash } from './spatial-hash.js'

export interface SimulationState {
  readonly tick: number
}

export function createSimulation(): SimulationState {
  return { tick: 0 }
}

/** The caller supplies the cadence. A step never reads the system clock. */
export function stepSimulation(state: SimulationState): SimulationState {
  return { tick: state.tick + 1 }
}

export function elapsedSimulationMs(state: SimulationState): number {
  return (state.tick * 1000) / simulationConfig.ticksPerSecond
}

export { duelSpawn, seedDuelField } from './duel-field.js'
