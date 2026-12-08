import { describe, expect, it } from 'vitest'
import { readArenaOptions, readServerConfig } from '../src/config.js'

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

  it('reads room capacity, snapshot rate, reconnect grace and spawn shield from the deployment', () => {
    expect(
      readArenaOptions({
        ROOM_CAPACITY: '4',
        SNAPSHOT_HZ: '10',
        RECONNECT_SECONDS: '2',
        DUEL_RECONNECT_SECONDS: '8',
        DUEL_ROUND_SECONDS: '120',
        RANKED_DUEL_ENABLED: 'true',
        SPAWN_PROTECTION_SECONDS: '1',
      }),
    ).toEqual({
      capacity: 4,
      snapshotHz: 10,
      graceSeconds: 2,
      duelReconnectSeconds: 8,
      duelRoundSeconds: 120,
      practiceDuelEnabled: true,
      rankedDuelEnabled: true,
      unratedDuelEnabled: false,
      survivalEnabled: false,
      survivalPlayers: 8,
      survivalPhases: [45, 45, 45, 55, 50, 60],
      duoBattleEnabled: false,
      duoRoundSeconds: 180,
      teamWarsTeams: 2,
      teamWarsSize: 3,
      teamWarsScoreLimit: 60,
      protectionSeconds: 1,
      lagCompensationMs: 1000,
      populationTarget: 40,
      botDifficulty: 'normal',
      botDiagnostics: false,
      eventTools: false,
    })
    expect(readArenaOptions({ PRACTICE_DUEL_ENABLED: 'false' }).practiceDuelEnabled).toBe(false)
    expect(() => readArenaOptions({ PRACTICE_DUEL_ENABLED: 'on' })).toThrow('PRACTICE_DUEL_ENABLED')
    expect(() => readArenaOptions({ TEAM_WARS_TEAM_COUNT: '5' })).toThrow('TEAM_WARS_TEAM_COUNT')
    expect(() => readArenaOptions({ DUO_BATTLE_ENABLED: 'on' })).toThrow('DUO_BATTLE_ENABLED')
    expect(
      readArenaOptions({
        NODE_ENV: 'production',
        DUO_BATTLE_ENABLED: 'true',
        COMPETITIVE_PREVIEW_MODES: 'team-wars',
      }),
    ).not.toHaveProperty('previewModes')
    expect(() => readArenaOptions({ SNAPSHOT_HZ: '31' })).toThrow('SNAPSHOT_HZ')
    expect(() => readArenaOptions({ ROOM_CAPACITY: '0' })).toThrow('ROOM_CAPACITY')
    expect(readArenaOptions({ LAG_COMPENSATION_MS: '0' }).lagCompensationMs).toBe(0)
    expect(readArenaOptions({ LAG_COMPENSATION_MS: '1000' }).lagCompensationMs).toBe(1000)
    expect(() => readArenaOptions({ LAG_COMPENSATION_MS: '1001' })).toThrow('LAG_COMPENSATION_MS')
  })

  it('can disable rival rewind independently of its configured maximum', () => {
    expect(
      readArenaOptions({ ABSORPTION_LAG_COMPENSATION_ENABLED: 'false', LAG_COMPENSATION_MS: '100' })
        .lagCompensationMs,
    ).toBe(0)
    expect(
      readArenaOptions({ ABSORPTION_LAG_COMPENSATION_ENABLED: 'true', LAG_COMPENSATION_MS: '100' })
        .lagCompensationMs,
    ).toBe(100)
    expect(
      readArenaOptions({ ABSORPTION_LAG_COMPENSATION_ENABLED: 'true' }).lagCompensationMs,
    ).toBe(1000)
    expect(readArenaOptions({}).lagCompensationMs).toBe(1000)
    expect(() => readArenaOptions({ ABSORPTION_LAG_COMPENSATION_ENABLED: 'yes' })).toThrow(
      'ABSORPTION_LAG_COMPENSATION_ENABLED',
    )
  })

  it('accepts an empty AI population and restricts the decision inspector to development', () => {
    expect(
      readArenaOptions({
        ROOM_POPULATION_TARGET: '0',
        BOT_DIFFICULTY: 'hard',
        NODE_ENV: 'development',
      }),
    ).toMatchObject({ populationTarget: 0, botDifficulty: 'hard', botDiagnostics: true })
    expect(readArenaOptions({ NODE_ENV: 'production' }, true).botDiagnostics).toBe(false)
    expect(() => readArenaOptions({ BOT_DIFFICULTY: 'maximum' })).toThrow('BOT_DIFFICULTY')
    for (const value of ['', '-1', '101', '1.5'])
      expect(() => readArenaOptions({ ROOM_POPULATION_TARGET: value })).toThrow(
        'ROOM_POPULATION_TARGET',
      )
  })

  it('rejects an empty host', () => {
    expect(() => readServerConfig({ SERVER_HOST: ' ' })).toThrow('SERVER_HOST')
  })
})
