import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { matchMaker } from '@colyseus/core'
import type { CompetitiveMode } from '@mutant-io/game-config'
import { AccountError } from './progression/contracts.js'
import { isIP } from 'node:net'
import {
  lobbyLimits,
  PRIVATE_ARENA,
  defaultPrivateSettings,
  type ObserverView,
  validCode,
  validPrivateSettings,
  type DirectoryView,
  type LobbyRoom,
  type PrivateSettings,
} from '@mutant-io/shared'

type Rules = Omit<PrivateSettings, 'password'> & {
  code: string
  digest: Buffer | null
  group?: string
}
type Grant = {
  expires: number
  rules?: Rules
  roomId?: string
  host?: boolean
  issuer?: string
  account?: string
  group?: string
}
interface SocialRoom {
  owner(account: string): { host: boolean } | undefined
  banned(account: string): boolean
  observe?(x: number, y: number, follow: number): ObserverView
}
type Listing = {
  competitive?: boolean
  read: () => LobbyRoom
  rules: Rules | undefined
  social?: SocialRoom
}
class LobbyError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}
export const grantLifetimeMs = 30_000
const maxPrivateRooms = 128
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
async function readBody(request: IncomingMessage): Promise<unknown> {
  if (!request.headers['content-type']?.startsWith('application/json'))
    throw new LobbyError(415, 'Send a JSON request.')
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    const bytes = Buffer.from(chunk as Uint8Array)
    size += bytes.length
    if (size > 1024) throw new LobbyError(413, 'Room options are too long.')
    chunks.push(bytes)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString()) as unknown
  } catch {
    throw new LobbyError(400, 'Invalid room options.')
  }
}
export class LobbyDirectory {
  constructor(
    private capacity?: number,
    private trustedProxy = false,
    private previewModes: readonly CompetitiveMode[] = [],
  ) {}
  rankedAvailable = false
  survivalAvailable = false
  survivalPlayers?: number
  duoAvailable = false
  teamWarsPlayers?: number
  partyEligible?: (group: string, account: string) => Promise<boolean>
  private rooms = new Map<string, Listing>()
  get roomCount() {
    return this.rooms.size
  }
  occupancy() {
    const { humans, bots } = this.list()
    return { rooms: this.rooms.size, connectedHumans: humans, livingBots: bots }
  }
  private launches = new Map<
    string,
    { id: string; accounts: Map<string, string>; expires: number; published: boolean }
  >()
  private watchers = new Map<string, { room: string; expires: number; viewId: string }>()
  private invites = new Map<string, { from: string; to: string; room: string; expires: number }>()
  private grants = new Map<string, Grant>()
  private attempts = new Map<string, { count: number; until: number }>()
  private key = randomBytes(32)
  readonly region = process.env.ARENA_REGION?.trim() || null
  register(
    id: string,
    read: Listing['read'],
    rules?: Rules,
    social?: SocialRoom,
    competitive = false,
  ) {
    this.rooms.set(id, { read, rules, competitive, ...(social ? { social } : {}) })
  }
  remove(id: string) {
    this.rooms.delete(id)
    for (const [key, grant] of this.grants) if (grant.roomId === id) this.grants.delete(key)
  }
  private sweep() {
    const now = Date.now()
    for (const [key, g] of this.grants) if (g.expires <= now) this.grants.delete(key)
    for (const [id, l] of this.launches) if (l.expires <= now) this.launches.delete(id)
    for (const [id, w] of this.watchers) if (w.expires <= now) this.watchers.delete(id)
    for (const [id, i] of this.invites) if (i.expires <= now) this.invites.delete(id)
    for (const [key, a] of this.attempts) if (a.until <= now) this.attempts.delete(key)
  }
  private grant(value: Omit<Grant, 'expires'>) {
    const ticket = randomBytes(24).toString('hex')
    this.grants.set(ticket, { ...value, expires: Date.now() + grantLifetimeMs })
    return ticket
  }
  private digest(code: string, password: string) {
    return createHmac('sha256', this.key).update(code).update('\0').update(password).digest()
  }
  private prepare(settings: PrivateSettings, group?: string) {
    const codes = new Set(
      [...this.rooms.values(), ...this.grants.values()].map((r) => r.rules?.code).filter(Boolean),
    )
    if (codes.size >= maxPrivateRooms)
      throw new LobbyError(503, 'Private rooms are busy. Try again shortly.')
    let code: string
    do {
      code = Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join('')
    } while (codes.has(code))
    const { password, ...options } = settings
    return {
      ticket: this.grant({
        rules: {
          ...options,
          ...(group ? { group } : {}),
          name: options.name.trim(),
          code,
          digest: password ? this.digest(code, password) : null,
        },
      }),
    }
  }
  hasTicket(ticket: unknown) {
    const g = typeof ticket === 'string' && this.grants.get(ticket)
    return !!g && g.expires > Date.now()
  }
  claimCreation(ticket: unknown, roomId: string) {
    if (typeof ticket !== 'string' || !this.hasTicket(ticket)) return
    const grant = this.grants.get(ticket)!
    if (!grant.rules || grant.roomId) return
    grant.roomId = roomId
    grant.host = true
    const rules = grant.rules
    delete grant.rules
    return rules
  }
  admit(ticket: unknown, roomId: string, account?: string) {
    if (typeof ticket !== 'string' || !this.hasTicket(ticket)) return
    const grant = this.grants.get(ticket)!
    const listing = this.rooms.get(roomId)
    if (
      grant.roomId !== roomId ||
      (grant.account && grant.account !== account) ||
      (grant.issuer && !listing?.social?.owner(grant.issuer)?.host) ||
      (grant.group && !this.launches.get(grant.group)?.published) ||
      (listing?.rules?.group && grant.group !== listing.rules.group)
    )
      return
    this.grants.delete(ticket)
    return { host: grant.host === true }
  }
  where(account: string) {
    for (const [id, r] of this.rooms) {
      const seat = r.social?.owner(account)
      if (seat)
        return {
          id,
          host: seat.host,
          private: !!r.rules,
          joinable:
            seat.host &&
            !!r.rules?.allowFriends &&
            !r.rules.group &&
            !r.rules.digest &&
            !r.read().full,
        }
    }
    return undefined
  }
  async reserveParty(group: string, accounts: string[], leader: string) {
    this.sweep()
    if (
      this.launches.has(group) ||
      this.grants.size + accounts.length >= 2048 ||
      accounts.length > (this.capacity ?? lobbyLimits.maxCapacity)
    )
      throw new AccountError(409, 'Party seats are unavailable.')
    const { ticket } = this.prepare(
      {
        ...defaultPrivateSettings,
        name: 'Party basin',
        capacity: accounts.length,
        spectators: false,
      },
      group,
    )
    let room
    try {
      room = await matchMaker.createRoom(PRIVATE_ARENA, { ticket })
    } finally {
      this.grants.delete(ticket)
    }
    const seats = new Map(
      accounts.map((account) => [
        account,
        this.grant({ roomId: room.roomId, account, group, host: account === leader }),
      ]),
    )
    const reservation = {
      id: room.roomId,
      accounts: seats,
      expires: Date.now() + grantLifetimeMs,
      published: false,
    }
    this.launches.set(group, reservation)
    return {
      publish: () => {
        reservation.published = true
      },
      cancel: () => {
        if (this.launches.get(group) === reservation) this.cancelReservation(group)
      },
    }
  }
  cancelReservation(group: string) {
    const l = this.launches.get(group)
    if (l) {
      for (const ticket of l.accounts.values()) this.grants.delete(ticket)
      this.launches.delete(group)
    }
  }
  partyEntry(group: string, account: string) {
    this.sweep()
    const l = this.launches.get(group),
      ticket = l?.accounts.get(account)
    return l?.published && ticket && this.hasTicket(ticket)
      ? { kind: 'invite', id: l.id, ticket }
      : null
  }
  revokeContact(a: string, b: string, blocked: boolean) {
    this.invites.delete(a + '/' + b)
    this.invites.delete(b + '/' + a)
    for (const [ticket, g] of this.grants)
      if ((g.issuer === a && g.account === b) || (g.issuer === b && g.account === a))
        this.grants.delete(ticket)
    if (blocked)
      for (const [id, r] of this.launches)
        if (r.accounts.has(a) && r.accounts.has(b)) this.cancelReservation(id)
  }
  inviteFriend(owner: string, target: string) {
    this.sweep()
    const room = this.where(owner),
      listing = room && this.rooms.get(room.id)
    if (
      !room?.host ||
      !listing?.rules ||
      listing.rules.group ||
      listing.read().full ||
      listing.social?.banned(target)
    )
      throw new AccountError(403, 'Only a private room host can send this invitation.')
    if (this.invites.size >= 2048) throw new AccountError(429, 'Too many active invitations.')
    this.invites.set(owner + '/' + target, {
      from: owner,
      to: target,
      room: room.id,
      expires: Date.now() + 120000,
    })
  }
  joinFriend(account: string, friend: string, displayPresence = true) {
    this.sweep()
    const room = this.where(friend),
      listing = room && this.rooms.get(room.id),
      invite = this.invites.get(friend + '/' + account)
    if (
      !room ||
      !listing?.rules ||
      listing.rules.group ||
      listing.read().full ||
      listing.social?.banned(account) ||
      (!(displayPresence && room.joinable) && !(invite?.room === room.id && room.host))
    )
      throw new AccountError(403, 'This friend has no available private arena.')
    this.invites.delete(friend + '/' + account)
    return {
      kind: 'invite',
      id: room.id,
      ticket: this.grant({ roomId: room.id, account, issuer: friend }),
    }
  }
  watch(account: string, code: unknown, password: unknown) {
    this.sweep()
    const listing = [...this.rooms.values()].find(
      (r) => r.rules?.code === code && r.rules?.spectators && !r.rules.group,
    )
    if (
      !listing?.rules ||
      !listing.social?.observe ||
      typeof password !== 'string' ||
      password.length > 64 ||
      listing.social?.banned(account) ||
      (listing.rules.digest &&
        !timingSafeEqual(listing.rules.digest, this.digest(listing.rules.code, password)))
    )
      throw new AccountError(
        403,
        'Spectator access is unavailable. Check the invitation and password.',
      )
    if (this.watchers.size >= 128 && !this.watchers.has(account))
      throw new AccountError(429, 'Spectator seats are full.')
    const viewId = randomBytes(12).toString('hex')
    this.watchers.set(account, { room: listing.read().id, expires: Date.now() + 60000, viewId })
    return { viewId }
  }
  unwatch(account: string, viewId: unknown) {
    if (this.watchers.get(account)?.viewId === viewId) this.watchers.delete(account)
  }
  watchView(account: string, x: number, y: number, follow: number, viewId: string | null) {
    const w = this.watchers.get(account),
      r = w && this.rooms.get(w.room)
    if (
      !w ||
      w.viewId !== viewId ||
      w.expires <= Date.now() ||
      !r?.rules?.spectators ||
      !r.social?.observe ||
      r.social.banned(account)
    )
      throw new AccountError(404, 'Spectator session ended.')
    w.expires = Date.now() + 60000
    return r.social.observe(x, y, follow)
  }
  private list(): DirectoryView {
    const data: DirectoryView = { rooms: [], humans: 0, bots: 0 }
    if (this.teamWarsPlayers) data.teamWarsPlayers = this.teamWarsPlayers
    if (this.survivalAvailable) data.survivalQueue = true
    if (this.survivalPlayers) data.survivalPlayers = this.survivalPlayers
    if (this.duoAvailable) data.duoQueue = true
    if (this.rankedAvailable) data.rankedQueue = true
    if (this.previewModes.length) data.competitiveModes = this.previewModes
    for (const { read, rules, competitive } of this.rooms.values()) {
      const row = read()
      data.humans += row.humans
      data.bots += row.bots
      if (!rules && !competitive) data.rooms.push(row)
    }
    return data
  }
  private limit(ip: string) {
    this.sweep()
    const entry = this.attempts.get(ip) ?? { count: 0, until: Date.now() + 60_000 }
    if (
      entry.count >= 30 ||
      (!this.attempts.has(ip) && this.attempts.size >= 2048) ||
      this.grants.size >= 2048
    )
      throw new LobbyError(429, 'Too many room requests. Try again in a minute.')
    entry.count++
    this.attempts.set(ip, entry)
  }
  async handle(req: IncomingMessage, res: ServerResponse) {
    const path = req.url?.split('?')[0]
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    try {
      let data: unknown
      if (path === '/lobby/rooms' && req.method === 'GET') data = this.list()
      else if (req.method === 'POST') {
        const remote = req.headers['x-mutant-client-ip']
        this.limit(
          this.trustedProxy && typeof remote === 'string' && isIP(remote)
            ? remote
            : (req.socket.remoteAddress ?? 'local'),
        )
        const body = await readBody(req)
        if (path === '/lobby/rooms') {
          if (!validPrivateSettings(body))
            throw new LobbyError(400, 'Check the room name, capacity and settings.')
          if (this.capacity && body.capacity > this.capacity)
            throw new LobbyError(
              400,
              'This host supports at most ' + this.capacity + ' guests per room.',
            )
          data = this.prepare(body)
        } else {
          const code = path?.split('/')[3] ?? ''
          const listing =
            path === '/lobby/invite/' + code &&
            validCode(code) &&
            [...this.rooms.values()].find((r) => r.rules?.code === code)
          if (!listing || !listing.rules || listing.rules.group)
            throw new LobbyError(404, 'Invalid or expired invitation. Check the room code.')
          const password =
            body && typeof body === 'object' && 'password' in body ? body.password : undefined
          if (
            typeof password !== 'string' ||
            password.length > lobbyLimits.passwordLength ||
            (listing.rules.digest &&
              !timingSafeEqual(listing.rules.digest, this.digest(code, password)))
          )
            throw new LobbyError(403, 'Incorrect room password. Check it and try again.')
          const room = listing.read()
          if (room.full)
            throw new LobbyError(409, 'This room is full. Try another room or check back later.')
          data = { roomId: room.id, ticket: this.grant({ roomId: room.id }) }
        }
      } else throw new LobbyError(404, 'Unknown lobby route.')
      res.writeHead(200).end(JSON.stringify(data))
    } catch (e) {
      res.writeHead(e instanceof LobbyError ? e.status : 500).end(
        JSON.stringify({
          error: e instanceof LobbyError ? e.message : 'Lobby unavailable. Please retry.',
        }),
      )
    }
  }
}
