import type { Cell, Point } from '@mutant-io/simulation'

/**
 * Presentation timings for a cell being absorbed, in ms. They do not depend on the link: on
 * any RTT up to about 300 ms the absorption looks finished at `catchMs`, and only a small
 * remnant under the attacker waits for the host's verdict.
 */
export const catchTiming = Object.freeze({
  /** Contact to the held pose: the visible part of the absorption. */
  catchMs: 240,
  /** Share of the pull shown before the host confirms. The remnant sits under the attacker. */
  hold: 0.85,
  /** Confirmation to fully absorbed. */
  finishMs: 110,
  /** An absorption the host reported without a local prediction. */
  lateMs: 170,
  /** A refused catch slips back out to the rival's real pose. */
  releaseMs: 200,
  /** Fraction of the rival's radius that remains at full pull, before it vanishes. */
  minScale: 0.2,
})

/**
 * How clear a rival cover must be before the client shows it ahead of the host. A borderline
 * cover waits for the host instead and then finishes as a short pull, so it never slips back.
 */
export const claimMargin = Object.freeze({
  /** World units inside reach, plus a share of the rival's radius. */
  depth: 2,
  depthPerRadius: 0.06,
  /** Mass ratio above the required one, as a factor. */
  ratio: 1.03,
})

type State = 'pending' | 'confirmed' | 'released'
interface Capture {
  target: number
  attacker: number
  /** Mass shown moving from the target into an owned attacker. 0 for other owners. */
  growth: number
  /** Copy of the target with its last drawn pose. */
  body: Cell
  attackerPose: Point & { radius: number }
  start: number
  state: State
  settledAt: number
  settledProgress: number
  finishMs: number
  /** The held pose has been reached once (recorded for the feel gate). */
  shown: boolean
}

const ease = (t: number) => 1 - (1 - Math.min(1, Math.max(0, t))) ** 3

/**
 * Cells being absorbed, drawn as a pull into the attacker instead of a disappearance. A
 * predicted catch holds just short of complete until the host decides. A confirmation finishes
 * it, and a refusal lets the rival slip back out. Nothing here reaches the simulation.
 */
export class CaptureSet {
  private readonly items = new Map<number, Capture>()
  /** Durations of confirmed absorptions, from contact until the remnant vanished (bounded). */
  readonly durations: number[] = []
  /** Durations from contact until the held pose (the part that looks like the eat). */
  readonly visibleDurations: number[] = []
  get size() {
    return this.items.size
  }
  has(target: number) {
    return this.items.has(target)
  }
  targets() {
    return this.items.keys()
  }
  /** Start a predicted catch, or a confirmed one the client did not predict (`late`). */
  begin(
    target: Cell,
    attacker: Point & { id: number; radius: number },
    growth: number,
    now: number,
    late = false,
  ) {
    const existing = this.items.get(target.id)
    if (existing) {
      if (late) this.confirm(target.id, now)
      return
    }
    this.items.set(target.id, {
      target: target.id,
      attacker: attacker.id,
      growth,
      body: { ...target },
      attackerPose: { x: attacker.x, y: attacker.y, radius: attacker.radius },
      start: now,
      state: late ? 'confirmed' : 'pending',
      settledAt: now,
      settledProgress: 0,
      finishMs: late ? catchTiming.lateMs : catchTiming.finishMs,
      shown: late,
    })
  }
  confirm(target: number, now: number) {
    const c = this.items.get(target)
    if (!c || c.state === 'confirmed') return
    const from = this.progress(c, now)
    if (c.state === 'released') {
      // Caught again after slipping: continue from the current pose with no jump.
      c.start = now - catchTiming.catchMs
      c.finishMs = catchTiming.lateMs
    }
    c.state = 'confirmed'
    c.settledProgress = from
    c.settledAt = now
  }
  release(target: number, now: number) {
    const c = this.items.get(target)
    if (!c || c.state === 'released') return
    c.settledProgress = this.progress(c, now)
    c.settledAt = now
    c.state = 'released'
  }
  rebind(attacker: number, to: number) {
    for (const c of this.items.values()) if (c.attacker === attacker) c.attacker = to
  }
  clear() {
    this.items.clear()
  }
  private progress(c: Capture, now: number) {
    const curve = ease((now - c.start) / catchTiming.catchMs)
    if (c.state === 'pending') return catchTiming.hold * curve
    if (c.state === 'released')
      return c.settledProgress * (1 - ease((now - c.settledAt) / catchTiming.releaseMs))
    const settledCurve = ease((c.settledAt - c.start) / catchTiming.catchMs)
    if (c.finishMs === catchTiming.finishMs && settledCurve < 1)
      // Confirmed during the pull: continue on the same timeline, now ending at full.
      return Math.min(
        1,
        c.settledProgress + ((curve - settledCurve) * (1 - c.settledProgress)) / (1 - settledCurve),
      )
    const since = Math.min(1, Math.max(0, (now - c.settledAt) / c.finishMs))
    return c.settledProgress + (1 - c.settledProgress) * since
  }
  /**
   * Update drawn poses and retire finished entries. `target` and `attacker` return the current
   * drawn pose of a body that still exists, or undefined once the host removed it.
   */
  step(
    now: number,
    target: (id: number) => Point | undefined,
    attacker: (id: number) => (Point & { radius: number }) | undefined,
  ) {
    for (const [id, c] of this.items) {
      const t = target(id)
      if (t) {
        c.body.x = t.x
        c.body.y = t.y
      }
      const a = attacker(c.attacker)
      if (a) c.attackerPose = { x: a.x, y: a.y, radius: a.radius }
      const p = this.progress(c, now)
      if (!c.shown && c.state !== 'released' && now - c.start >= catchTiming.catchMs) {
        c.shown = true
        this.record(this.visibleDurations, now - c.start)
      }
      if (c.state === 'confirmed' && p >= 1) {
        this.items.delete(id)
        this.record(this.durations, now - c.start)
      } else if (c.state === 'released' && now - c.settledAt >= catchTiming.releaseMs)
        this.items.delete(id)
    }
  }
  private record(list: number[], ms: number) {
    list.push(ms)
    if (list.length > 256) list.shift()
  }
  /** Draw pose of a captured body, or undefined when it is not being absorbed. */
  pose(id: number, now: number): (Point & { radius: number; scale: number }) | undefined {
    const c = this.items.get(id)
    if (!c) return
    const p = this.progress(c, now)
    const scale = 1 - (1 - catchTiming.minScale) * p
    return {
      x: c.body.x + (c.attackerPose.x - c.body.x) * p,
      y: c.body.y + (c.attackerPose.y - c.body.y) * p,
      radius: c.body.radius * scale,
      scale,
    }
  }
  /** Bodies whose host entity is gone but whose absorption is still drawn. */
  ghosts(exists: (id: number) => boolean) {
    const out: Cell[] = []
    for (const c of this.items.values()) if (!exists(c.target)) out.push(c.body)
    return out
  }
  /**
   * Visual mass adjustment for an owned attacker: absorbed mass arrives with the pull, and a
   * slipped catch hands it back gradually. Predicted and confirmed growth already include it.
   */
  growth(attacker: number, now: number) {
    let extra = 0
    for (const c of this.items.values()) {
      if (c.attacker !== attacker || !c.growth) continue
      const p = this.progress(c, now)
      if (c.state === 'released') extra += c.growth * p
      else extra -= c.growth * (1 - p)
    }
    return extra
  }
}
