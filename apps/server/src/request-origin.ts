import type { IncomingMessage, ServerResponse } from 'node:http'
import { Server } from '@colyseus/core'
import { networkConfig } from '@mutant-io/game-config'

/** The supplied reverse proxies retain Host. TLS deployments can pin the external origin. */
export function browserOriginAllowed(headers: IncomingMessage['headers'], publicOrigin?: string) {
  if (headers['sec-fetch-site'] === 'cross-site') return false
  if (headers.origin === undefined) return true
  return headers.origin === (publicOrigin ?? 'http://' + headers.host)
}
export function configuredOrigin(raw: string | undefined) {
  if (!raw) return undefined
  const url = new URL(raw)
  if (!['http:', 'https:'].includes(url.protocol) || url.origin !== raw)
    throw Error('PUBLIC_ORIGIN must be a canonical HTTP(S) origin.')
  return url.origin
}
export class ArenaServer extends Server {
  publicOrigin?: string | undefined
  onReconnectRequest?: () => void
  protected override async handleMatchMakeRequest(req: IncomingMessage, res: ServerResponse) {
    if (req.method === 'POST' && req.url?.startsWith('/matchmake/reconnect/'))
      this.onReconnectRequest?.()
    if (!browserOriginAllowed(req.headers, this.publicOrigin)) {
      res.writeHead(403).end()
      return
    }
    if (req.method === 'POST') {
      const length = req.headers['content-length']
      if (!length || Number(length) > networkConfig.maxInboundBytes) {
        res.writeHead(length ? 413 : 411).end()
        return
      }
    }
    await super.handleMatchMakeRequest(req, res)
  }
}
