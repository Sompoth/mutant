import {
  arenaConfig,
  networkConfig,
  simulationConfig,
  isSpecies,
  isCounterTool,
  type Appearance,
  type Species,
  type BotDifficulty,
  type BotPersonality,
} from '@mutant-io/game-config'
import type {
  Participation,
  WorldEventState,
  ArenaEvent,
  Entity,
  Player,
  PlayerInput,
  Steering,
} from '@mutant-io/simulation'

/** Version 12 adds branching forms and authoritative arena objectives. */
export const ARENA_PROTOCOL = 13
export const ARENA_ROOM = 'public_arena'
export interface InputFrame extends PlayerInput {
  v: number
  seq: number
}
export type BotActivity =
  | 'forage'
  | 'explore'
  | 'hunt'
  | 'split attack'
  | 'flee'
  | 'regroup'
  | 'avoid hazard'
  | 'line up hazard'
  | 'push hazard'
  | 'leave edge'
  | 'seek gold'
  | 'contest objective'
  | 'patrol event'
  | 'escape anomaly'
export interface BotObservation {
  id: number
  personality: BotPersonality
  difficulty: BotDifficulty
  activity: BotActivity
}
export interface Ranking {
  id: number
  name: string
  mass: number
  bot?: true
}
export type OwnerState = Omit<Player, 'cells'>
export type FoodMove = [id: number, x: number, y: number]
export interface ArenaSnapshot {
  v: number
  tick: number
  ack: number
  heldTicks?: number
  sentAt?: number
  timing?: {
    tickHz: number
    tickMs: number
    queuedBytes?: number
    skipped: number
    congested?: boolean
  }
  baseline: boolean
  reconnectSeconds?: number
  eventTools?: true
  worldEvent: WorldEventState
  participation: Participation | null
  botDiagnostics?: true
  botCellsEaten?: number
  self: OwnerState
  bodies: Entity[]
  movedFood?: FoodMove[]
  removed: number[]
  events: ArenaEvent[]
  forms: {
    id: number
    species: Species | null
    fieldSpecies?: Species
    revealedUntil: number
    abilityStartedAt: number
    abilityUntil: number
    abilityAim?: { x: number; y: number }
  }[]
  appearances?: { id: number; equipped: Appearance }[]
  progress?: import('./progression.js').SaveStatus
  distortion: boolean
  guards: number[]
}
export interface PublicBounty {
  survivalFood: number
  owner: number
  until: number
  x: number
  y: number
}
export interface RoomStandings {
  bounty?: PublicBounty
  connected: number
  bots?: number
  rows: Ranking[]
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function keys(value: Record<string, unknown>, allowed: readonly string[]) {
  return Object.keys(value).every((key) => allowed.includes(key))
}
function steering(value: unknown, size: number): value is Steering {
  if (!record(value)) return false
  if (value.mode === 'idle') return keys(value, ['mode'])
  if (
    !keys(value, ['mode', 'x', 'y']) ||
    typeof value.x !== 'number' ||
    typeof value.y !== 'number' ||
    !Number.isFinite(value.x) ||
    !Number.isFinite(value.y)
  )
    return false
  if (value.mode === 'direction') return Math.hypot(value.x, value.y) <= 1.000001
  return (
    value.mode === 'target' && value.x >= 0 && value.y >= 0 && value.x <= size && value.y <= size
  )
}
export function isInputFrame(value: unknown, size: number = arenaConfig.size): value is InputFrame {
  return (
    record(value) &&
    keys(value, [
      'v',
      'seq',
      'steering',
      'split',
      'eject',
      'ejectTarget',
      'toolTarget',
      'evolve',
      'cycle',
      'ability',
      'tool',
      'buyTool',
      'buyAbility',
      'view',
    ]) &&
    value.v === ARENA_PROTOCOL &&
    typeof value.seq === 'number' &&
    Number.isSafeInteger(value.seq) &&
    value.seq > 0 &&
    steering(value.steering, size) &&
    (value.tool === undefined || isCounterTool(value.tool)) &&
    (value.buyTool === undefined || isCounterTool(value.buyTool)) &&
    (value.buyAbility === undefined || isSpecies(value.buyAbility)) &&
    (value.cycle === undefined || typeof value.cycle === 'boolean') &&
    (value.evolve === undefined || isSpecies(value.evolve)) &&
    (value.ability === undefined || typeof value.ability === 'boolean') &&
    (value.split === undefined || typeof value.split === 'boolean') &&
    (value.eject === undefined || typeof value.eject === 'boolean') &&
    (value.toolTarget === undefined ||
      (value.tool === 'disruptor' &&
        record(value.toolTarget) &&
        keys(value.toolTarget, ['x', 'y']) &&
        steering({ ...value.toolTarget, mode: 'target' }, size))) &&
    (value.ejectTarget === undefined ||
      (value.eject === true &&
        record(value.ejectTarget) &&
        keys(value.ejectTarget, ['x', 'y']) &&
        steering({ ...value.ejectTarget, mode: 'target' }, size))) &&
    (value.view === undefined || viewTick(value.view))
  )
}
function viewTick(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
export function sameSteering(a: Steering, b: Steering) {
  return (
    a.mode === b.mode && (a.mode === 'idle' || (b.mode !== 'idle' && a.x === b.x && a.y === b.y))
  )
}
export function hasInputAction(i: PlayerInput) {
  return !!(
    i.split ||
    i.eject ||
    i.evolve ||
    i.cycle ||
    i.ability ||
    i.buyAbility ||
    i.tool ||
    i.buyTool
  )
}
// At most one ordinary transmission batch of cursor drift while the camera follows a moving cell.
const cursorBatchTravel =
  (arenaConfig.speedAtStartMass * networkConfig.inputBatchTicks) / simulationConfig.ticksPerSecond

/** A missing input interval has already been simulated by the host. During a continuous mouse
 * sweep an intermediate target can be acknowledged against that interval. Preserve the newest
 * target, actions, changes of mode, reversals and discontinuous mouse jumps. */
export function creditsHeldInput(held: Steering, head: InputFrame, next: InputFrame | undefined) {
  if (hasInputAction(head)) return false
  const cursor = head.steering
  if (sameSteering(held, cursor)) return true
  if (
    held.mode !== 'target' ||
    cursor.mode !== 'target' ||
    next?.steering.mode !== 'target' ||
    next.seq !== head.seq + 1 ||
    hasInputAction(next)
  )
    return false
  const dx = cursor.x - held.x,
    dy = cursor.y - held.y
  const nx = next.steering.x - cursor.x,
    ny = next.steering.y - cursor.y
  return (
    dx * nx + dy * ny >= 0 &&
    Math.hypot(dx, dy) <= cursorBatchTravel &&
    Math.hypot(nx, ny) <= cursorBatchTravel
  )
}
export interface ControlBatch {
  first: number
  /** Presentation tick of the first step. Each later step is one tick newer. */
  view?: number
  steps: (Omit<PlayerInput, 'view'> | null)[]
}
export function packControls(frames: readonly InputFrame[]): ControlBatch {
  const view = frames[0]!.view
  return {
    first: frames[0]!.seq,
    // The v9 batch can represent only consecutive presentation ticks. During a render stall
    // preserve every command and omit the optional hint instead of inventing historical views.
    ...(view !== undefined && frames.every((frame, i) => frame.view === view + i) ? { view } : {}),
    steps: frames.map(({ v, seq, view, ...input }, i) => {
      void v
      void seq
      void view
      if (i && !hasInputAction(input) && sameSteering(input.steering, frames[i - 1]!.steering))
        return null
      return input
    }),
  }
}
export function unpackControls(
  value: unknown,
  size: number = arenaConfig.size,
): InputFrame[] | undefined {
  if (
    !record(value) ||
    !keys(value, ['first', 'steps', 'view']) ||
    (value.view !== undefined && !viewTick(value.view)) ||
    typeof value.first !== 'number' ||
    !Number.isSafeInteger(value.first) ||
    value.first < 1 ||
    !Array.isArray(value.steps) ||
    !value.steps.length ||
    value.steps.length > networkConfig.inputBatchTicks
  )
    return
  const out: InputFrame[] = []
  for (const entry of value.steps) {
    const last = out.at(-1)
    if (entry === null && !last) return
    if (entry !== null && (!record(entry) || 'seq' in entry || 'v' in entry || 'view' in entry))
      return
    const cmd = {
      ...(entry === null ? { steering: last!.steering } : entry),
      ...(typeof value.view === 'number' ? { view: value.view + out.length } : {}),
      seq: value.first + out.length,
      v: ARENA_PROTOCOL,
    }
    if (!isInputFrame(cmd, size)) return
    out.push(cmd)
  }
  return out
}
export function validJoin(
  value: unknown,
): value is { v: number; nickname?: string; credential?: string } {
  return (
    record(value) &&
    keys(value, ['v', 'nickname', 'credential']) &&
    (value.credential === undefined ||
      (typeof value.credential === 'string' && /^[0-9a-f]{64}$/.test(value.credential))) &&
    value.v === ARENA_PROTOCOL &&
    (value.nickname === undefined ||
      (typeof value.nickname === 'string' && value.nickname.length <= 64))
  )
}
import { restrictedName } from './names.js'
export function guestName(raw: string | undefined, id: number) {
  const clean = (raw ?? '')
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N} _-]/gu, '')
    .trim()
    .replace(/\s+/g, ' ')
  const name = Array.from(clean).slice(0, 18).join('').trim()
  return name && !restrictedName(name) ? name : 'Guest ' + id
}
