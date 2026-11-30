import { simulationConfig } from '@mutant-io/game-config'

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
