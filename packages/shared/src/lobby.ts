import { networkConfig, type WorldEventKind, type CompetitiveMode } from '@mutant-io/game-config'

import { restrictedName } from './names.js'
export const PRIVATE_ARENA = 'private_arena'
export const lobbyLimits = {
  minCapacity: 2,
  maxCapacity: networkConfig.capacity,
  passwordLength: 64,
  nameLength: 32,
} as const
export type EventFrequency = 'off' | 'standard' | 'frequent'
export interface PrivateSettings {
  name: string
  capacity: number
  bots: boolean
  frequency: EventFrequency
  allowFriends?: boolean
  spectators?: boolean
  protectionSeconds?: number
  password: string
}
export const defaultPrivateSettings: PrivateSettings = {
  name: 'Private basin',
  capacity: 8,
  bots: true,
  frequency: 'standard',
  allowFriends: false,
  spectators: false,
  protectionSeconds: networkConfig.protectionSeconds,
  password: '',
}
export interface LobbyRoom {
  id: string
  name: string
  region: string | null
  humans: number
  bots: number
  capacity: number
  event?: { kind: WorldEventKind; phase: 'announced' | 'active' | 'ending' }
  full: boolean
}
export interface DirectoryView {
  rankedQueue?: true
  survivalQueue?: true
  survivalPlayers?: number
  duoQueue?: true
  teamWarsPlayers?: number
  competitiveModes?: readonly CompetitiveMode[]
  rooms: LobbyRoom[]
  humans: number
  bots: number
}
export interface PrivateRoomInfo {
  code: string
  name: string
  host: boolean
  members?: { id: number; name: string; canBan: boolean }[]
}
export type Launch =
  | { kind: 'quick' }
  | { kind: 'competitive'; mode: CompetitiveMode }
  | { kind: 'public'; id: string }
  | { kind: 'create'; settings: PrivateSettings }
  | { kind: 'invite'; code: string; password: string }
export const signalLabels = { wave: 'Hello!', regroup: 'Regroup', gg: 'Good game!' } as const
export type Signal = keyof typeof signalLabels
export function isSignal(value: unknown): value is Signal {
  return typeof value === 'string' && Object.hasOwn(signalLabels, value)
}
export interface ArenaSignal {
  owner: number
  name: string
  signal: Signal
  until: number
}
export function validCode(code: string) {
  return /^[A-Z2-9]{6}$/.test(code)
}
export function validPrivateSettings(value: unknown): value is PrivateSettings {
  if (!value || typeof value !== 'object') return false
  const s = value as Partial<PrivateSettings>
  return (
    Object.keys(s).every((k) => Object.hasOwn(defaultPrivateSettings, k)) &&
    typeof s.name === 'string' &&
    s.name.trim().length > 0 &&
    !restrictedName(s.name) &&
    s.name.length <= lobbyLimits.nameLength &&
    !/[\p{C}]/u.test(s.name) &&
    typeof s.capacity === 'number' &&
    Number.isInteger(s.capacity) &&
    s.capacity >= lobbyLimits.minCapacity &&
    s.capacity <= lobbyLimits.maxCapacity &&
    typeof s.bots === 'boolean' &&
    (s.allowFriends === undefined || typeof s.allowFriends === 'boolean') &&
    (s.spectators === undefined || typeof s.spectators === 'boolean') &&
    (s.protectionSeconds === undefined || [0, 3, 5, 10].includes(s.protectionSeconds)) &&
    (s.frequency === 'off' || s.frequency === 'standard' || s.frequency === 'frequent') &&
    typeof s.password === 'string' &&
    s.password.length <= lobbyLimits.passwordLength
  )
}
