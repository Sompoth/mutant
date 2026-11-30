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

/** Value-only receipt for a completed transition. Positions are in world units. */
export interface ArenaEvent extends Point {
  kind: ArenaEventKind
  owner: number
  cellId: number
  sourceId?: number
  victimOwner?: number
  radius: number
  fromX: number
  fromY: number
}
