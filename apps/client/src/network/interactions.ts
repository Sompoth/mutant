import { arenaConfig, networkConfig as net } from '@mutant-io/game-config'
import type { ArenaSnapshot } from '@mutant-io/shared'
import type { ArenaPickup, CounterTool, Species } from '@mutant-io/game-config'
import type { ArenaEvent, Entity, Pellet, Point } from '@mutant-io/simulation'

export type InteractionKind =
  | 'split'
  | 'feed'
  | 'consume'
  | 'eject'
  | 'fracture'
  | 'ability'
  | 'tool'
  | 'evolve'
  | 'transit'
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
  /** Stable provisional descendant of a manually splitting parent. */
  readonly childId?: number
  /** Food, pellet, hazard or rival cell claimed by the action. */
  readonly target?: number
  /** Copy of the claimed body, used to replay a fracture deterministically. */
  readonly body?: Entity
  readonly pieces?: number
  /** Provisional visual mass added to `cellId`. Never enters the simulation or the HUD. */
  readonly mass: number
  /** The last acknowledged input sequence that may still confirm this action. */
  readonly deadline: number
  readonly pickup?: ArenaPickup
  readonly tool?: CounterTool
  readonly objective?: number
  readonly species?: Species
  readonly aim?: Point
  /** Draw-only projectile of a predicted ejection. */
  readonly projectile?: Pellet
  /** What the client compared for a rival absorption: its view tick and both bodies. */
  readonly claim?: {
    view: number
    /** Commands the host had not acknowledged, and the newest host tick, when claimed. */
    pending: number
    latest: number
    ack: number
    credited: number
    host: { x: number; y: number; vx: number; vy: number; impulseX: number; impulseY: number }
    velocity: { vx: number; vy: number }
    actor: { x: number; y: number; radius: number; mass: number }
    rival: { x: number; y: number; radius: number; mass: number }
  }
  /** Local clock reading at prediction, in ms. */
  readonly createdAt: number
}

/**
 * Why a predicted rival absorption was not confirmed, as far as the client can tell from the
 * frames it received. `taken`: another owner absorbed the cell first. `guarded`: the rival was
 * shielded, protected, defending or phased. `size`: the mass ratio no longer allowed it.
 * `reach`: the host's cells did not overlap enough. `gone`: the rival left view or the arena.
 * `died`: the predicting owner died. `stalled`: no host frame settled it in time.
 */
export type UndoReason =
  | 'taken'
  | 'guarded'
  | 'repelled'
  | 'size'
  | 'reach'
  | 'gone'
  | 'died'
  | 'stalled'
export const undoReasons: readonly UndoReason[] = [
  'taken',
  'guarded',
  'repelled',
  'size',
  'reach',
  'gone',
  'died',
  'stalled',
]

/** Rival-cell absorptions shown before host confirmation. */
export interface EatStats {
  predicted: number
  confirmed: number
  undone: number
  /** Undone first, then confirmed by a later host frame (a visible slip and re-catch). */
  recaught: number
  reasons: Record<UndoReason, number>
}

export interface InteractionStats {
  predicted: number
  confirmed: number
  rejected: number
  /** Smoothed prediction-to-authority delay in ms. Local feedback itself is shown at prediction. */
  confirmMs: number | null
  lastConfirmMs: number | null
  eats: EatStats
}

