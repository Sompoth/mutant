import { createServer, type IncomingMessage } from 'node:http'
import { ArenaServer, browserOriginAllowed, configuredOrigin } from './request-origin.js'
import { WebSocketTransport } from '@colyseus/ws-transport'
import type { ProgressionService } from './progression/service.js'
import { credential } from './progression/service.js'
import { AccountError } from './progression/contracts.js'
import { SocialHttp } from './social/http.js'
import { identityConfig, rateLimit, source, type IdentityConfig } from './social/auth.js'
import { PostgresProgress } from './progression/postgres.js'
import { handleHttpRequest } from './http.js'
import { LobbyDirectory } from './lobby.js'
import type { Operations } from './operations.js'
import { RankedQueue } from './ranked/queue.js'
import { rankedHttp } from './ranked/http.js'
import {
  ARENA_ROOM,
  PRIVATE_ARENA,
  RANKED_DUEL_ROOM,
  RANKED_DUO_ROOM,
  RANKED_SURVIVAL_ROOM,
  matchRoomName,
} from '@mutant-io/shared'
import {
  networkConfig,
  competitiveModeIds,
  gameModes,
  teamWarsRules,
  survivalMode,
} from '@mutant-io/game-config'
import { arenaRoom, type ArenaRoomOptions } from './arena-room.js'
import { AnalyticsHttp, readAnalyticsOwners } from './analytics/http.js'
import { AdminHttp } from './admin/http.js'
import { readAdminEmails, readPaymentOwners } from './admin/schema.js'
import { PaymentOperations } from './payments/operations.js'
import {
  PaymentsHttp,
  readMembershipAudience,
  readPaymentAudience,
  readSupportEmail,
} from './payments/http.js'
import type { PaymentStore } from './payments/orders.js'
import { readPoliciesApproved } from './payments/config.js'

/** How often server performance is persisted for the analytics dashboard. */
const analyticsSampleMs = 5 * 60_000

