import {
  arenaConfig,
  evolutionConfig,
  networkConfig,
  simulationConfig,
} from '@mutant-io/game-config'
import {
  absorptionVerdict,
  type AbsorptionRejection,
  type AbsorptionVerdict,
  type DuelCell,
  type DuelOwner,
} from './absorption.js'
import { largestFittingMass, type Cell, type Player } from './entities.js'

export function rewindTicks(ms: number) {
  if (!Number.isFinite(ms) || ms <= 0) return 0
  return Math.floor(
    (Math.min(networkConfig.maxLagCompensationMs, ms) * simulationConfig.ticksPerSecond) / 1000,
  )
}

/** The farthest a cell can move in `ticks` under the rules: full speed plus a dash or split launch. */
export function maxTravel(ticks: number) {
  const fastest =
    arenaConfig.speedAtStartMass * 1.25 +
    Math.max(evolutionConfig.dashSpeed, arenaConfig.splitImpulse, arenaConfig.hazardMaxSpeed)
  return (Math.max(0, ticks) * fastest) / simulationConfig.ticksPerSecond
}

type HistoricalOwner = DuelOwner & { bornAt: number }
interface Frame {
  maxCellMass: number
  tick: number
  players: Map<number, HistoricalOwner>
  cells: Map<number, DuelCell>
}

/** Guards that must hold at the viewed tick and at every tick since. Geometry and mass do not. */
const guards = new Set<AbsorptionRejection>([
  'attacker-phased',
  'attacker-protected',
  'target-protected',
  'attacker-defending',
  'target-defending',
  'target-phased',
])

export interface RewindDecision {
  tick: number
  reason?: 'disabled' | 'outside-window' | 'lifecycle' | 'escaped' | AbsorptionRejection
  /** The attacker's current cell against the rival's authoritative pose at the viewed tick. */
  historical?: AbsorptionVerdict
  rejectedAt?: number
  samples?: { attacker: DuelCell & DuelOwner; target: DuelCell & DuelOwner }
  /** Centre distance between the current attacker and the viewed rival. */
  mixedDistance?: number
}

/**
 * Authoritative end-of-tick samples for attacker-view lag compensation.
 *
 * An attacker's screen shows its own cells at the present and rivals as they were at its
 * reported view tick. A historical claim compares exactly that pair, so what the attacker saw
 * covered is what the host absorbs (favour the attacker, within the rewind window). The
 * attacker's own pose may also be taken from its last `attackerPoseToleranceMs` of authoritative
 * poses, because a late input lets the host run it ahead of the attacker's prediction. The rival
 * may have moved on since, but only by ordinary travel: a jump beyond the fastest movement the
 * rules allow is refused. Losing a cell, splitting, merging or a portal breaks the lineage.
 */
const attackerTolerance = () => rewindTicks(networkConfig.attackerPoseToleranceMs)

export class AbsorptionHistory {
  private frames = new Map<number, Frame>()
  clear() {
    this.frames.clear()
  }
  forget(id: number) {
    for (const frame of this.frames.values()) frame.cells.delete(id)
  }
  /**
   * Rival cell IDs whose viewed pose lay within reach of the attacker, now or at one of the own
   * poses `check` also accepts: candidates the present broad phase misses.
   */
  near(tick: number, now: number, cell: Cell) {
    const frame = this.frames.get(tick)
    const ids: number[] = []
    if (!frame) return ids
    const poses: { x: number; y: number }[] = [cell]
    for (let n = now - 1; n >= Math.max(tick, now - attackerTolerance()); n--) {
      const own = this.frames.get(n)?.cells.get(cell.id)
      if (!own) break
      poses.push(own)
    }
    for (const c of frame.cells.values())
      if (
        c.owner !== cell.owner &&
        poses.some((p) => Math.hypot(c.x - p.x, c.y - p.y) <= cell.radius + c.radius)
      )
        ids.push(c.id)
    return ids
  }
  record(
    tick: number,
    cap: number,
    owners: ReadonlyMap<number, Player>,
    maxCellMass = largestFittingMass,
  ) {
    for (const old of this.frames.keys()) if (old <= tick - cap) this.frames.delete(old)
    if (!cap) return
    const players = new Map<number, HistoricalOwner>(),
      cells = new Map<number, DuelCell>()
    for (const p of owners.values()) {
      if (!p.cells.size) continue
      players.set(p.id, {
        bornAt: p.bornAt,
        protectedUntil: p.protectedUntil,
        abilityUntil: p.abilityUntil,
        species: p.species,
        fieldSpecies: p.fieldSpecies,
      })
      for (const { id, kind, owner, bornAt, x, y, radius, mass } of p.cells)
        cells.set(id, { id, kind, owner, bornAt, x, y, radius, mass })
    }
    this.frames.set(tick, { tick, players, cells, maxCellMass })
  }

  /**
   * `attackerLife` is the attacking owner's current `bornAt`. A view from an earlier life is refused.
   */
  check(
    now: number,
    cap: number,
    tick: number,
    cell: Cell,
    target: Cell,
    current: AbsorptionVerdict,
    attackerLife: number,
    trace = false,
  ): RewindDecision {
    if (current.reason && current.reason !== 'distance') return { tick, reason: current.reason }
    if (!cap) return { tick, reason: 'disabled' }
    if (!Number.isSafeInteger(tick) || tick < now - cap || tick >= now)
      return { tick, reason: 'outside-window' }
    if (current.distance > cell.radius + target.radius + maxTravel(now - tick))
      return { tick, reason: 'escaped' }
    const frame = this.frames.get(tick)
    const seen = frame?.cells.get(target.id),
      owner = frame?.players.get(cell.owner)
    if (!frame || !seen || owner?.bornAt !== attackerLife) return { tick, reason: 'lifecycle' }
    let historical = absorptionVerdict(frame, cell, seen)
    // The attacker's screen predicted its own pose; the host may have run it a few ticks further
    // on repeated steering. Its own recent authoritative poses also count.
    const tolerance = attackerTolerance()
    for (
      let n = now - 1;
      historical.reason === 'distance' && n >= Math.max(tick, now - tolerance);
      n--
    ) {
      const own = this.frames.get(n)?.cells.get(cell.id)
      if (!own) break
      const earlier = absorptionVerdict(frame, { ...cell, x: own.x, y: own.y }, seen)
      if (earlier.reason !== 'distance') historical = earlier
    }
    const evidence: RewindDecision = { tick, historical, mixedDistance: historical.distance }
    if (trace)
      evidence.samples = {
        attacker: { ...cell, ...owner },
        target: { ...seen, ...frame.players.get(seen.owner)! },
      }
    if (historical.reason) return { ...evidence, rejectedAt: tick, reason: historical.reason }
    // A shield, defense or phase raised after the viewed tick still protects the rival.
    for (let n = tick + 1; n < now; n++) {
      const step = this.frames.get(n),
        rival = step?.cells.get(target.id)
      if (!step || !rival) return { ...evidence, rejectedAt: n, reason: 'lifecycle' }
      const { reason } = absorptionVerdict(step, cell, rival)
      if (reason && guards.has(reason)) return { ...evidence, rejectedAt: n, reason }
    }
    return evidence
  }
}
