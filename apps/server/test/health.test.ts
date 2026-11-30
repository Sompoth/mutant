import { HEALTH_PATH, isHealthResponse } from '@mutant-io/shared'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createGameServer } from '../src/server.js'

describe('server HTTP transport', () => {
  const { httpServer, multiplayer } = createGameServer({ handleSignals: false })
  let origin: string

  beforeAll(async () => {
    await multiplayer.listen(0, '127.0.0.1')
    const address = httpServer.address()
    if (!address || typeof address === 'string') throw new Error('Expected a TCP listener.')
    origin = `http://127.0.0.1:${address.port}`
  })

  afterAll(async () => {
    await multiplayer.gracefullyShutdown(false)
  })

  it('serves a fresh, versioned health response on the multiplayer listener', async () => {
    const response = await fetch(origin + HEALTH_PATH)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('application/json')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(isHealthResponse(await response.json())).toBe(true)
  })

  it('advertises supported health methods', async () => {
    const response = await fetch(origin + HEALTH_PATH, { method: 'POST' })
    expect(response.status).toBe(405)
    expect(response.headers.get('allow')).toBe('GET, HEAD')
  })

  it('supports lightweight HEAD probes', async () => {
    const response = await fetch(origin + HEALTH_PATH, { method: 'HEAD' })
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('')
  })

  it('mounts the Colyseus matchmaking handler on the same port', async () => {
    const response = await fetch(origin + '/matchmake', { method: 'OPTIONS' })
    expect(response.status).toBe(204)
  })

  it('returns 404 for unknown routes', async () => {
    const response = await fetch(origin + '/unknown')
    expect(response.status).toBe(404)
  })

  it('rejects an incompatible health payload at the contract boundary', () => {
    expect(
      isHealthResponse({ status: 'ok', service: 'mutant-io-server', protocolVersion: 0 }),
    ).toBe(false)
    expect(isHealthResponse(null)).toBe(false)
  })
})
