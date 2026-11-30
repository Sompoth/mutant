import { networkConfig, simulationConfig } from '@mutant-io/game-config'

export function readArenaOptions(env: NodeJS.ProcessEnv) {
  function setting(name: string, fallback: number, max: number) {
    if (env[name] === undefined) return fallback
    const n = Number(env[name])
    if (!Number.isInteger(n) || n < 1 || n > max)
      throw new Error(name + ' must be an integer from 1 to ' + max + '.')
    return n
  }
  return {
    capacity: setting('ROOM_CAPACITY', networkConfig.capacity, 100),
    graceSeconds: setting('RECONNECT_SECONDS', networkConfig.graceSeconds, 60),
    protectionSeconds: setting('SPAWN_PROTECTION_SECONDS', networkConfig.protectionSeconds, 15),
    snapshotHz: setting('SNAPSHOT_HZ', networkConfig.snapshotHz, simulationConfig.ticksPerSecond),
  }
}
export interface ServerConfig {
  readonly host: string
  readonly port: number
}

export function readServerConfig(env: NodeJS.ProcessEnv): ServerConfig {
  const host = (env.SERVER_HOST ?? '127.0.0.1').trim()
  const portText = env.SERVER_PORT ?? '2567'
  const port = Number(portText)

  if (!host) {
    throw new Error('SERVER_HOST must contain a hostname or IP address.')
  }
  if (!/^\d+$/.test(portText) || port < 1 || port > 65535) {
    throw new Error('SERVER_PORT must be an integer between 1 and 65535.')
  }
  return { host, port }
}
