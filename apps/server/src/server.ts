import { createServer } from 'node:http'
import { Server } from '@colyseus/core'
import { WebSocketTransport } from '@colyseus/ws-transport'
import { handleHttpRequest } from './http.js'
import { ARENA_ROOM } from '@mutant-io/shared'
import { networkConfig } from '@mutant-io/game-config'
import { arenaRoom, type ArenaRoomOptions } from './arena-room.js'

export function createGameServer(options: { handleSignals: boolean; arena?: ArenaRoomOptions }) {
  const httpServer = createServer(handleHttpRequest)
  const multiplayer = new Server({
    transport: new WebSocketTransport({
      server: httpServer,
      maxPayload: networkConfig.maxInboundBytes,
    }),
    gracefullyShutdown: options.handleSignals,
    greet: false,
  })
  multiplayer.define(ARENA_ROOM, arenaRoom(options.arena ?? {}))
  return { httpServer, multiplayer }
}
