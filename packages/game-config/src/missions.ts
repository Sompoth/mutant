import { speciesRules, type Species } from './evolution.js'
import type { GameMode } from './modes.js'
import { worldEventRules, type WorldEventKind } from './world-events.js'

/**
 * Objectives read authoritative receipts. Life objectives count completed public Endless lives.
 * Ranked objectives count qualified, unreversed ranked finishes.
 */
export type MissionObjective =
  | 'food'
  | 'absorb'
  | 'survive'
  | 'evolve'
  | 'evolve-species'
  | 'evolution-paths'
  | 'abilities'
  | 'counters'
  | 'events'
  | 'event-kind'
  | 'peak'
  | 'ranked-complete'
  | 'ranked-win'
export type MissionKind = 'daily' | 'weekly' | 'seasonal' | 'event'
export type MissionDifficulty = 'easy' | 'normal' | 'hard'
export interface MissionTemplate {
  id: string
  kind: MissionKind
  objective: MissionObjective
  /** `{target}`, `{species}` and `{event}` are replaced when the mission is shown. */
  name: string
  target: number
  difficulty: MissionDifficulty
  xp: number
  coins: number
  /** Any one available mode makes the mission assignable. Progress counts only these modes. */
  modes: readonly GameMode[]
  species?: Species
}

export const lifeModes = ['endless'] as const satisfies readonly GameMode[]
export const rankedModes = [
  'ranked-duel',
  'duo-battle',
  'ranked-survival',
] as const satisfies readonly GameMode[]
export const rankedObjectives: readonly MissionObjective[] = ['ranked-complete', 'ranked-win']

export const missionRules = {
  /** Daily missions reset at 00:00 UTC. Weekly challenges reset on Monday at 00:00 UTC. */
  dailyCount: { newPlayer: 3, regular: 4 },
  /** An account with fewer completed public lives receives only easy daily missions. */
  newPlayerLives: 5,
  weeklyCount: 3,
  /** A completed mission remains claimable for this long after its window closes. */
  dailyClaimHours: 48,
  weeklyClaimDays: 7,
  eventClaimDays: 7,
  /** Regular daily sets draw one easy, two normal and one hard mission. */
  regularMix: ['easy', 'normal', 'normal', 'hard'] as readonly MissionDifficulty[],
} as const

const daily = (
  id: string,
  objective: MissionObjective,
  name: string,
  target: number,
  difficulty: MissionDifficulty,
  xp: number,
  coins: number,
  extra: Partial<MissionTemplate> = {},
): MissionTemplate => ({
  id,
  kind: 'daily',
  objective,
  name,
  target,
  difficulty,
  xp,
  coins,
  modes: rankedObjectives.includes(objective) ? rankedModes : lifeModes,
  ...extra,
})
const weekly = (
  id: string,
  objective: MissionObjective,
  name: string,
  target: number,
  difficulty: MissionDifficulty,
  xp: number,
  coins: number,
): MissionTemplate => ({
  ...daily(id, objective, name, target, difficulty, xp, coins),
  kind: 'weekly',
})

