import { arenaConfig, networkConfig } from './arena-settings.js'

import { survivalRules, survivalSchedule, type SurvivalSchedule } from './survival.js'

export const competitiveModeIds = [
  'ranked-duel',
  'practice-duel',
  'duo-battle',
  'ranked-survival',
  'team-wars',
] as const
export type CompetitiveMode = (typeof competitiveModeIds)[number]
export type GameMode = CompetitiveMode | 'endless' | 'private' | 'practice'
export interface GameModeRules {
  readonly survival?: SurvivalSchedule
  readonly territoryTarget?: number
  readonly symmetricField?: boolean
  readonly opponents: 'humans' | 'private-fill' | 'practice-ai'
  readonly duel?: 'human' | 'ai'
  readonly name: string
  readonly minPlayers: number
  readonly maxPlayers: number
  /** Side of the square playing field in world units. */
  readonly arenaSize: number
  readonly startingMass: number
  readonly durationSeconds: number | null
  readonly respawn: 'per-life' | 'eliminated' | 'team-wave'
  readonly teamSize: number
  readonly evolution: boolean
  readonly abilities: boolean
  readonly hazards: number
  readonly foodPerMillionUnits: number
  readonly events: 'standard' | 'frequent' | 'off'
  readonly victory: 'continuous' | 'last-side-standing' | 'territory-score'
  readonly rewards: 'public-life' | 'private-history' | 'ranked-placement' | 'none'
  readonly ranked: boolean
  readonly spectators: 'disabled' | 'private-opt-in' | 'eliminated-recap'
  /** Level and priority raise starting mass and the cell mass limit. See `growthRules`. */
  readonly growthBoosts: boolean
  /**
   * What an arena pack costs: current `mass`, or `crystals` charged by the host from the owner's
   * account (a free pack credit first). Crystal arenas never sell packs for mass.
   */
  readonly packCurrency: 'mass' | 'crystals'
}

