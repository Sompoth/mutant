import { networkConfig, simulationConfig } from '@mutant-io/game-config'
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

interface Frame {
  maxCellMass: number
  tick: number
  players: Map<number, DuelOwner>
  cells: Map<number, DuelCell>
}

export interface RewindDecision {
  tick: number
  reason?:
    | 'disabled'
    | 'outside-window'
    | 'lifecycle'
    | 'escaped'
    | 'separating'
    | 'historical-distance'
    | 'mixed-distance'
    | AbsorptionRejection
  /** Both original authoritative poses at the requested tick. */
  historical?: AbsorptionVerdict
  rejectedAt?: number
  samples?: { attacker: DuelCell & DuelOwner; target: DuelCell & DuelOwner }
  /** Current attacker against the old target, for comparison with the former policy. */
  mixedDistance?: number
}

/** Authoritative end-of-tick samples. Losing a cell, splitting or merging breaks its lineage. */
export class AbsorptionHistory {
  private frames = new Map<number, Frame>()
  clear() {
    this.frames.clear()
  }
  forget(id: number) {
    for (const frame of this.frames.values()) frame.cells.delete(id)
  }
  record(
    tick: number,
    cap: number,
    owners: ReadonlyMap<number, Player>,
    maxCellMass = largestFittingMass,
  ) {
    for (const old of this.frames.keys()) if (old <= tick - cap) this.frames.delete(old)
    if (!cap) return
    const players = new Map<number, DuelOwner>(),
      cells = new Map<number, DuelCell>()
    for (const p of owners.values()) {
      if (!p.cells.size) continue
      players.set(p.id, {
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

  check(
    now: number,
    cap: number,
    tick: number,
    cell: Cell,
    target: Cell,
    current: AbsorptionVerdict,
    trace = false,
  ): RewindDecision {
    if (current.reason && current.reason !== 'distance') return { tick, reason: current.reason }
    if (!cap) return { tick, reason: 'disabled' }
    if (!Number.isSafeInteger(tick) || tick < now - cap || tick >= now)
      return { tick, reason: 'outside-window' }
    if (current.distance > cell.radius + target.radius) return { tick, reason: 'escaped' }
    const frame = this.frames.get(tick)
    const a = frame?.cells.get(cell.id),
      b = frame?.cells.get(target.id)
    if (!frame || !a || !b) return { tick, reason: 'lifecycle' }
    const historical = absorptionVerdict(frame, a, b)
    const mixedDistance = Math.hypot(cell.x - b.x, cell.y - b.y)
    const evidence: RewindDecision = { tick, historical, mixedDistance }
    if (trace)
      evidence.samples = {
        attacker: { ...a, ...frame.players.get(a.owner)! },
        target: { ...b, ...frame.players.get(b.owner)! },
      }
    if (historical.reason)
      return {
        ...evidence,
        rejectedAt: tick,
        reason: historical.reason === 'distance' ? 'historical-distance' : historical.reason,
      }
    if (mixedDistance > Math.min(current.reach, historical.reach))
      return { ...evidence, reason: 'mixed-distance' }
    let lastDistance = historical.distance
    for (let n = tick + 1; n < now; n++) {
      const step = this.frames.get(n),
        actor = step?.cells.get(cell.id),
        rival = step?.cells.get(target.id)
      if (!step || !actor || !rival) return { ...evidence, rejectedAt: n, reason: 'lifecycle' }
      const { reason, distance } = absorptionVerdict(step, actor, rival)
      if (reason && reason !== 'distance') return { ...evidence, rejectedAt: n, reason }
      if (distance > actor.radius + rival.radius)
        return { ...evidence, rejectedAt: n, reason: 'escaped' }
      if (distance > lastDistance) return { ...evidence, rejectedAt: n, reason: 'separating' }
      lastDistance = distance
    }
    if (current.distance > lastDistance) return { ...evidence, reason: 'separating' }
    return evidence
  }
}
