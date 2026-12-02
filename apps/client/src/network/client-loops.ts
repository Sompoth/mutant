import { networkConfig as net, simulationConfig } from '@mutant-io/game-config'
import { FixedStepClock } from '@mutant-io/simulation'
import { packControls, type InputFrame, type ControlBatch } from '@mutant-io/shared'

const tickMs = 1000 / simulationConfig.ticksPerSecond

/** The same fixed-step accumulator as the host, driven independently of Pixi. */
export class PredictionClock extends FixedStepClock {
  private last = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  prepaid = false
  override get alpha() {
    return this.prepaid ? 0 : this.phase
  }
  /** Free projectile travel follows wall time even when an owner action spends a step early. */
  get phase() {
    if (!this.timer) return 0
    return Math.min(1, super.alpha + Math.max(0, performance.now() - this.last) / tickMs)
  }
  start(step: () => void) {
    this.stop()
    this.last = performance.now()
    const pulse = () => {
      const now = performance.now()
      const elapsed = now - this.last
      this.last = now
      const active = this.timer
      this.advance(elapsed, step)
      if (this.timer !== active) return
      this.timer = setTimeout(pulse, Math.max(1, Math.ceil((1 - super.alpha) * tickMs)))
    }
    this.timer = setTimeout(pulse, Math.ceil(tickMs))
  }
  stop() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.prepaid = false
  }
}

/** Contiguous, unsent commands. Sent commands remain in the replica until the host acknowledges them. */
export class ControlOutbox {
  private frames: { frame: InputFrame; at: number }[] = []
  private blockedSince: number | undefined
  get size() {
    return this.frames.length
  }
  add(frame: InputFrame, now: number) {
    if (this.frames.length >= net.maxPredictionHistory) return false
    this.frames.push({ frame, at: now })
    return true
  }
  flush(now: number, queued: () => number, send: (batch: ControlBatch) => void) {
    // Discard obsolete intentions by resuming from a fresh baseline after a blocked stream.
    const bytes = queued()
    if (bytes > net.socketHighWaterBytes) this.blockedSince ??= now
    else this.blockedSince = undefined
    if (
      bytes > net.socketHardLimitBytes ||
      (this.blockedSince !== undefined && now - this.blockedSince >= net.maxBlockedMs) ||
      (this.frames[0] && now - this.frames[0].at >= net.maxPredictionHistory * tickMs)
    )
      return 'reconnect'
    while (this.frames.length) {
      if (queued() > net.socketHighWaterBytes) return 'congested'
      const count = Math.min(this.frames.length, net.inputBatchTicks)
      send(packControls(this.frames.slice(0, count).map((entry) => entry.frame)))
      this.frames.splice(0, count)
    }
    return queued() > net.socketHighWaterBytes ? 'congested' : 'ready'
  }
}
