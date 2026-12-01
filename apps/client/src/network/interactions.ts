import { networkConfig as net } from '@mutant-io/game-config'
import type { CounterTool, Species } from '@mutant-io/game-config'
import type { Entity, Pellet, Point } from '@mutant-io/simulation'

export type InteractionKind = 'feed' | 'eject' | 'fracture' | 'ability' | 'tool'
export type Settlement = 'confirmed' | 'rejected'

/**
 * A locally predicted outcome awaiting the host. It only changes presentation: visible food,
 * provisional radius, draw-only pieces and projectiles, and the owner's own cooldown display.
 */
export interface PendingInteraction {
  /** Unique, monotonic within a session. */
  readonly id: number
  readonly kind: InteractionKind
  /** Input sequence whose simulated step produced the prediction. */
  readonly seq: number
  /** Host tick the prediction expects the outcome on. */
  readonly tick: number
  /** Owned cell (authoritative or draw-only) that acts. */
  readonly cellId: number
  /** Food, pellet or hazard claimed by the action. */
  readonly target?: number
  /** Copy of the claimed body, used to replay a fracture deterministically. */
  readonly body?: Entity
  /** Provisional visual mass added to `cellId`. Never enters the simulation or the HUD. */
  readonly mass: number
  /** The last acknowledged input sequence that may still confirm this action. */
  readonly deadline: number
  readonly tool?: CounterTool
  readonly species?: Species
  readonly aim?: Point
  /** Draw-only projectile of a predicted ejection. */
  readonly projectile?: Pellet
  /** Local clock reading at prediction, in ms. */
  readonly createdAt: number
}

export interface InteractionStats {
  predicted: number
  confirmed: number
  rejected: number
  /** Smoothed prediction-to-authority delay in ms. Local feedback itself is shown at prediction. */
  confirmMs: number | null
  lastConfirmMs: number | null
}

/** Bounded registry with claim-once targets. Callers perform rollback for returned evictions. */
export class InteractionRegistry {
  private nextId = 1
  private readonly items = new Map<number, PendingInteraction>()
  private readonly claims = new Map<number, number>()
  readonly stats: InteractionStats = {
    predicted: 0,
    confirmed: 0,
    rejected: 0,
    confirmMs: null,
    lastConfirmMs: null,
  }
  constructor(private readonly limit: number = net.maxPendingInteractions) {}
  get size() {
    return this.items.size
  }
  values() {
    return this.items.values()
  }
  claimed(target: number) {
    return this.claims.has(target)
  }
  byTarget(target: number) {
    const id = this.claims.get(target)
    return id === undefined ? undefined : this.items.get(id)
  }
  /** Oldest unsettled interaction of a kind, optionally limited to sequences the host processed. */
  oldest(kind: InteractionKind, match: (p: PendingInteraction) => boolean = () => true) {
    for (const p of this.items.values()) if (p.kind === kind && match(p)) return p
    return undefined
  }
  /**
   * Record a prediction. Returns the stored entry and any entry evicted to respect the bound,
   * or undefined when the target is already claimed.
   */
  add(entry: Omit<PendingInteraction, 'id' | 'createdAt'>, now: number) {
    if (entry.target !== undefined && this.claims.has(entry.target)) return undefined
    let evicted: PendingInteraction | undefined
    if (this.items.size >= this.limit) {
      evicted = this.items.values().next().value
      if (evicted) this.remove(evicted)
    }
    const stored: PendingInteraction = { ...entry, id: this.nextId++, createdAt: now }
    this.items.set(stored.id, stored)
    if (stored.target !== undefined) this.claims.set(stored.target, stored.id)
    this.stats.predicted++
    return { stored, evicted }
  }
  private remove(p: PendingInteraction) {
    this.items.delete(p.id)
    if (p.target !== undefined && this.claims.get(p.target) === p.id) this.claims.delete(p.target)
  }
  /** Settle once. A second settlement of the same entry is ignored and returns false. */
  settle(p: PendingInteraction, outcome: Settlement, now: number) {
    if (this.items.get(p.id) !== p) return false
    this.remove(p)
    if (outcome === 'rejected') this.stats.rejected++
    else {
      this.stats.confirmed++
      const ms = Math.max(0, now - p.createdAt)
      this.stats.lastConfirmMs = ms
      this.stats.confirmMs =
        this.stats.confirmMs === null ? ms : this.stats.confirmMs * 0.8 + ms * 0.2
    }
    return true
  }
  /** Provisional visual mass for an owned cell. */
  massFor(cellId: number) {
    let mass = 0
    for (const p of this.items.values()) if (p.cellId === cellId) mass += p.mass
    return mass
  }
  /** Predicted mass already spent by a cell. Gains never make an action eligible. */
  spentBy(cellId: number) {
    let mass = 0
    for (const p of this.items.values()) if (p.cellId === cellId && p.mass < 0) mass -= p.mass
    return mass
  }
  clear() {
    const all = [...this.items.values()]
    this.items.clear()
    this.claims.clear()
    return all
  }
}
