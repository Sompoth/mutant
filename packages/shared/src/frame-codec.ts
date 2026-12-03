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
type FoodRow = [
  kind: 'f',
  id: number,
  x: number,
  y: number,
  radius: number,
  mass: number,
  eventId?: number | null,
  movedAt?: number | null,
  pickup?: import('@mutant-io/game-config').ArenaPickup,
]
type MotionFields = [
  id: number,
  x: number,
  y: number,
  radius: number,
  mass: number,
  vx: number,
  vy: number,
  previousX: number | null,
  previousY: number | null,
]
type HazardRow = [kind: 'h', ...motion: MotionFields]
type PelletRow = [
  kind: 'p',
  ...motion: MotionFields,
  owner: number,
  edibleByOwnerAt: number,
  expiresAt: number,
  pullSpeed?: number,
]
type BodyRow = CellRow | FoodRow | HazardRow | PelletRow
type Sparse =
  | 'baseline'
  | 'worldEvent'
  | 'participation'
  | 'removed'
  | 'forms'
  | 'guards'
  | 'events'
  | 'distortion'
export type ArenaWireFrame = Omit<ArenaSnapshot, 'bodies' | 'self' | Sparse> &
  Partial<Pick<ArenaSnapshot, Sparse>> & {
    self?: OwnerState
    ownerChanges?: Partial<OwnerState>
    bodies?: BodyRow[]
  }
export type BodyRowCache = WeakMap<Entity, BodyRow>
function cellRow(c: Cell): CellRow {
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
  return row
}
function bodyRow(b: Entity, cache?: BodyRowCache): BodyRow {
  const cached = cache?.get(b)
  if (cached) return cached
  const row = encodeBody(b)
  cache?.set(b, row)
  return row
}
function encodeBody(b: Entity): BodyRow {
  if (b.kind === 'cell') return cellRow(b)
  if (b.kind === 'food') {
    const row: FoodRow = ['f', b.id, b.x, b.y, b.radius, b.mass]
    if (b.eventId !== undefined || b.movedAt !== undefined || b.pickup) row.push(b.eventId ?? null)
    if (b.movedAt !== undefined || b.pickup) row.push(b.movedAt ?? null)
    if (b.pickup) row.push(b.pickup)
    return row
  }
  const px = b.x === b.previousX ? null : b.previousX,
    py = b.y === b.previousY ? null : b.previousY
  if (b.kind === 'hazard') return ['h', b.id, b.x, b.y, b.radius, b.mass, b.vx, b.vy, px, py]
  const row: PelletRow = [
    'p',
    b.id,
    b.x,
    b.y,
    b.radius,
    b.mass,
    b.vx,
    b.vy,
    px,
    py,
    b.owner,
    b.edibleByOwnerAt,
    b.expiresAt,
  ]
  if (b.pullSpeed !== undefined) row.push(b.pullSpeed)
  return row
}
function decodeBody(row: BodyRow): Entity {
  if (row[0] === 'f') {
    const [, id, x, y, radius, mass, eventId, movedAt, pickup] = row
    return {
      kind: 'food',
      id,
      x,
      y,
      radius,
      mass,
      ...(eventId == null ? {} : { eventId }),
      ...(movedAt == null ? {} : { movedAt }),
      ...(pickup ? { pickup } : {}),
    }
  }
  if (row[0] === 'h' || row[0] === 'p') {
    const [, id, x, y, radius, mass, vx, vy, px, py] = row
    const moving = { id, x, y, radius, mass, vx, vy, previousX: px ?? x, previousY: py ?? y }
    if (row[0] === 'h') return { kind: 'hazard', ...moving }
    return {
      kind: 'pellet',
      ...moving,
      owner: row[10],
      edibleByOwnerAt: row[11],
      expiresAt: row[12],
      ...(row[13] === undefined ? {} : { pullSpeed: row[13] }),
    }
  }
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
    px,
    py,
    bx,
    by,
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
    previousX: px ?? x,
    previousY: py ?? y,
    birthX: bx ?? x,
    birthY: by ?? y,
  }
}

/** Each seat compares against detached values from the last frame actually sent. */
export class FrameDelta {
  private world: ArenaSnapshot['worldEvent'] | undefined
  worldChanged(state: ArenaSnapshot['worldEvent'], baseline: boolean) {
    // WorldEvents replaces its public record at each transition.
    const changed = baseline || this.world !== state
    this.world = state
    return changed
  }
  private participation: ArenaSnapshot['participation'] = null
  participationChanged(value: ArenaSnapshot['participation'], baseline: boolean) {
    const last = this.participation
    this.participation = value
    if (baseline) return value !== null
    if (!value || !last) return value !== last
    return (
      value.goldCollected !== last.goldCollected ||
      value.massGained !== last.massGained ||
      value.exposureTicks !== last.exposureTicks ||
      value.massDrained !== last.massDrained ||
      value.points !== last.points ||
      value.qualified !== last.qualified ||
      value.gateReadyAt !== last.gateReadyAt
    )
  }
  private fields = new Map<string, unknown>()
  write(self: OwnerState, baseline: boolean) {
    if (baseline) this.fields.clear()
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
  cache?: BodyRowCache,
  writer?: FrameDelta,
): ArenaWireFrame {
  const {
    self,
    bodies,
    baseline,
    worldEvent,
    participation,
    removed,
    events,
    forms,
    guards,
    distortion,
    ...header
  } = frame
  const patch = writer?.write(self, baseline)
  return {
    ...header,
    ...(baseline ? { baseline: true } : {}),
    ...(baseline || !patch ? { self } : Object.keys(patch).length ? { ownerChanges: patch } : {}),
    ...(!writer || writer.worldChanged(worldEvent, baseline) ? { worldEvent } : {}),
    ...((
      writer
        ? writer.participationChanged(participation, baseline)
        : participation !== null || !baseline
    )
      ? { participation }
      : {}),
    ...(bodies.length ? { bodies: bodies.map((b) => bodyRow(b, cache)) } : {}),
    ...(removed.length ? { removed } : {}),
    ...(events.length ? { events } : {}),
    ...(forms.length ? { forms } : {}),
    ...(guards.length ? { guards } : {}),
    ...(distortion ? { distortion } : {}),
  }
}
export function decodeArenaFrame(
  frame: ArenaWireFrame,
  previous?: Pick<ArenaSnapshot, 'worldEvent' | 'self'> &
    Partial<Pick<ArenaSnapshot, 'participation'>>,
): ArenaSnapshot {
  const { ownerChanges, self, bodies, ...rest } = frame
  const last = frame.baseline ? undefined : previous
  const worldEvent = frame.worldEvent ?? last?.worldEvent
  if (!worldEvent || (!self && !last)) throw new Error('Frame delta before baseline')
  return {
    ...rest,
    baseline: frame.baseline ?? false,
    worldEvent,
    self: self ?? { ...last!.self, ...ownerChanges },
    bodies: bodies?.map(decodeBody) ?? [],
    participation:
      frame.participation === undefined ? (last?.participation ?? null) : frame.participation,
    removed: frame.removed ?? [],
    events: frame.events ?? [],
    forms: frame.forms ?? [],
    guards: frame.guards ?? [],
    distortion: frame.distortion ?? false,
  }
}
