import { networkConfig as net, simulationConfig } from '@mutant-io/game-config'

const stepMs = 1000 / simulationConfig.ticksPerSecond
/** Align on simulation timestamps; only differences of local and remote clocks are compared. */
export class SnapshotClock {
  delayMs: number = net.interpolationMs
  jitter = 0
  measuredJitter: number | null = null
  interval: number = 1000 / net.snapshotHz
  underruns = 0
  displayTick = 0
  private lastArrival = 0
  private lastStamp = 0
  private latest = 0
  private elapsed = 0
  private playedAt: number | undefined
  private starved = false
  receive(tick: number, stamp: number, arrival: number, reset: boolean) {
    if (!reset) this.advanceTo(arrival)
    this.playedAt = arrival
    if (reset) {
      this.interval = 1000 / net.snapshotHz
      this.delayMs = net.interpolationMs
      this.jitter = 0
      this.measuredJitter = null
      this.underruns = 0
      this.starved = false
      this.displayTick = tick - this.delayMs / stepMs
    } else if (tick > this.latest) {
      const sentGap = stamp - this.lastStamp
      const gap = arrival - this.lastArrival
      if (gap > net.interpolationMaxMs * 4)
        this.displayTick = Math.max(this.displayTick, tick - this.delayMs / stepMs)
      if (sentGap > 0 && gap >= 0) {
        const deviation = Math.abs(gap - sentGap)
        this.jitter += (deviation - this.jitter) * 0.125
        this.measuredJitter = this.jitter
        this.interval += (Math.min(250, sentGap) - this.interval) * 0.1
        const target = Math.max(
          net.interpolationMinMs,
          Math.min(
            net.interpolationMaxMs,
            1.35 * this.interval + net.jitterMultiplier * this.jitter,
          ),
        )
        this.delayMs += (target - this.delayMs) * (target > this.delayMs ? 0.5 : 0.06)
      }
    }
    this.latest = tick
    this.lastStamp = stamp
    this.lastArrival = arrival
    this.elapsed = 0
  }
  /** A packet, playout timer, or render may sample the same instant without advancing twice. */
  advanceTo(now: number) {
    if (this.playedAt === undefined || now <= this.playedAt) return
    this.advance(now - this.playedAt)
  }
  deliveryStalled(now: number) {
    return (
      this.playedAt !== undefined &&
      now - this.lastArrival > Math.max(3 * this.interval, this.delayMs + net.extrapolationMs)
    )
  }
  advance(ms: number) {
    if (this.playedAt !== undefined) this.playedAt += ms
    this.elapsed += ms
    const target = this.latest + (this.elapsed - this.delayMs) / stepMs
    const limit = this.latest + net.extrapolationMs / stepMs
    // Speed up gently after a burst, slow down to refill, and never turn the display clock backwards.
    const increment = Math.min((ms / stepMs) * 1.25, Math.max(0, target - this.displayTick))
    this.displayTick = Math.max(this.displayTick, Math.min(limit, this.displayTick + increment))
    const starved = this.displayTick > this.latest + 0.1
    if (starved && !this.starved) this.underruns++
    this.starved = starved
  }
}
