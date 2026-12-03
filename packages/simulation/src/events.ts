import type { Point } from './entities.js'

export type ArenaEventKind =
  | 'feed'
  | 'consume'
  | 'split'
  | 'merge'
  | 'eject'
  | 'fracture'
  | 'death'
  | 'spawn'
  | 'evolve'
  | 'ability-start'
  | 'ability-end'
  | 'transit'
  | 'tool'

export interface ToolPulse extends Point {
  cellId: number
  radius: number
}

/** Value-only receipt for a completed transition. Positions are in world units. */
export interface ArenaEvent extends Point {
  kind: ArenaEventKind
  owner: number
  cellId: number
  sourceId?: number
  /** Private input acknowledgement, attached only in the acting owner's network view. */
  inputSeq?: number
  objective?: number
  occurredAt?: number
  provisional?: true
  /** Launch tick, including shots absorbed before their first snapshot. */
  ejectedAt?: number
  victimOwner?: number
  finish?: { streak: number; multi: number; revenge: boolean }
  disrupted?: 'shield' | 'spikes' | 'dash'
  cancelledBy?: 'disruptor' | 'wave' | 'aggression'
  pulses?: readonly ToolPulse[]
  pickup?: import('@mutant-io/game-config').ArenaPickup
  tool?: import('@mutant-io/game-config').CounterTool
  species?: import('@mutant-io/game-config').Species
  radius: number
  /** Intermediate Disruptor wall contacts between the origin and the endpoint, in order. */
  ricochets?: Point[]
  fromX: number
  fromY: number
}

export function pulseInView(
  pulse: ToolPulse,
  center: Point,
  halfWidth: number,
  halfHeight: number,
) {
  const dx = Math.max(0, Math.abs(pulse.x - center.x) - halfWidth)
  const dy = Math.max(0, Math.abs(pulse.y - center.y) - halfHeight)
  return dx * dx + dy * dy <= pulse.radius * pulse.radius
}

/** Does the pulse area or any traveled leg of the shot intersect this view? */
export function toolInView(
  event: ArenaEvent,
  center: Point,
  halfWidth: number,
  halfHeight: number,
) {
  if (event.tool !== 'disruptor')
    return event.pulses
      ? event.pulses.some((p) => pulseInView(p, center, halfWidth, halfHeight))
      : pulseInView(event, center, halfWidth, halfHeight)
  const w = halfWidth + event.radius,
    h = halfHeight + event.radius
  let x = event.fromX,
    y = event.fromY
  for (const end of [...(event.ricochets ?? []), event]) {
    const dx = (end.x - x) / 2,
      dy = (end.y - y) / 2
    const cx = center.x - (x + dx),
      cy = center.y - (y + dy)
    // Separating axes of a segment and an axis-aligned rectangle.
    if (
      Math.abs(cx) <= w + Math.abs(dx) &&
      Math.abs(cy) <= h + Math.abs(dy) &&
      Math.abs(cx * dy - cy * dx) <= w * Math.abs(dy) + h * Math.abs(dx)
    )
      return true
    x = end.x
    y = end.y
  }
  return false
}
