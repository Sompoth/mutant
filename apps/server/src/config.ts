import {
  botConfig,
  networkConfig,
  simulationConfig,
  type BotDifficulty,
} from '@mutant-io/game-config'

export function readArenaOptions(
  env: NodeJS.ProcessEnv,
  development = env.NODE_ENV === 'development',
) {
  function setting(name: string, fallback: number, max: number, min = 1) {
    if (env[name] === undefined) return fallback
    const n = Number(env[name])
    if (!env[name]?.trim() || !Number.isInteger(n) || n < min || n > max)
      throw new Error(name + ' must be an integer from ' + min + ' to ' + max + '.')
    return n
  }
  const difficulty = env.BOT_DIFFICULTY ?? botConfig.defaultDifficulty
  if (difficulty !== 'easy' && difficulty !== 'normal' && difficulty !== 'hard')
    throw new Error('BOT_DIFFICULTY must be easy, normal or hard.')
  const rewindEnabled = env.ABSORPTION_LAG_COMPENSATION_ENABLED
  if (rewindEnabled !== undefined && rewindEnabled !== 'true' && rewindEnabled !== 'false')
    throw new Error('ABSORPTION_LAG_COMPENSATION_ENABLED must be true or false.')
  const rewindMs = setting(
    'LAG_COMPENSATION_MS',
    networkConfig.lagCompensationMs,
    networkConfig.maxLagCompensationMs,
    0,
  )
  return {
    capacity: setting('ROOM_CAPACITY', networkConfig.capacity, 100),
    ...(env.MAX_ACTIVE_ROOMS !== undefined
      ? { maxRooms: setting('MAX_ACTIVE_ROOMS', 2, 128) }
      : {}),
    populationTarget: setting('ROOM_POPULATION_TARGET', botConfig.targetPopulation, 100, 0),
    botDifficulty: difficulty as BotDifficulty,
    eventTools: development && env.NODE_ENV !== 'production',
    botDiagnostics: development && env.NODE_ENV !== 'production',
    graceSeconds: setting('RECONNECT_SECONDS', networkConfig.graceSeconds, 60),
    protectionSeconds: setting('SPAWN_PROTECTION_SECONDS', networkConfig.protectionSeconds, 15),
    snapshotHz: setting('SNAPSHOT_HZ', networkConfig.snapshotHz, simulationConfig.ticksPerSecond),
    lagCompensationMs: rewindEnabled === 'false' ? 0 : rewindMs,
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