/** Legacy daily IDs (hunt, survive, event, adapt, grow) keep their meaning for existing claims. */
export const missionTemplates: readonly MissionTemplate[] = [
  daily('forage', 'food', 'Consume {target} nutrients', 150, 'easy', 20, 8),
  daily('survive', 'survive', 'Survive five minutes', 300, 'easy', 25, 12),
  daily('grow', 'peak', 'Reach {target} mass in one life', 250, 'easy', 25, 12),
  daily('first-bites', 'absorb', 'Absorb {target} opponents', 3, 'easy', 20, 8),
  daily('evolve-predator', 'evolve-species', 'Evolve into a {species}', 1, 'easy', 20, 8, {
    species: 'predator',
  }),
  daily('feast', 'food', 'Consume {target} nutrients', 600, 'normal', 30, 12),
  daily('hunt', 'absorb', 'Absorb {target} opponents', 10, 'normal', 40, 16),
  daily('abilities', 'abilities', 'Use {target} abilities', 5, 'normal', 25, 10),
  daily('event', 'events', 'Participate in a world event', 1, 'normal', 20, 10),
  daily('evolve-titan', 'evolve-species', 'Evolve into a {species}', 1, 'normal', 25, 10, {
    species: 'titan',
  }),
  daily('evolve-lancer', 'evolve-species', 'Evolve into a {species}', 1, 'normal', 25, 10, {
    species: 'lancer',
  }),
  daily('adapt', 'evolution-paths', 'Try two different species', 2, 'normal', 25, 12),
  daily(
    'ranked-complete',
    'ranked-complete',
    'Complete {target} ranked matches',
    2,
    'normal',
    35,
    12,
  ),
  daily('counters', 'counters', 'Counter {target} rival abilities', 2, 'hard', 40, 16),
  daily('evolve-phantom', 'evolve-species', 'Evolve into a {species}', 1, 'hard', 35, 14, {
    species: 'phantom',
  }),
  daily('apex', 'peak', 'Reach {target} mass in one life', 1000, 'hard', 45, 18),
  daily('ranked-win', 'ranked-win', 'Win a ranked match', 1, 'hard', 45, 18),
  weekly(
    'weekly-ranked',
    'ranked-complete',
    'Complete {target} ranked matches',
    10,
    'normal',
    120,
    40,
  ),
  weekly('weekly-survive', 'survive', 'Survive a cumulative 60 minutes', 3600, 'normal', 120, 40),
  weekly('weekly-events', 'events', 'Participate in {target} world events', 5, 'normal', 110, 35),
  weekly(
    'weekly-paths',
    'evolution-paths',
    'Use {target} different evolution paths',
    3,
    'normal',
    100,
    35,
  ),
  weekly('weekly-mass', 'peak', 'Reach {target} mass in one life', 1500, 'hard', 130, 45),
  weekly('weekly-hunter', 'absorb', 'Absorb {target} opponents', 40, 'normal', 120, 40),
  weekly('weekly-forager', 'food', 'Consume {target} nutrients', 3000, 'easy', 90, 30),
  weekly('weekly-counters', 'counters', 'Counter {target} rival abilities', 8, 'hard', 130, 45),
]
/** Every account receives each seasonal challenge whose modes are available. */
export const seasonalChallenges: readonly MissionTemplate[] = [
  {
    ...weekly(
      'season-absorb',
      'absorb',
      'Absorb {target} opponents this season',
      250,
      'normal',
      300,
      80,
    ),
    kind: 'seasonal',
  },
  {
    ...weekly(
      'season-events',
      'events',
      'Participate in {target} world events this season',
      25,
      'normal',
      300,
      80,
    ),
    kind: 'seasonal',
  },
  {
    ...weekly(
      'season-ranked',
      'ranked-win',
      'Win {target} ranked matches this season',
      15,
      'hard',
      350,
      100,
    ),
    kind: 'seasonal',
  },
]
/** One event mission each week, rotating through the active season's featured events. */
export const eventMissionTemplate: MissionTemplate = {
  ...weekly(
    'event-featured',
    'event-kind',
    'Take part in {target} {event} events',
    2,
    'normal',
    80,
    25,
  ),
  kind: 'event',
}

/** The player-facing title of an assigned mission. */
export function missionName(
  template: Pick<MissionTemplate, 'name' | 'target' | 'species'>,
  event?: WorldEventKind | null,
) {
  return template.name
    .replace('{target}', template.target.toLocaleString('en-US'))
    .replace('{species}', template.species ? speciesRules[template.species].name : '')
    .replace('{event}', event ? worldEventRules[event].name : 'featured')
}

/** Optional seven-day cycle. A missed day pauses the cycle without resetting it. Coins only. */
export const loginRewards = [5, 5, 10, 5, 10, 10, 25] as const

export type AchievementMetric =
  | 'food'
  | 'absorbs'
  | 'humans'
  | 'bestSeconds'
  | 'peak'
  | 'bestMulti'
  | 'counters'
  | 'events'
  | 'escapes'
  | 'evolutions'
  | 'rankedWins'
  | 'rankTier'