const endless: GameModeRules = {
  opponents: 'humans',
  name: 'Endless Arena',
  minPlayers: 1,
  maxPlayers: networkConfig.capacity,
  arenaSize: arenaConfig.size,
  startingMass: arenaConfig.startMass,
  durationSeconds: null,
  respawn: 'per-life',
  teamSize: 1,
  evolution: true,
  abilities: true,
  hazards: arenaConfig.hazardCount,
  foodPerMillionUnits: (arenaConfig.foodTarget * 1e6) / arenaConfig.size ** 2,
  events: 'standard',
  victory: 'continuous',
  rewards: 'public-life',
  ranked: false,
  spectators: 'disabled',
  growthBoosts: true,
  packCurrency: 'crystals',
}
const finite: GameModeRules = {
  ...endless,
  growthBoosts: false,
  packCurrency: 'mass',
  name: 'Ranked Duel',
  minPlayers: 2,
  maxPlayers: 2,
  arenaSize: 2400,
  startingMass: 64,
  durationSeconds: 120,
  respawn: 'eliminated',
  evolution: false,
  abilities: false,
  hazards: 4,
  foodPerMillionUnits: 42,
  events: 'off',
  victory: 'last-side-standing',
  rewards: 'none',
  ranked: true,
}
export const duelConfig = Object.freeze({
  maxRounds: 3,
  winsRequired: 2,
  roundSeconds: 180,
  intermissionSeconds: 5,
  hostOverrunSeconds: 2,
  reconnectSeconds: 15,
  protectionSeconds: 2,
  spawnFraction: 0.24,
  spawnClearance: 115,
  abilityPairs: 1,
  counterPairs: 1,
  massPrecision: 6,
  initialRating: 1000,
  ratingK: 32,
  ratingScale: 400,
  silverRating: 1000,
  goldRating: 1200,
  platinumRating: 1400,
})
export function duelRank(rating: number | null) {
  if (rating === null) return 'Unranked'
  if (rating >= duelConfig.platinumRating) return 'Platinum'
  if (rating >= duelConfig.goldRating) return 'Gold'
  if (rating >= duelConfig.silverRating) return 'Silver'
  return 'Bronze'
}
const duel: GameModeRules = {
  ...finite,
  duel: 'human',
  symmetricField: true,
  durationSeconds: duelConfig.roundSeconds,
  abilities: true,
  evolution: true,
}
export const teamRules = Object.freeze({
  warsTeamCount: 2,
  warsTeamSize: 3,
  maxTeams: 4,
  maxTeamSize: 4,
  signalSeconds: 3,
  intelHz: 4,
  zoneRadius: 220,
  zoneOffsetFraction: 0.22,
  captureSeconds: 6,
  assistedCaptureBonus: 0.5,
  shieldSupportBonus: 0.5,
  incomeSeconds: 2,
  scoreLimit: 60,
  waveSeconds: 8,
  respawnDelaySeconds: 4,
  baseFraction: 0.27,
  seatSpacing: 250,
})
export function teamWarsRules(
  teams: number = teamRules.warsTeamCount,
  teamSize: number = teamRules.warsTeamSize,
): GameModeRules {
  if (
    !Number.isInteger(teams) ||
    teams < 2 ||
    teams > teamRules.maxTeams ||
    !Number.isInteger(teamSize) ||
    teamSize < 2 ||
    teamSize > teamRules.maxTeamSize
  )
    throw Error('Unsupported Team Wars roster size.')
  const capacity = teams * teamSize
  return { ...gameModes['team-wars'], teamSize, minPlayers: capacity, maxPlayers: capacity }
}
export const gameModes: Readonly<Record<GameMode, Readonly<GameModeRules>>> = Object.freeze({
  endless: Object.freeze(endless),
  private: Object.freeze({
    ...endless,
    name: 'Private Arena',
    opponents: 'private-fill',
    rewards: 'private-history',
    spectators: 'private-opt-in',
    // Friends' rooms keep mass packs: guests often have no account or crystals.
    packCurrency: 'mass',
  } as const),
  practice: Object.freeze({
    ...endless,
    name: 'Practice',
    maxPlayers: 1,
    growthBoosts: false,
    packCurrency: 'mass',
    rewards: 'none',
  } as const),
  'ranked-duel': Object.freeze(duel),
  'practice-duel': Object.freeze({
    ...duel,
    name: 'Practice Duel (AI)',
    opponents: 'practice-ai',
    duel: 'ai',
    ranked: false,
  } as const),
  'duo-battle': Object.freeze({
    ...finite,
    name: 'Duo Battle',
    symmetricField: true,
    minPlayers: 4,
    maxPlayers: 4,
    teamSize: 2,
    arenaSize: 3600,
    durationSeconds: 180,
    evolution: true,
    abilities: true,
    hazards: 8,
    ranked: true,
  }),
  'ranked-survival': Object.freeze({
    ...finite,
    name: 'Ranked Survival',
    minPlayers: survivalRules.defaultPlayers,
    maxPlayers: survivalRules.defaultPlayers,
    survival: survivalRules.phaseSeconds,
    spectators: 'eliminated-recap' as const,
    rewards: 'ranked-placement' as const,
    arenaSize: 5200,
    durationSeconds: survivalRules.phaseSeconds.reduce((a, b) => a + b, 0),
    startingMass: 48,
    hazards: survivalRules.defaultPlayers * 2,
    foodPerMillionUnits: 36,
    evolution: true,
    abilities: true,
  }),
  'team-wars': Object.freeze({
    ...finite,
    name: 'Team Wars',
    minPlayers: teamRules.warsTeamCount * teamRules.warsTeamSize,
    maxPlayers: teamRules.warsTeamCount * teamRules.warsTeamSize,
    teamSize: teamRules.warsTeamSize,
    arenaSize: 4400,
    durationSeconds: 240,
    hazards: 12,
    respawn: 'team-wave' as const,
    victory: 'territory-score' as const,
    territoryTarget: teamRules.scoreLimit,
    evolution: true,
    abilities: true,
    ranked: false,
  }),
})
export function survivalMode(
  players: number = survivalRules.defaultPlayers,
  schedule: SurvivalSchedule = survivalRules.phaseSeconds,
): GameModeRules {
  if (
    !Number.isInteger(players) ||
    players < survivalRules.minimumPlayers ||
    players > survivalRules.maximumPlayers
  )
    throw Error('Survival requires 8–16 players.')
  return {
    ...gameModes['ranked-survival'],
    minPlayers: players,
    maxPlayers: players,
    hazards: players * 2,
    survival: survivalSchedule(schedule),
    durationSeconds: schedule.reduce((a, b) => a + b, 0),
  }
}
export const matchTiming = Object.freeze({
  assemblySeconds: 120,
  countdownSeconds: 3,
  roundCompleteSeconds: 2,
  matchCompleteSeconds: 1,
  resultsSeconds: 12,
})
export function modeFoodTarget(rules: GameModeRules) {
  const densityTarget = (rules.foodPerMillionUnits * rules.arenaSize ** 2) / 1e6
  return rules.survival
    ? rules.maxPlayers * Math.round(densityTarget / rules.maxPlayers)
    : Math.round(densityTarget)
}
export function isCompetitiveMode(value: unknown): value is CompetitiveMode {
  return competitiveModeIds.some((id) => id === value)
}
