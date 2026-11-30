import { describe, expect, it } from 'vitest'
import { readServerConfig } from '../src/config.js'

describe('server configuration', () => {
  it('binds to loopback by default', () => {
    expect(readServerConfig({})).toEqual({ host: '127.0.0.1', port: 2567 })
  })

  it('accepts a deployment interface and port', () => {
    expect(readServerConfig({ SERVER_HOST: '0.0.0.0', SERVER_PORT: '8080' })).toEqual({
      host: '0.0.0.0',
      port: 8080,
    })
  })

  it.each(['', '-1', '0', '65536', '12x', '2.5', '1e3'])('rejects invalid port %j', (port) => {
    expect(() => readServerConfig({ SERVER_PORT: port })).toThrow('SERVER_PORT')
  })

  it('rejects an empty host', () => {
    expect(() => readServerConfig({ SERVER_HOST: ' ' })).toThrow('SERVER_HOST')
  })
})
