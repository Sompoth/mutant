import { createServer } from 'node:http'
import { Server } from '@colyseus/core'
import { WebSocketTransport } from '@colyseus/ws-transport'
import { handleHttpRequest } from './http.js'
import { LobbyDirectory } from './lobby.js'
import { ARENA_ROOM, PRIVATE_ARENA } from '@mutant-io/shared'
import { networkConfig } from '@mutant-io/game-config'
import { arenaRoom, type ArenaRoomOptions } from './arena-room.js'

export function createGameServer(options: { handleSignals: boolean; arena?: ArenaRoomOptions }) {
  const lobby = new LobbyDirectory()
  const httpServer = createServer((req, res) => {
    if (req.url?.startsWith('/lobby/')) void lobby.handle(req, res)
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
  multiplayer.define(ARENA_ROOM, arenaRoom(options.arena ?? {}, lobby))
  multiplayer.define(PRIVATE_ARENA, arenaRoom(options.arena ?? {}, lobby, true))
  return { httpServer, multiplayer }
}
