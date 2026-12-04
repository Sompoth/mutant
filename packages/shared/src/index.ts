export * from './multiplayer.js'
export * from './playtest.js'
export * from './frame-codec.js'
export * from './lobby.js'
export * from './social.js'
export * from './names.js'
export * from './progression.js'
export const HEALTH_PATH = '/health'
export const PROTOCOL_VERSION = 1
export const SERVER_SERVICE = 'mutant-io-server'

export interface HealthResponse {
  readonly status: 'ok'
  readonly service: typeof SERVER_SERVICE
  readonly protocolVersion: typeof PROTOCOL_VERSION
}

export function isHealthResponse(value: unknown): value is HealthResponse {
  return (
    typeof value === 'object' &&
    value !== null &&
    'status' in value &&
    value.status === 'ok' &&
    'service' in value &&
    value.service === SERVER_SERVICE &&
    'protocolVersion' in value &&
    value.protocolVersion === PROTOCOL_VERSION
  )
}

export * from './match.js'
export * from './ranked.js'
