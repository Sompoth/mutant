/** Changes only the canvas backing store. All game coordinates stay in CSS pixels. */
export class AdaptiveResolution {
  value = 1
  private ceiling = 0
  private minimum = 0.75
  private elapsed = 0
  private frames = 0
  private slowWindows = 0
  private fastWindows = 0
  private recoveryWindows = 6
  private trial:
    | { previous: number; beforeMs: number; elapsedMs: number; frames: number }
    | undefined
  private retryWindows = 0

  reset(ceiling: number, minimum = 0.75) {
    this.minimum = minimum
    this.value = this.ceiling = ceiling
    this.elapsed = this.frames = this.slowWindows = this.fastWindows = 0
    this.recoveryWindows = 6
    this.trial = undefined
    this.retryWindows = 0
  }

  sample(ms: number) {
    if (ms <= 0 || !Number.isFinite(ms) || ms > 120) {
      this.elapsed = this.frames = this.slowWindows = this.fastWindows = 0
      return
    }
    this.elapsed += ms
    this.frames++
    if (this.elapsed < 750) return
    const average = this.elapsed / this.frames
    if (this.trial) {
      this.trial.elapsedMs += this.elapsed
      this.trial.frames += this.frames
      if (this.trial.elapsedMs >= 1500) {
        const measured = this.trial.elapsedMs / this.trial.frames
        // A display cap or CPU bottleneck gets no benefit from a blurry backing store.
        if (measured > 17.4 && measured > this.trial.beforeMs * 0.94) {
          this.value = this.trial.previous
          this.retryWindows = 24
        }
        this.trial = undefined
      }
      this.elapsed = this.frames = 0
      return
    }
    this.elapsed = this.frames = 0
    if (this.retryWindows > 0) {
      this.retryWindows--
      return
    }
    this.slowWindows = average > 19.4 ? this.slowWindows + 1 : 0
    this.fastWindows = average < 17.4 ? this.fastWindows + 1 : 0
    if (this.slowWindows >= 2) {
      const floor = Math.min(this.ceiling, Math.max(this.minimum, this.ceiling * 0.5))
      const next = Math.max(floor, this.value - (this.value > 1.5 ? 0.5 : 0.25))
      if (next < this.value) {
        this.trial = { previous: this.value, beforeMs: average, elapsedMs: 0, frames: 0 }
        this.value = next
      }
      this.slowWindows = 0
    } else if (this.fastWindows >= this.recoveryWindows && this.value < this.ceiling) {
      this.value = Math.min(this.ceiling, this.value + 0.25)
      this.fastWindows = 0
      this.recoveryWindows = Math.min(24, this.recoveryWindows + 3)
    }
  }
}
