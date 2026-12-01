import { createServer, type IncomingMessage } from 'node:http'
import { ArenaServer, browserOriginAllowed, configuredOrigin } from './request-origin.js'
import { WebSocketTransport } from '@colyseus/ws-transport'
import type { ProgressionService } from './progression/service.js'
import { handleHttpRequest } from './http.js'
import { LobbyDirectory } from './lobby.js'
import type { Operations } from './operations.js'
import { ARENA_ROOM, PRIVATE_ARENA } from '@mutant-io/shared'
import { networkConfig } from '@mutant-io/game-config'
import { arenaRoom, type ArenaRoomOptions } from './arena-room.js'

export function createGameServer(options: {
  handleSignals: boolean
  arena?: ArenaRoomOptions
  progression?: ProgressionService
  operations?: Operations
}) {
  const publicOrigin = configuredOrigin(process.env.PUBLIC_ORIGIN)
  const ops = options.operations
  const lobby = new LobbyDirectory(options.arena?.capacity, process.env.TRUST_GAME_PROXY === 'true')
  const rules = { ...options.arena, ...(ops ? { operations: ops } : {}) }
  const httpServer = createServer((req, res) => {
    const path = req.url?.split('?', 1)[0]
    if (ops)
      res.once('finish', () => {
        if (res.statusCode >= 400) {
          ops.counts.httpErrors++
          if (path === '/account/buy' || path === '/account/claim') ops.counts.economyFailures++
        }
      })
    if (!browserOriginAllowed(req.headers, publicOrigin)) {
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
    if (req.url?.startsWith('/account/')) {
      if (options.progression) void options.progression.handle(req, res)
      else {
        res.writeHead(503, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Progress storage is unavailable.' }))
      }
    } else if (req.url?.startsWith('/lobby/')) void lobby.handle(req, res)
    else handleHttpRequest(req, res)
  })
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
  multiplayer.define(ARENA_ROOM, arenaRoom(rules, lobby, false, options.progression))
  multiplayer.define(PRIVATE_ARENA, arenaRoom(rules, lobby, true, options.progression))
  return { httpServer, multiplayer }
}
