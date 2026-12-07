import type { ArenaLife } from './arena-life.js'
import type { MissionBaseline } from './missions.js'

type LifeProgress = ReturnType<ArenaLife['progress']>

function reached(m: MissionBaseline, p: LifeProgress) {
  switch (m.objective) {
    case 'evolve-species':
      return m.species !== null && p.species.has(m.species) ? 1 : 0
    case 'evolution-paths':
      return [...p.species].filter((s) => !m.seen.includes(s)).length
    case 'event-kind':
      return p.eventKinds.filter((k) => k === m.eventKind).length
    case 'ranked-complete':
    case 'ranked-win':
      return 0
    default:
      return p[m.objective]
  }
}

/**
 * Announces each mission once when this life's host counters reach what the mission still needs.
 * The mission screen remains authoritative: it reads only recorded receipts.
 */
export class MissionWatch {
  private pending: MissionBaseline[]
  constructor(baseline: readonly MissionBaseline[]) {
    this.pending = [...baseline]
  }
  check(progress: LifeProgress) {
    const done = this.pending.filter((m) => reached(m, progress) >= m.remaining)
    if (done.length) this.pending = this.pending.filter((m) => !done.includes(m))
    return done.map((m) => m.name)
  }
  get empty() {
    return !this.pending.length
  }
}
