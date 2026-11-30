import { arenaConfig, simulationConfig } from '@mutant-io/game-config'

export const stepSeconds = 1 / simulationConfig.ticksPerSecond
export const ticksFor = (seconds: number) => Math.ceil(seconds * simulationConfig.ticksPerSecond)

/** The host supplies elapsed time. Excess whole ticks are discarded, never queued. */
export class FixedStepClock {
  private remainderMs = 0
  droppedMs = 0
  get alpha() {
    return this.remainderMs / (stepSeconds * 1000)
  }
  advance(elapsedMs: number, step: () => void) {
    if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return
    const tickMs = stepSeconds * 1000
    this.remainderMs += elapsedMs
    const count = Math.floor((this.remainderMs + 1e-7) / tickMs)
    this.remainderMs = Math.max(0, this.remainderMs - count * tickMs)
    if (this.remainderMs < 1e-7) this.remainderMs = 0
    const run = Math.min(count, arenaConfig.maxCatchUpTicks)
    this.droppedMs += (count - run) * tickMs
    for (let n = 0; n < run; n++) step()
  }
}
