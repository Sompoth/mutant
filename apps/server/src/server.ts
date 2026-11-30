import { createServer } from 'node:http'
import { Server } from '@colyseus/core'
import { WebSocketTransport } from '@colyseus/ws-transport'
import { handleHttpRequest } from './http.js'

export function createGameServer(options: { handleSignals: boolean }) {
  const httpServer = createServer(handleHttpRequest)
  const multiplayer = new Server({
    transport: new WebSocketTransport({ server: httpServer }),
    gracefullyShutdown: options.handleSignals,
    greet: false,
  })
  return { httpServer, multiplayer }
}