export interface AchievementDefinition {
  id: string
  name: string
  description: string
  category: 'combat' | 'growth' | 'survival' | 'evolution' | 'events' | 'competitive'
  metric: AchievementMetric
  target: number
  /** Hidden achievements show only a placeholder until earned. */
  hidden?: boolean
}
/** Rank tiers count from Bronze = 0. Silver is 1, Gold 2 and Platinum 3. */
export const achievementDefinitions: readonly AchievementDefinition[] = [
  {
    id: 'first-absorption',
    name: 'First Bite',
    description: 'Fully absorb an opponent.',
    category: 'combat',
    metric: 'absorbs',
    target: 1,
  },
  {
    id: 'hunter',
    name: 'First Rival',
    description: 'Fully consume a human opponent.',
    category: 'combat',
    metric: 'humans',
    target: 1,
  },
  {
    id: 'double-take',
    name: 'Double Take',
    description: 'Absorb two opponents within the multi-kill window.',
    category: 'combat',
    metric: 'bestMulti',
    target: 2,
  },
  {
    id: 'chain-reaction',
    name: 'Chain Reaction',
    description: 'Absorb three opponents within the multi-kill window.',
    category: 'combat',
    metric: 'bestMulti',
    target: 3,
  },
  {
    id: 'feeding-frenzy',
    name: 'Feeding Frenzy',
    description: 'Absorb five opponents within the multi-kill window.',
    category: 'combat',
    metric: 'bestMulti',
    target: 5,
    hidden: true,
  },
  {
    id: 'forager',
    name: 'Field Forager',
    description: 'Consume 100 nutrients.',
    category: 'growth',
    metric: 'food',
    target: 100,
  },
  {
    id: 'mass-500',
    name: 'Sizeable Culture',
    description: 'Reach 500 mass in one life.',
    category: 'growth',
    metric: 'peak',
    target: 500,
  },
  {
    id: 'mass-2000',
    name: 'Colony Scale',
    description: 'Reach 2,000 mass in one life.',
    category: 'growth',
    metric: 'peak',
    target: 2000,
  },
  {
    id: 'mass-5000',
    name: 'Leviathan',
    description: 'Reach 5,000 mass in one life.',
    category: 'growth',
    metric: 'peak',
    target: 5000,
    hidden: true,
  },
  {
    id: 'survivor',
    name: 'Long Watch',
    description: 'Survive 300 seconds in one life.',
    category: 'survival',
    metric: 'bestSeconds',
    target: 300,
  },
  {
    id: 'survive-900',
    name: 'Enduring Strain',
    description: 'Survive 15 minutes in one life.',
    category: 'survival',
    metric: 'bestSeconds',
    target: 900,
  },
  {
    id: 'survive-1800',
    name: 'Unbroken',
    description: 'Survive 30 minutes in one life.',
    category: 'survival',
    metric: 'bestSeconds',
    target: 1800,
    hidden: true,
  },
  {
    id: 'escape',
    name: 'Clean Escape',
    description: 'Break a sustained pursuit and reach safety.',
    category: 'survival',
    metric: 'escapes',
    target: 1,
  },
  {
    id: 'first-evolution',
    name: 'First Mutation',
    description: 'Evolve into any species.',
    category: 'evolution',
    metric: 'evolutions',
    target: 1,
  },
  {
    id: 'counter-first',
    name: 'Countermeasure',
    description: 'Cancel a rival ability with a counter-tool.',
    category: 'combat',
    metric: 'counters',
    target: 1,
  },
  {
    id: 'counter-25',
    name: 'Field Medic',
    description: 'Cancel 25 rival abilities with counter-tools.',
    category: 'combat',
    metric: 'counters',
    target: 25,
  },
  {
    id: 'observer',
    name: 'Anomaly Witness',
    description: 'Participate in three events.',
    category: 'events',
    metric: 'events',
    target: 3,
  },
  {
    id: 'event-25',
    name: 'Storm Chaser',
    description: 'Participate in 25 world events.',
    category: 'events',
    metric: 'events',
    target: 25,
  },
  {
    id: 'first-ranked-win',
    name: 'First Victory',
    description: 'Win a ranked match.',
    category: 'competitive',
    metric: 'rankedWins',
    target: 1,
  },
  {
    id: 'rank-silver',
    name: 'Silver Standing',
    description: 'Reach Silver in any ranked mode.',
    category: 'competitive',
    metric: 'rankTier',
    target: 1,
  },
  {
    id: 'rank-gold',
    name: 'Gold Standing',
    description: 'Reach Gold in any ranked mode.',
    category: 'competitive',
    metric: 'rankTier',
    target: 2,
  },
  {
    id: 'rank-platinum',
    name: 'Platinum Standing',
    description: 'Reach Platinum in any ranked mode.',
    category: 'competitive',
    metric: 'rankTier',
    target: 3,
    hidden: true,
  },
]
