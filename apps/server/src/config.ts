import {
  botConfig,
  duelConfig,
  isCompetitiveMode,
  teamRules,
  survivalRules,
  survivalSchedule,
  gameModes,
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
  const practiceDuel = env.PRACTICE_DUEL_ENABLED
  if (practiceDuel !== undefined && practiceDuel !== 'true' && practiceDuel !== 'false')
    throw Error('PRACTICE_DUEL_ENABLED must be true or false.')
  const duelEnabled = env.RANKED_DUEL_ENABLED
  if (duelEnabled !== undefined && duelEnabled !== 'true' && duelEnabled !== 'false')
    throw Error('RANKED_DUEL_ENABLED must be true or false.')
  const unratedDuel = env.UNRATED_DUEL_ENABLED
  if (unratedDuel !== undefined && unratedDuel !== 'true' && unratedDuel !== 'false')
    throw Error('UNRATED_DUEL_ENABLED must be true or false.')
  const duoEnabled = env.DUO_BATTLE_ENABLED
  if (duoEnabled !== undefined && duoEnabled !== 'true' && duoEnabled !== 'false')
    throw Error('DUO_BATTLE_ENABLED must be true or false.')
  const survivalEnabled = env.RANKED_SURVIVAL_ENABLED
  if (survivalEnabled !== undefined && survivalEnabled !== 'true' && survivalEnabled !== 'false')
    throw Error('RANKED_SURVIVAL_ENABLED must be true or false.')
  const previews = (env.COMPETITIVE_PREVIEW_MODES ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (!previews.every(isCompetitiveMode))
    throw new Error('Unknown mode in COMPETITIVE_PREVIEW_MODES.')
  return {
    ...(previews.length && env.NODE_ENV !== 'production'
      ? { previewModes: [...new Set(previews)] }
      : {}),
    survivalEnabled: survivalEnabled === 'true',
    survivalPlayers: setting(
      'SURVIVAL_PLAYERS',
      survivalRules.defaultPlayers,
      survivalRules.maximumPlayers,
      survivalRules.minimumPlayers,
    ),
    survivalPhases:
      env.SURVIVAL_PHASE_SECONDS === undefined
        ? survivalRules.phaseSeconds
        : survivalSchedule(env.SURVIVAL_PHASE_SECONDS.split(',').map(Number)),
    duoBattleEnabled: duoEnabled === 'true',
    duoRoundSeconds: setting(
      'DUO_ROUND_SECONDS',
      gameModes['duo-battle'].durationSeconds!,
      gameModes['duo-battle'].durationSeconds!,
    ),
    teamWarsScoreLimit: setting('TEAM_WARS_SCORE_LIMIT', teamRules.scoreLimit, 1000),
    teamWarsTeams: setting('TEAM_WARS_TEAM_COUNT', teamRules.warsTeamCount, teamRules.maxTeams, 2),
    teamWarsSize: setting('TEAM_WARS_TEAM_SIZE', teamRules.warsTeamSize, teamRules.maxTeamSize, 2),
    practiceDuelEnabled: practiceDuel !== 'false',
    rankedDuelEnabled: duelEnabled === 'true',
    unratedDuelEnabled: unratedDuel === 'true',
    duelRoundSeconds: setting(
      'DUEL_ROUND_SECONDS',
      duelConfig.roundSeconds,
      duelConfig.roundSeconds,
    ),
    duelReconnectSeconds: setting('DUEL_RECONNECT_SECONDS', duelConfig.reconnectSeconds, 60),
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
/** Premium Battle Pass fixtures for local testing. Refused outright when NODE_ENV is production. */
export function readDevelopmentGrants(env: NodeJS.ProcessEnv) {
  const value = env.BATTLE_PASS_DEV_GRANTS
  if (value === undefined || value === 'false') return false
  if (value !== 'true') throw Error('BATTLE_PASS_DEV_GRANTS must be true or false.')
  if (env.NODE_ENV === 'production')
    throw Error('BATTLE_PASS_DEV_GRANTS cannot be enabled in production.')
  return true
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
