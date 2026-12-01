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
  | 'tool'

/** Value-only receipt for a completed transition. Positions are in world units. */
export interface ArenaEvent extends Point {
  kind: ArenaEventKind
  owner: number
  cellId: number
  sourceId?: number
  victimOwner?: number
  disrupted?: 'shield' | 'spikes'
  tool?: import('@mutant-io/game-config').CounterTool
  species?: import('@mutant-io/game-config').Species
  radius: number
  fromX: number
  fromY: number
}
