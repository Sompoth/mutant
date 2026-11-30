import type { RequestListener } from 'node:http'
import {
  HEALTH_PATH,
  PROTOCOL_VERSION,
  SERVER_SERVICE,
  type HealthResponse,
} from '@mutant-io/shared'

const health: HealthResponse = {
  status: 'ok',
  service: SERVER_SERVICE,
  protocolVersion: PROTOCOL_VERSION,
}

export const handleHttpRequest: RequestListener = (request, response) => {
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('Cache-Control', 'no-store')

  if (request.url?.split('?', 1)[0] !== HEALTH_PATH) {
    response.writeHead(404).end(JSON.stringify({ error: 'Not found' }))
    return
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response
      .writeHead(405, { Allow: 'GET, HEAD' })
      .end(JSON.stringify({ error: 'Method not allowed' }))
    return
  }

  response.writeHead(200).end(JSON.stringify(health))
}
