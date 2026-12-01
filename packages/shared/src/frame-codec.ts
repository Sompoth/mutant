import type { Cell, Entity } from '@mutant-io/simulation'
import type { ArenaSnapshot, OwnerState } from './multiplayer.js'

/** Frequently repeated cell fields use fixed positions in arena MessagePack frames. */
type CellRow = [
  id: number,
  owner: number,
  x: number,
  y: number,
  radius: number,
  mass: number,
  vx: number,
  vy: number,
  impulseX: number,
  impulseY: number,
  mergeAt: number,
  bornAt: number,
  previousX: number | null,
  previousY: number | null,
  birthX: number | null,
  birthY: number | null,
]
export type ArenaWireFrame = Omit<ArenaSnapshot, 'bodies' | 'self'> & {
  self?: OwnerState
  ownerChanges?: Partial<OwnerState>
  bodies: (Exclude<Entity, Cell> | CellRow)[]
}
export type CellRowCache = WeakMap<Cell, CellRow>
function cellRow(c: Cell, cache?: CellRowCache): CellRow {
  const cached = cache?.get(c)
  if (cached) return cached
  const row: CellRow = [
    c.id,
    c.owner,
    c.x,
    c.y,
    c.radius,
    c.mass,
    c.vx,
    c.vy,
    c.impulseX,
    c.impulseY,
    c.mergeAt,
    c.bornAt,
    c.previousX === c.x ? null : c.previousX,
    c.previousY === c.y ? null : c.previousY,
    c.birthX === c.x ? null : c.birthX,
    c.birthY === c.y ? null : c.birthY,
  ]
  cache?.set(c, row)
  return row
}
/** Each seat compares against detached values from the last frame actually sent. */
export class OwnerDelta {
  private fields = new Map<string, unknown>()
  write(self: OwnerState, baseline: boolean) {
    const patch: Partial<OwnerState> = {}
    for (const [key, value] of Object.entries(self)) {
      const old = this.fields.get(key)
      if (
        !baseline &&
        (old === value ||
          (value &&
            old &&
            typeof value === 'object' &&
            typeof old === 'object' &&
            Object.keys(value).length === Object.keys(old).length &&
            Object.entries(value).every(([k, v]) => (old as Record<string, unknown>)[k] === v)))
      )
        continue
      this.fields.set(key, value && typeof value === 'object' ? { ...value } : value)
      Object.assign(patch, { [key]: value })
    }
    return patch
  }
}
export function encodeArenaFrame(
  frame: ArenaSnapshot,
  cache?: CellRowCache,
  writer?: OwnerDelta,
): ArenaWireFrame {
  const { self, bodies, ...rest } = frame
  const patch = writer?.write(self, frame.baseline)
  return {
    ...rest,
    ...(frame.baseline || !patch
      ? { self }
      : Object.keys(patch).length
        ? { ownerChanges: patch }
        : {}),
    bodies: bodies.map((b) => (b.kind === 'cell' ? cellRow(b, cache) : b)),
  }
}
export function decodeArenaFrame(frame: ArenaWireFrame, previous?: OwnerState): ArenaSnapshot {
  const { ownerChanges, self, ...rest } = frame
  if (!self && !previous) throw new Error('Owner delta before baseline')
  return {
    ...rest,
    self: self ?? { ...previous!, ...ownerChanges },
    bodies: frame.bodies.map((row): Entity => {
      if (!Array.isArray(row)) return row
      const [
        id,
        owner,
        x,
        y,
        radius,
        mass,
        vx,
        vy,
        impulseX,
        impulseY,
        mergeAt,
        bornAt,
        previousX,
        previousY,
        birthX,
        birthY,
      ] = row
      return {
        kind: 'cell',
        id,
        owner,
        x,
        y,
        radius,
        mass,
        vx,
        vy,
        impulseX,
        impulseY,
        mergeAt,
        bornAt,
        previousX: previousX ?? x,
        previousY: previousY ?? y,
        birthX: birthX ?? x,
        birthY: birthY ?? y,
      }
    }),
  }
}