export function createGameServer(options: {
  handleSignals: boolean
  arena?: ArenaRoomOptions
  progression?: ProgressionService
  operations?: Operations
  socialConfig?: IdentityConfig
  /** Owner emails for the analytics dashboard. Defaults to ANALYTICS_OWNER_EMAILS. */
  analyticsOwners?: ReadonlySet<string>
  /** Real-money checkout. Absent or null: payments are disabled and only the catalog is listed. */
  payments?: PaymentStore | null
  /** Admin portal emails that cannot be removed in the portal. Defaults to ADMIN_EMAILS. */
  adminEmails?: ReadonlySet<string>
  /** Account IDs of payment owners. Defaults to PAYMENT_OWNER_ACCOUNTS. */
  paymentOwners?: ReadonlySet<string>
  /**
   * Who sees sandbox payments. Defaults to PAYMENT_SANDBOX_AUDIENCE, then to `testers` (admins only)
   * when NODE_ENV is production. Live payments are always for everyone.
   */
  paymentAudience?: 'everyone' | 'testers'
  /** Overrides COMMERCIAL_POLICIES_APPROVED: true when the current policy version was reviewed. */
  policiesApproved?: boolean
  /** Overrides VIP_MEMBERSHIP. */
  membershipAudience?: 'off' | 'testers' | 'everyone'
  /** Purchase support address shown to players. Defaults to SUPPORT_EMAIL. */
  supportEmail?: string | null
}) {
  const publicOrigin = configuredOrigin(process.env.PUBLIC_ORIGIN)
  const ops = options.operations
  const survival = survivalMode(options.arena?.survivalPlayers, options.arena?.survivalPhases)
  const survivalEnabled =
    options.arena?.survivalEnabled === true &&
    (options.arena?.capacity ?? networkConfig.capacity) >= survival.minPlayers
  const rankedDuel =
    options.arena?.rankedDuelEnabled === true &&
    (options.arena.capacity ?? networkConfig.capacity) >= gameModes['ranked-duel'].minPlayers
  const development = process.env.NODE_ENV !== 'production'
  const previews = competitiveModeIds.filter(
    (id) =>
      ((id === 'practice-duel' && options.arena?.practiceDuelEnabled !== false) ||
        (id === 'ranked-duel' &&
          (options.arena?.unratedDuelEnabled === true || (development && rankedDuel))) ||
        (development && id !== 'practice-duel' && options.arena?.previewModes?.includes(id))) &&
      (options.arena?.capacity ?? networkConfig.capacity) >=
        (id === 'team-wars'
          ? teamWarsRules(options.arena?.teamWarsTeams, options.arena?.teamWarsSize).minPlayers
          : id === 'ranked-survival'
            ? survival.minPlayers
            : gameModes[id].duel === 'ai'
              ? 1
              : gameModes[id].minPlayers),
  )
  const lobby = new LobbyDirectory(
    options.arena?.capacity,
    process.env.TRUST_GAME_PROXY === 'true',
    previews,
  )
  if (previews.includes('team-wars'))
    lobby.teamWarsPlayers = teamWarsRules(
      options.arena?.teamWarsTeams,
      options.arena?.teamWarsSize,
    ).maxPlayers
  const social =
    options.progression?.repo instanceof PostgresProgress
      ? new SocialHttp(
          options.progression.repo,
          options.progression,
          lobby,
          options.socialConfig ?? identityConfig(process.env),
          process.env.TRUST_GAME_PROXY === 'true',
        )
      : undefined
  const duo =
    (options.arena?.duoBattleEnabled || previews.includes('duo-battle')) &&
    (options.arena?.capacity ?? networkConfig.capacity) >= gameModes['duo-battle'].minPlayers
  const modes = (['ranked-duel', 'duo-battle', 'ranked-survival'] as const).filter((m) =>
    m === 'ranked-survival'
      ? survivalEnabled
      : m === 'ranked-duel'
        ? rankedDuel ||
          (development && options.arena?.previewModes?.includes(m) && previews.includes(m))
        : duo,
  )
  const ranked =
    social && modes.length
      ? new RankedQueue(
          social.repo.rankings,
          lobby.region,
          (a) => !!lobby.where(a),
          undefined,
          () =>
            options.arena?.maxRooms === undefined
              ? Infinity
              : Math.max(0, options.arena.maxRooms - lobby.roomCount),
          modes,
          survival,
        )
      : undefined
  if (ranked && social) ranked.analytics = social.repo.analytics
  lobby.rankedAvailable = !!ranked && modes.includes('ranked-duel')
  lobby.survivalAvailable = !!ranked && survivalEnabled
  if (lobby.survivalAvailable || previews.includes('ranked-survival'))
    lobby.survivalPlayers = survival.minPlayers
  lobby.duoAvailable = !!ranked && modes.includes('duo-battle')
  // Purchases in this server's payment mode raise the Endless growth priority.
  if (options.progression?.repo instanceof PostgresProgress)
    options.progression.repo.paymentMode = options.payments?.mode ?? null
  // Missions never require a mode this server does not offer.
  if (options.progression?.repo instanceof PostgresProgress)
    options.progression.repo.availableModes = new Set(['endless', ...(ranked ? modes : [])])
  const admin =
    options.progression?.repo instanceof PostgresProgress
      ? new AdminHttp(
          options.progression.repo,
          options.adminEmails ?? readAdminEmails(process.env),
          options.payments ?? null,
          () => lobby.occupancy(),
          ops ? (event, fields) => ops.log(event, fields) : undefined,
          {
            owners: options.paymentOwners ?? readPaymentOwners(process.env),
            operations: options.payments
              ? new PaymentOperations(
                  options.progression.repo.sql,
                  options.payments,
                  options.payments.now,
                )
              : null,
          },
        )
      : undefined
  if (admin) void admin.restoreSettings().catch(() => {})
  if (admin && social) admin.clanChanged = (clan) => void social.publishClan(clan, [])
  const analytics =
    options.progression?.repo instanceof PostgresProgress
      ? new AnalyticsHttp(
          options.progression.repo,
          options.analyticsOwners ?? readAnalyticsOwners(process.env),
          undefined,
          admin,
        )
      : undefined
  const payments =
    options.progression?.repo instanceof PostgresProgress
      ? new PaymentsHttp(
          options.progression.repo.sql,
          options.payments ?? null,
          ops ? (event, fields) => ops.log(event, fields) : undefined,
          {
            audience:
              options.payments?.mode === 'sandbox'
                ? (options.paymentAudience ?? readPaymentAudience(process.env))
                : 'everyone',
            tester: async (req) => !!admin && (await admin.isAdmin(req)),
            supportEmail:
              options.supportEmail === undefined
                ? readSupportEmail(process.env)
                : options.supportEmail,
            membership: options.membershipAudience ?? readMembershipAudience(process.env),
            policiesApproved: options.policiesApproved ?? readPoliciesApproved(process.env),
          },
        )
      : undefined
  const rules = { ...options.arena, ...(ops ? { operations: ops } : {}) }
  const httpServer = createServer((req, res) => {
    const path = req.url?.split('?', 1)[0]
    if (ops)
      res.once('finish', () => {
        if (res.statusCode >= 400) {
          ops.counts.httpErrors++
          if (
            path === '/account/buy' ||
            path === '/account/claim' ||
            path === '/account/pass-claim' ||
            path === '/account/pass-claim-all'
          )
            ops.counts.economyFailures++
        }
      })
    const oauthReturn = path === '/social/google/callback' && req.method === 'GET'
    // Stripe is not a browser and sends no session cookie. Its webhook is authenticated by the
    // Stripe-Signature over the raw body, so only this one route skips the browser-origin check.
    const stripeWebhook = path === '/payments/stripe/webhook' && req.method === 'POST'
    if (!oauthReturn && !stripeWebhook && !browserOriginAllowed(req.headers, publicOrigin)) {
      res.writeHead(403).end()
      return
    }
    if (ops && (path === '/ready' || path === '/ops/metrics' || path === '/playtest')) {
      void ops.handle(path, req, res, lobby).catch(() => {
        if (!res.headersSent) res.writeHead(503)
        res.end()
      })
      return
    }
    if (path?.startsWith('/payments/')) {
      if (payments) void payments.handle(path, req, res)
      else
        res
          .writeHead(404, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ error: 'Payments are not available.' }))
      return
    }
    if (path?.startsWith('/admin/')) {
      if (admin) void admin.handle(path, req, res)
      else
        res
          .writeHead(404, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ error: 'Not found.' }))
      return
    }
    if (path?.startsWith('/analytics/')) {
      if (analytics) void analytics.handle(path, req, res)
      else
        res
          .writeHead(404, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ error: 'Analytics are unavailable.' }))
      return
    }
    if (req.url?.startsWith('/ranked/')) {
      if (ranked && social) void rankedHttp(ranked, social.repo, req, res)
      else
        res
          .writeHead(404, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ error: 'Ranked matchmaking is unavailable.' }))
      return
    }
    if (req.url?.startsWith('/social/')) {
      if (social) void social.handle(req, res)
      else
        res
          .writeHead(503, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ error: 'Social storage is unavailable.' }))
    } else if (req.url?.startsWith('/account/')) {
      if (options.progression) {
        const progression = options.progression
        if (social && path === '/account/session' && req.method === 'POST' && !credential(req)) {
          void social.repo
            .ready()
            .then(() => {
              social.maintain()
              return rateLimit(
                social.repo.sql,
                'guest-ip',
                source(req, social.trustedProxy),
                120,
                600,
              )
            })
            .then(() => progression.handle(req, res))
            .catch((e) =>
              res
                .writeHead(e instanceof AccountError ? e.status : 503, {
                  'Content-Type': 'application/json',
                })
                .end(
                  JSON.stringify({
                    error: e instanceof AccountError ? e.message : 'Guest storage is unavailable.',
                  }),
                ),
            )
        } else void progression.handle(req, res)
      } else {
        res.writeHead(503, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Progress storage is unavailable.' }))
      }
    } else if (req.url?.startsWith('/lobby/')) void lobby.handle(req, res)
    else handleHttpRequest(req, res)
  })
  if (ops) httpServer.once('close', () => ops.close())
  // Server performance history for the owner dashboard, sampled off the simulation path.
  if (ops && analytics) {
    const sampler = setInterval(() => {
      const occupancy = lobby.occupancy()
      void analytics.repo.analytics
        .sample({
          rooms: occupancy.rooms,
          players: occupancy.connectedHumans,
          tickP95: ops.ticks.summary().p95Ms,
          snapshotP95: ops.snapshots.summary().p95Ms,
          loopP95: ops.loopP95Ms,
          rssBytes: process.memoryUsage().rss,
        })
        .catch(() => {})
    }, analyticsSampleMs)
    sampler.unref()
    httpServer.once('close', () => clearInterval(sampler))
  }
  if (options.progression?.repo.analytics)
    httpServer.once(
      'close',
      () => void options.progression?.repo.analytics?.close().catch(() => {}),
    )
  const multiplayer = new ArenaServer({
    transport: new WebSocketTransport({
      server: httpServer,
      verifyClient: ({ req }: { req: IncomingMessage }) =>
        browserOriginAllowed(req.headers, publicOrigin),
      maxPayload: networkConfig.maxInboundBytes,
    }),
    gracefullyShutdown: options.handleSignals,
    greet: false,
  })
  multiplayer.publicOrigin = publicOrigin
  if (ops)
    multiplayer.onReconnectRequest = () => {
      ops.counts.reconnectRequests++
    }
  multiplayer.define(ARENA_ROOM, arenaRoom(rules, lobby, 'endless', options.progression))
  multiplayer.define(PRIVATE_ARENA, arenaRoom(rules, lobby, 'private', options.progression))
  for (const id of previews)
    multiplayer.define(matchRoomName(id), arenaRoom(rules, lobby, id, options.progression))
  if (ranked) {
    if (survivalEnabled)
      multiplayer.define(
        RANKED_SURVIVAL_ROOM,
        arenaRoom({ ...rules, rankedQueue: ranked }, lobby, 'ranked-survival', options.progression),
      )
    if (duo)
      multiplayer.define(
        RANKED_DUO_ROOM,
        arenaRoom({ ...rules, rankedQueue: ranked }, lobby, 'duo-battle', options.progression),
      )
    if (modes.includes('ranked-duel'))
      multiplayer.define(
        RANKED_DUEL_ROOM,
        arenaRoom({ ...rules, rankedQueue: ranked }, lobby, 'ranked-duel', options.progression),
      )
    httpServer.once('close', () => {
      void ranked.close().catch(() => {})
    })
  }
  return { httpServer, multiplayer, social, ranked }
}
