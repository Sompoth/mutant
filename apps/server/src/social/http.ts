import type { IncomingMessage, ServerResponse } from 'node:http'
import { progressionRules } from '@mutant-io/game-config'
import { AccountError } from '../progression/contracts.js'
import type { PostgresProgress } from '../progression/postgres.js'
import {
  credential,
  payload,
  sessionCookie,
  type ProgressionService,
} from '../progression/service.js'
import type { LobbyDirectory } from '../lobby.js'
import { Identities, rateLimit, source, type IdentityConfig } from './auth.js'
import { Profiles, bad, denied, friends, missing, targetFor } from './profiles.js'
import { Friends, PresenceBook, notice } from './friends.js'
import { Groups, groupId } from './groups.js'
import { clanMark, logoImage } from './clan-identity.js'
export class SocialHttp {
  readonly identity: Identities
  readonly profiles: Profiles
  readonly friends: Friends
  readonly groups: Groups
  readonly presence: PresenceBook
  private sweepAt = 0
  private readonly watchRates = new Map<string, number>()
  constructor(
    readonly repo: PostgresProgress,
    readonly progress: ProgressionService,
    readonly lobby: LobbyDirectory,
    readonly config: IdentityConfig,
    readonly trustedProxy: boolean,
  ) {
    this.identity = new Identities(repo.sql, config)
    this.profiles = new Profiles(repo, config)
    this.presence = new PresenceBook(lobby)
    this.friends = new Friends(repo.sql, this.presence)
    this.groups = new Groups(repo.sql, this.presence, config.clans)
    this.lobby.partyEligible = (group, account) => this.groups.eligible(group, account)
  }
  maintain() {
    if (Date.now() > this.sweepAt) {
      this.sweepAt = Date.now() + 300000
      for (const [id, when] of this.watchRates)
        if (Date.now() - when > 60000) this.watchRates.delete(id)
      void Promise.all([
        this.repo
          .sql`delete from guest_sessions where digest in (select digest from guest_sessions where expires_at<=now() order by expires_at limit 500)`,
        this.repo.sql`delete from request_limits where expires_at<=now()`,
        this.repo.sql`delete from group_offers where expires_at<=now()`,
        this.repo.sql`delete from auth_challenges where expires_at<=now()`,
      ]).catch(() => {})
    }
  }
  /** Sends the current clan mark of everyone affected to the arenas they play in. */
  async publishClan(group: string, accounts: string[]) {
    try {
      const after = await this.repo.sql`select account from group_members where group_id=${group}`
      for (const account of new Set([...accounts, ...after.map((r) => String(r.account))]))
        this.progress.clanChanged(account, await clanMark(this.repo.sql, account))
    } catch {
      // The next admission carries the mark.
    }
  }
  async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://localhost'),
      path = url.pathname.slice('/social/'.length)
    const callback = path === 'google/callback' && req.method === 'GET'
    const setCookie = (value: string) =>
      res.setHeader(
        'Set-Cookie',
        sessionCookie(
          value,
          value ? progressionRules.sessionDays * 86400 : 0,
          this.progress.secureCookie,
        ),
      )
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    try {
      const secret = credential(req)
      if (req.method === 'GET' && path === 'session') {
        res.end(
          JSON.stringify(
            await this.profiles.lobbyAccount(secret, url.searchParams.get('view') === 'lobby'),
          ),
        )
        return
      }
      if (req.method === 'GET' && path === 'standings') {
        // Public, so a first visit shows the board before any session exists.
        const board = url.searchParams.get('board'),
          limit = Number(url.searchParams.get('limit') ?? 10)
        if (
          (board !== 'season' && board !== 'today') ||
          !Number.isInteger(limit) ||
          limit < 1 ||
          limit > 50
        )
          throw new AccountError(400, 'Invalid standings request.')
        await this.repo.ready()
        const viewer = secret ? await this.repo.authenticate(secret).catch(() => null) : null
        await rateLimit(
          this.repo.sql,
          'standings',
          viewer ?? 'ip:' + source(req, this.trustedProxy),
          60,
          60,
        )
        res.end(JSON.stringify(await this.repo.standings.board(viewer, board, limit)))
        return
      }
      if (req.method === 'GET' && path.startsWith('clan-logo/')) {
        // Public, like any image in the arena. Banned uploads are never served.
        await this.repo.ready()
        await rateLimit(this.repo.sql, 'clan-logo', 'ip:' + source(req, this.trustedProxy), 600, 60)
        const image = await logoImage(this.repo.sql, groupId(path.slice('clan-logo/'.length)))
        if (!image) throw missing()
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Length': image.length,
          'Cache-Control': 'public, max-age=300',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'Cross-Origin-Resource-Policy': 'same-origin',
        })
        res.end(image)
        return
      }
      await this.repo.ready()
      const owner = await this.repo.authenticate(secret),
        ip = source(req, this.trustedProxy)
      if (!secret) throw denied()
      const signedIn = (result: { account: string; cookie: string; all: boolean }) => {
        if (owner === result.account) this.progress.rotate(owner, secret, result.cookie, result.all)
        else {
          this.progress.revoke(owner, secret)
          if (result.all) this.progress.revoke(result.account)
        }
        setCookie(result.cookie)
      }
      if (callback) {
        const login = await this.identity.finishGoogle(
          secret,
          url.searchParams.get('state') ?? '',
          url.searchParams.get('code') ?? '',
        )
        signedIn(login)
        res.writeHead(303, { Location: '/#account' }).end()
        return
      }
      this.presence.touch(owner)
      this.maintain()
      let result: unknown = {}
      if (req.method === 'GET') {
        const get = (key: string) => url.searchParams.get(key)
        if (path === 'me') result = await this.profiles.me(owner)
        else if (path === 'heartbeat') result = {}
        else if (path === 'profile') result = await this.profiles.profile(owner, get('username'))
        else if (path === 'history')
          result = await this.profiles.history(owner, get('mode'), get('cursor'))
        else if (path === 'search' || path === 'clans') {
          await rateLimit(this.repo.sql, 'search', owner, 100, 60)
          result =
            path === 'search'
              ? await this.profiles.search(owner, get('q') ?? '')
              : await this.groups.search(owner, get('q') ?? '')
        } else if (path === 'state') {
          const [contacts, party, clan, offers] = await Promise.all([
            this.friends.list(owner),
            this.groups.list(owner, 'party'),
            this.groups.list(owner, 'clan'),
            this.groups.offers(owner),
          ])
          result = {
            ...contacts,
            party,
            clan,
            offers,
            entry: party ? this.lobby.partyEntry(party.id, owner) : null,
          }
        } else if (path === 'spectate') {
          const at = Date.now()
          if ((this.watchRates.get(owner) ?? 0) + 240 > at)
            throw new AccountError(429, 'Camera is updating too often.')
          if (this.watchRates.size >= 2048 && !this.watchRates.has(owner))
            throw new AccountError(429, 'Spectator service is busy.')
          result = this.lobby.watchView(
            owner,
            get('x') === null ? NaN : Number(get('x')),
            get('y') === null ? NaN : Number(get('y')),
            Number(get('follow')),
            get('view'),
          )
          this.watchRates.set(owner, at)
        } else throw missing()
      } else if (req.method === 'POST') {
        const d = await payload(req, path === 'group/upload-logo' ? 72_000 : 1024)
        if (path.startsWith('auth/')) {
          await rateLimit(this.repo.sql, 'auth-ip', ip, 45, 900)
          const action = path.slice(5)
          if (action === 'register' || action === 'forgot')
            result = await this.identity.email(
              action === 'register' ? 'verify' : 'reset',
              owner,
              secret,
              d.email,
            )
          else if (action === 'verify' || action === 'reset') {
            const upgraded = await this.identity.finish(action, owner, secret, d.token, d.password)
            signedIn({ ...upgraded, all: true })
          } else if (action === 'login') {
            signedIn(await this.identity.login(owner, secret, d.email, d.password))
          } else if (action === 'google')
            result = await this.identity.startGoogle(owner, secret, d.intent)
          else if (action === 'delete') {
            await this.identity.close(owner, secret, d.confirmation)
            this.progress.revoke(owner)
            this.presence.forget(owner)
            setCookie('')
          } else throw missing()
        } else {
          await rateLimit(this.repo.sql, 'social-write-ip', ip, 240, 60)
          await rateLimit(this.repo.sql, 'social-write', owner, 60, 60)
          if (path === 'group/upload-logo') {
            await rateLimit(this.repo.sql, 'clan-logo-upload', owner, 10, 3600)
          }
          if (
            [
              'friend/request',
              'friend/report',
              'group/invite',
              'group/apply',
              'arena/invite',
              'watch',
            ].includes(path)
          ) {
            await rateLimit(this.repo.sql, 'outreach-ip', ip, 90, 600)
            await rateLimit(this.repo.sql, 'outreach', owner, 18, 600)
          }
          const [access] = await this.repo
            .sql`select restricted from social_players where account=${owner}`
          if (
            access?.restricted &&
            !['friend/block', 'friend/unblock', 'friend/report', 'group/leave', 'unwatch'].includes(
              path,
            )
          )
            throw new AccountError(403, 'Social posting is restricted on this account.')
          if (path === 'profile') await this.profiles.edit(owner, d)
          else if (path.startsWith('friend/')) {
            const changed = await this.friends.action(owner, path.slice(7), d.username, d.reason)
            if (changed) this.lobby.revokeContact(owner, changed, path === 'friend/block')
          } else if (path === 'notices/read')
            await this.repo
              .sql`update social_notices set seen=true where recipient=${owner} and not seen`
          else if (path === 'group/launch')
            await this.groups.launch(owner, (id, accounts) =>
              this.lobby.reserveParty(id, accounts, owner),
            )
          else if (path.startsWith('group/')) {
            const action = path.slice(6)
            // Arena marks follow clan membership, names and logos. Members before and after count.
            const before =
              d.kind === 'clan'
                ? await this.repo
                    .sql`select m.account from group_members m join group_members me on me.group_id=m.group_id where me.account=${owner} and me.kind='clan'`
                : []
            const id = await this.groups.mutate(owner, d.kind, action, d)
            if (d.kind === 'clan')
              void this.publishClan(id, [owner, ...before.map((r) => String(r.account))])
            if (
              d.kind === 'party' &&
              ['leave', 'disband', 'remove', 'transfer', 'accept', 'ready'].includes(action)
            )
              this.lobby.cancelReservation(id)
          } else if (path === 'arena/join' || path === 'arena/invite') {
            const peer = await targetFor(this.repo.sql, owner, d.username)
            if (!(await friends(this.repo.sql, owner, peer.account))) throw denied()
            if (path === 'arena/join') {
              result = this.lobby.joinFriend(owner, peer.account, peer.show_presence)
            } else {
              if (!peer.accept_requests) throw denied()
              this.lobby.inviteFriend(owner, peer.account)
              await this.repo.sql.begin((tx) => notice(tx, peer.account, owner, 'arena-invite'))
            }
          } else if (path === 'watch') {
            result = this.lobby.watch(owner, d.code, d.password)
            this.watchRates.delete(owner)
          } else if (path === 'unwatch') {
            this.lobby.unwatch(owner, d.viewId)
          } else throw bad('Unknown social action.')
        }
      } else throw new AccountError(405, 'Method unavailable.')
      res.end(JSON.stringify(result))
    } catch (e) {
      if (callback) {
        res.writeHead(303, { Location: '/#account-error' }).end()
        return
      }
      res.writeHead(e instanceof AccountError ? e.status : 503).end(
        JSON.stringify({
          error:
            e instanceof AccountError
              ? e.message
              : 'Social services are unavailable. Please retry.',
        }),
      )
    }
  }
}