/** Owns prediction identity, claim-once targets and settlement for every gameplay interaction. */
export class InteractionPredictionManager {
  private nextId = 1
  private readonly items = new Map<number, PendingInteraction>()
  private readonly claims = new Map<number, number>()
  private readonly receipts = new Set<string>()
  private readonly rolledBack = new Map<number, PendingInteraction>()
  readonly stats: InteractionStats = {
    predicted: 0,
    confirmed: 0,
    rejected: 0,
    confirmMs: null,
    lastConfirmMs: null,
    eats: {
      predicted: 0,
      confirmed: 0,
      undone: 0,
      recaught: 0,
      reasons: {
        taken: 0,
        guarded: 0,
        repelled: 0,
        size: 0,
        reach: 0,
        gone: 0,
        died: 0,
        stalled: 0,
      },
    },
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
  toolShown(seq: number) {
    for (const entries of [this.items, this.rolledBack])
      for (const p of entries.values()) if (p.kind === 'tool' && p.seq === seq) return true
    return false
  }
  canPredict(kind: InteractionKind) {
    // Leave room for one parent split per existing cell during a dense food contact.
    const reserved = Math.min(arenaConfig.maxCells, Math.floor(this.limit / 4))
    return this.size < (kind === 'split' ? this.limit : this.limit - reserved)
  }
  add(entry: Omit<PendingInteraction, 'id' | 'createdAt'>, now: number) {
    if (
      !this.canPredict(entry.kind) ||
      (entry.target !== undefined && this.claims.has(entry.target))
    )
      return undefined
    const stored = { ...entry, id: this.nextId++, createdAt: now }
    this.items.set(stored.id, stored)
    if (stored.target !== undefined) this.claims.set(stored.target, stored.id)
    this.stats.predicted++
    if (stored.kind === 'consume') this.stats.eats.predicted++
    return stored
  }
  private remove(p: PendingInteraction) {
    this.items.delete(p.id)
    if (p.target !== undefined && this.claims.get(p.target) === p.id) this.claims.delete(p.target)
  }
  /** Settle once. A second settlement of the same entry is ignored and returns false. */
  settle(p: PendingInteraction, outcome: Settlement, now: number, reason?: UndoReason) {
    if (this.items.get(p.id) !== p) return false
    this.remove(p)
    if (p.kind === 'consume') {
      if (outcome === 'confirmed') this.stats.eats.confirmed++
      else {
        this.stats.eats.undone++
        this.stats.eats.reasons[reason ?? 'reach']++
      }
    }
    if (outcome === 'rejected') {
      this.stats.rejected++
      // A delayed confirmation after timeout must not replay an effect already shown.
      this.rolledBack.set(p.id, p)
      if (this.rolledBack.size > this.limit)
        this.rolledBack.delete(this.rolledBack.keys().next().value!)
    } else {
      this.stats.confirmed++
      const ms = Math.max(0, now - p.createdAt)
      this.stats.lastConfirmMs = ms
      this.stats.confirmMs =
        this.stats.confirmMs === null ? ms : this.stats.confirmMs * 0.8 + ms * 0.2
    }
    return true
  }
  /** Transfer all outstanding actions and visual mass to the descendant admitted by the host. */
  adoptCell(temporary: number, host: number) {
    for (const entries of [this.items, this.rolledBack])
      for (const [id, p] of entries)
        if (p.cellId === temporary) entries.set(id, { ...p, cellId: host })
  }

  private repeated(e: ArenaEvent, predictedContact: boolean) {
    let key: string
    if (e.pickup && e.sourceId !== undefined) key = 'pickup:' + e.sourceId
    else if (e.inputSeq !== undefined) key = `a:${e.owner}:${e.inputSeq}:${e.kind}:${e.cellId}`
    else if (e.kind === 'transit') key = 'gate:' + e.owner + ':' + e.objective + ':' + e.occurredAt
    else if (e.kind === 'death') key = 'death:' + e.cellId
    else if ((e.kind === 'consume' || e.kind === 'merge') && e.sourceId !== undefined)
      key = e.kind + ':' + e.sourceId
    else if (
      (e.kind === 'feed' || e.kind === 'fracture' || e.kind === 'eject') &&
      e.sourceId !== undefined
    )
      key = `b:${e.kind}:${e.sourceId}`
    else return false
    if (this.receipts.has(key)) return true
    // Spiky Carapace also emits fracture, and its attacker can fracture several rivals.
    if (e.kind === 'fracture' && !predictedContact) return false
    this.receipts.add(key)
    if (this.receipts.size > net.maxPredictionHistory * net.maxEventsPerFrame)
      this.receipts.delete(this.receipts.values().next().value!)
    return false
  }

  private match(e: ArenaEvent, ack: number, entries = this.items) {
    if (e.pickup || e.kind === 'feed' || e.kind === 'fracture' || e.kind === 'consume') {
      if (e.sourceId === undefined) return undefined
      if (entries === this.items) return this.byTarget(e.sourceId)
      for (const p of entries.values()) if (p.target === e.sourceId) return p
      return undefined
    }
    if (e.kind === 'transit') {
      for (const p of entries.values())
        if (
          p.kind === 'transit' &&
          p.objective === e.objective &&
          e.occurredAt !== undefined &&
          Math.abs(p.tick - e.occurredAt) <= net.maxPredictionHistory
        )
          return p
      return undefined
    }
    // Unsequenced legacy receipts can settle live predictions, but cannot identify an expired command.
    if (entries !== this.items && e.inputSeq === undefined) return undefined
    for (const p of entries.values()) {
      if (e.inputSeq === undefined ? p.seq > ack : p.seq !== e.inputSeq) continue
      if (e.kind === 'ability-start' && p.kind === 'ability' && p.species === e.species) return p
      if (e.kind === 'evolve' && p.kind === 'evolve' && p.species === e.species) return p
      if (e.kind === 'tool' && p.kind === 'tool' && p.tool === e.tool) return p
      if ((e.kind === 'split' || e.kind === 'eject') && p.kind === e.kind && p.cellId === e.cellId)
        return p
    }
    return undefined
  }

  /** Bind descendants before matching ejections from the same input batch. Split receipts name the actual child. */
  bindSplits(frame: ArenaSnapshot) {
    const bound = new Map<number, number>()
    for (const event of frame.events) {
      if (
        event.kind !== 'split' ||
        event.owner !== frame.self.id ||
        event.inputSeq === undefined ||
        event.sourceId === undefined ||
        event.sourceId === event.cellId
      )
        continue
      const p = this.match(event, frame.ack) ?? this.match(event, frame.ack, this.rolledBack)
      if (p?.childId === undefined) continue
      this.adoptCell(p.childId, event.sourceId)
      bound.set(event.sourceId, p.childId)
    }
    return bound
  }

  /** `classify` explains a rival absorption the host let lapse, from the frame just applied. */
  reconcile(frame: ArenaSnapshot, now: number, classify?: (p: PendingInteraction) => UndoReason) {
    const dispatchable: ArenaEvent[] = []
    const confirmed: { prediction: PendingInteraction; event: ArenaEvent }[] = []
    const rejected: PendingInteraction[] = []
    const reject = (p: PendingInteraction, reason?: UndoReason) => {
      if (this.settle(p, 'rejected', now, reason)) rejected.push(p)
    }
    for (const event of frame.events) {
      const own = event.owner === frame.self.id
      const p = own
        ? (this.match(event, frame.ack) ?? this.match(event, frame.ack, this.rolledBack))
        : event.sourceId === undefined
          ? undefined
          : this.byTarget(event.sourceId)
      if (this.repeated(event, p?.kind === 'fracture')) continue
      if (own) {
        if (p && this.settle(p, 'confirmed', now)) {
          confirmed.push({ prediction: p, event })
          continue
        }
        if (p && this.rolledBack.delete(p.id)) {
          if (p.kind === 'consume') this.stats.eats.recaught++
          confirmed.push({ prediction: p, event })
          continue
        }
      } else if (
        p &&
        (event.pickup ||
          event.kind === 'feed' ||
          event.kind === 'fracture' ||
          event.kind === 'consume')
      )
        reject(p, 'taken')
      dispatchable.push(event)
    }
    for (const p of this.items.values())
      if (frame.self.diedAt !== null) reject(p, 'died')
      else if (frame.ack >= p.deadline)
        reject(p, p.kind === 'consume' && classify ? classify(p) : undefined)
    return { confirmed, rejected, dispatchable }
  }

  expire(now: number) {
    const rejected: PendingInteraction[] = []
    const cutoff = now - net.interactionTimeoutSeconds * 1000
    for (const p of this.items.values()) {
      if (p.createdAt >= cutoff) break
      this.settle(p, 'rejected', now, 'stalled')
      rejected.push(p)
    }
    return rejected
  }
  clear() {
    const all = [...this.items.values()]
    this.items.clear()
    this.claims.clear()
    this.receipts.clear()
    this.rolledBack.clear()
    return all
  }
}
