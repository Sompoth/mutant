import {
  arenaConfig,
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

export const ARENA_PROTOCOL = 7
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
    species: Species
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
export interface RoomStandings {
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
function steering(value: unknown): value is Steering {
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
    value.mode === 'target' &&
    value.x >= 0 &&
    value.y >= 0 &&
    value.x <= arenaConfig.size &&
    value.y <= arenaConfig.size
  )
}
export function isInputFrame(value: unknown): value is InputFrame {
  return (
    record(value) &&
    keys(value, [
      'v',
      'seq',
      'steering',
      'split',
      'eject',
      'evolve',
      'cycle',
      'ability',
      'tool',
      'buyTool',
    ]) &&
    value.v === ARENA_PROTOCOL &&
    typeof value.seq === 'number' &&
    Number.isSafeInteger(value.seq) &&
    value.seq > 0 &&
    steering(value.steering) &&
    (value.tool === undefined || isCounterTool(value.tool)) &&
    (value.buyTool === undefined || isCounterTool(value.buyTool)) &&
    (value.cycle === undefined || typeof value.cycle === 'boolean') &&
    (value.evolve === undefined || isSpecies(value.evolve)) &&
    (value.ability === undefined || typeof value.ability === 'boolean') &&
    (value.split === undefined || typeof value.split === 'boolean') &&
    (value.eject === undefined || typeof value.eject === 'boolean')
  )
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
export function guestName(raw: string | undefined, id: number) {
  const clean = (raw ?? '')
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N} _-]/gu, '')
    .trim()
    .replace(/\s+/g, ' ')
  return Array.from(clean).slice(0, 18).join('').trim() || 'Guest ' + id
}
