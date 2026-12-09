import type { Appearance } from '@mutant-io/game-config'
import type { GuestProfile, LifeStats } from './progression.js'
export type Privacy = 'public' | 'friends' | 'private'
export type Presence = 'online' | 'offline' | 'in-game' | 'hidden'
export interface PlayerCard {
  username: string | null
  label: string
  avatar: string
}
export interface LobbyAccount {
  /** Present only for a currently authenticated session. */
  duel: { rank: string; rating: number } | null
  clans: boolean
}
export interface LobbyOverview extends LobbyAccount {
  season: string
  seasons?: import('./seasons.js').SeasonOverview
  placementTarget: number
  placements: number
  /** Scheduled events from the last 72 hours to the next 14 days. Public, the same for every player. */
  seasonalEvents?: import('./seasonal-events.js').SeasonalEventSummary[]
  serverTime?: string
  player: PlayerCard | null
  progress: Pick<
    GuestProfile,
    'day' | 'level' | 'xp' | 'coins' | 'crystals' | 'equipped' | 'missions' | 'login'
  > | null
}
export interface SocialMe extends PlayerCard {
  visibility: Privacy
  show_presence: boolean
  accept_requests: boolean
  registered: boolean
  google: boolean
  emailEnabled: boolean
  googleEnabled: boolean
  clans: boolean
}
export interface HistoryRow {
  id: string
  mode: 'public' | 'private'
  ended_at: string
  seconds: number
  peak: number
  humans: number
  bots: number
  rank: number | null
  species: string[]
  mutations: string[] | null
  abilities: Record<string, number> | null
  ability_casts: number | null
  cause: string | null
  coins: number
  xp: number
}
export interface HistoryPage {
  rows: HistoryRow[]
  next: string | null
}
export interface FieldProfile {
  competitive?: { season: string; rank: string; rating: number; games: number }
  player: PlayerCard
  level: number
  xp: number
  equipped: Appearance
  stats: LifeStats
  achievements: string[]
  favorite: string | null
  recent: HistoryRow[]
}
export type GroupKind = 'party' | 'clan'
export type GroupRole = 'leader' | 'officer' | 'member'
export interface GroupView {
  id: string
  name: string | null
  /** Clans only: the permanent number assigned at creation. */
  number?: number
  /** Clans only: the catalog logo shown in the arena, if any. */
  logo?: string | null
  /** Clans only: the custom logo upload shown when no catalog logo is selected. */
  customLogo?: string | null
  /** Clans only: catalog logos the clan owns. */
  ownedLogos?: string[]
  /** Clans only: the viewer's unused custom-logo upload credits. */
  logoCredits?: number
  /**
   * Clans only: admin-uploaded logo art on sale, plus retired art the clan owns. Its image is
   * served at `clan-logo/<id>`; `logo` names the art when it is shown.
   */
  logoArt?: { id: string; label: string; price: number }[]
  kind: GroupKind
  members: (PlayerCard & { role: GroupRole; ready: boolean; presence: Presence })[]
  applications: PlayerCard[]
  stats: { matches: number; absorbed: number } | null
}
export interface SocialList {
  friends: (PlayerCard & { presence: Presence; joinable: boolean })[]
  incoming: PlayerCard[]
  outgoing: PlayerCard[]
  blocked: PlayerCard[]
  notices: { id: string; kind: string; actor: string | null; seen: boolean }[]
  offers: {
    id: string
    kind: GroupKind
    name: string | null
    sender: string
    application: boolean
  }[]
  party: GroupView | null
  clan: GroupView | null
}
export type FieldEntry =
  | { kind: 'public'; id: string }
  | { kind: 'invite'; id: string; ticket: string }
export interface ObserverView {
  name: string
  size: number
  tick: number
  x: number
  y: number
  field: { id: number; kind: 'food' | 'pellet' | 'hazard'; x: number; y: number; r: number }[]
  roster: { id: number; name: string; mass: number }[]
  cells: { id: number; owner: number; x: number; y: number; r: number; species: string | null }[]
}
/**
 * The clan mark shown above a member's cells. `image` is a custom logo upload, served at
 * `/arena-net/social/clan-logo/<image>`; `logo` a catalog logo ID. With neither, `name` is shown.
 */
export interface ClanMark {
  number: number
  name: string
  logo?: string
  image?: string
}
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
export function isClanMark(value: unknown): value is ClanMark {
  if (!value || typeof value !== 'object') return false
  const m = value as Record<string, unknown>
  return (
    Number.isSafeInteger(m.number) &&
    (m.number as number) > 0 &&
    typeof m.name === 'string' &&
    m.name.length > 0 &&
    m.name.length <= 24 &&
    (m.logo === undefined || (typeof m.logo === 'string' && /^[a-z-]{1,24}$/.test(m.logo))) &&
    (m.image === undefined || (typeof m.image === 'string' && uuidPattern.test(m.image)))
  )
}
