import { createServer } from 'node:http'
import { Server } from '@colyseus/core'
import { WebSocketTransport } from '@colyseus/ws-transport'
import type { ProgressionService } from './progression/service.js'
import { handleHttpRequest } from './http.js'
import { LobbyDirectory } from './lobby.js'
import { ARENA_ROOM, PRIVATE_ARENA } from '@mutant-io/shared'
import { networkConfig } from '@mutant-io/game-config'
import { arenaRoom, type ArenaRoomOptions } from './arena-room.js'

export function createGameServer(options: {
  handleSignals: boolean
  arena?: ArenaRoomOptions
  progression?: ProgressionService
}) {
  const lobby = new LobbyDirectory()
  const httpServer = createServer((req, res) => {
    if (req.url?.startsWith('/account/')) {
      if (options.progression) void options.progression.handle(req, res)
      else {
        res.writeHead(503, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Progress storage is unavailable.' }))
      }
    } else if (req.url?.startsWith('/lobby/')) void lobby.handle(req, res)
    else handleHttpRequest(req, res)
  })
  const multiplayer = new Server({
    transport: new WebSocketTransport({
      server: httpServer,
      maxPayload: networkConfig.maxInboundBytes,
    }),
    gracefullyShutdown: options.handleSignals,
    greet: false,
  })
  multiplayer.define(ARENA_ROOM, arenaRoom(options.arena ?? {}, lobby, false, options.progression))
  multiplayer.define(
    PRIVATE_ARENA,
    arenaRoom(options.arena ?? {}, lobby, true, options.progression),
  )
  return { httpServer, multiplayer }
}
