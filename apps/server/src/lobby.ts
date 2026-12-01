import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isIP } from 'node:net'
import {
  lobbyLimits,
  validCode,
  validPrivateSettings,
  type DirectoryView,
  type LobbyRoom,
  type PrivateSettings,
} from '@mutant-io/shared'

type Rules = Omit<PrivateSettings, 'password'> & { code: string; digest: Buffer | null }
type Grant = { expires: number; rules?: Rules; roomId?: string; host?: boolean }
type Listing = { read: () => LobbyRoom; rules: Rules | undefined }
class LobbyError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}
const grantLifetimeMs = 30_000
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
  ) {}
  private rooms = new Map<string, Listing>()
  get roomCount() {
    return this.rooms.size
  }
  occupancy() {
    const { humans, bots } = this.list()
    return { rooms: this.rooms.size, connectedHumans: humans, livingBots: bots }
  }
  private grants = new Map<string, Grant>()
  private attempts = new Map<string, { count: number; until: number }>()
  private key = randomBytes(32)
  readonly region = process.env.ARENA_REGION?.trim() || null
  register(id: string, read: Listing['read'], rules?: Rules) {
    this.rooms.set(id, { read, rules })
  }
  remove(id: string) {
    this.rooms.delete(id)
    for (const [key, grant] of this.grants) if (grant.roomId === id) this.grants.delete(key)
  }
  private sweep() {
    const now = Date.now()
    for (const [key, g] of this.grants) if (g.expires <= now) this.grants.delete(key)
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
  private prepare(settings: PrivateSettings) {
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
  admit(ticket: unknown, roomId: string) {
    if (typeof ticket !== 'string' || !this.hasTicket(ticket)) return
    const grant = this.grants.get(ticket)!
    if (grant.roomId !== roomId) return
    this.grants.delete(ticket)
    return { host: grant.host === true }
  }
  private list(): DirectoryView {
    const data: DirectoryView = { rooms: [], humans: 0, bots: 0 }
    for (const { read, rules } of this.rooms.values()) {
      const row = read()
      data.humans += row.humans
      data.bots += row.bots
      if (!rules) data.rooms.push(row)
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
          if (!listing || !listing.rules)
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
