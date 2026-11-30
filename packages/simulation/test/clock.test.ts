import { simulationConfig } from '@mutant-io/game-config'
import { runTicks } from '@mutant-io/test-utils'
import { describe, expect, it } from 'vitest'
import { createSimulation, elapsedSimulationMs, stepSimulation } from '../src/index.js'

describe('simulation clock', () => {
  it('derives elapsed time from whole ticks and the shared rate', () => {
    const initial = createSimulation()
    const state = runTicks(initial, simulationConfig.ticksPerSecond, stepSimulation)
    expect(elapsedSimulationMs(initial)).toBe(0)
    expect(elapsedSimulationMs(state)).toBe(1000)
  })

  it('reaches the same state when paused and resumed from an earlier tick', () => {
    const checkpoint = runTicks(createSimulation(), 7, stepSimulation)
    const resumed = runTicks(checkpoint, 13, stepSimulation)
    expect(resumed).toEqual(runTicks(createSimulation(), 20, stepSimulation))
    expect(checkpoint.tick).toBe(7)
  })
})
