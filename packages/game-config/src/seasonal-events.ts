import type { GameMode } from './modes.js'
import type { WorldEventKind } from './world-events.js'
import { tierNames } from './ranked.js'
import type { Cosmetic } from './progression.js'

/**
 * Seasonal events run for days around the normal arena. Each one is a stored definition that the
 * server schedules and validates. Operators add or adjust events with a JSON file. No rebuild.
 */
export const seasonalThemes = ['harvest', 'invasion', 'void', 'championship'] as const
export type SeasonalTheme = (typeof seasonalThemes)[number]

/**
 * Objective metrics read authoritative records inside the event window.
 * - `gold`: event drops collected in public Endless lives (Golden Rain, Treasure Vault, void motes).
 * - `event`: qualifying participations in arena events of `kind`.
 * - `boss-hits`: pellets that struck the Broodheart, counted by the host.
 * - `void-seconds`: seconds spent inside a black hole's pull region.
 * - `lives`: public Endless lives with at least one minute of active play.
 * - `ranked-matches` and `ranked-wins`: qualified, unreversed ranked finishes in the event's modes.
 * - `ranked-rating`: the highest unreversed rating reached in the event's modes during the window.
 */
export const seasonalMetrics = [
  'gold',
  'event',
  'boss-hits',
  'void-seconds',
  'lives',
  'ranked-matches',
  'ranked-wins',
  'ranked-rating',
] as const
export type SeasonalMetric = (typeof seasonalMetrics)[number]
export const rankedMetrics: readonly SeasonalMetric[] = [
  'ranked-matches',
  'ranked-wins',
  'ranked-rating',
]

export interface SeasonalObjective {
  id: string
  name: string
  metric: SeasonalMetric
  kind?: WorldEventKind
  target: number
  xp: number
  coins: number
}
/**
 * Public Endless rooms only. `featured` replaces the arena event rotation while the event runs.
 * Ranked and private rooms never apply arena modifiers.
 */
export interface SeasonalArenaRules {
  featured: WorldEventKind[]
  /** Multiplies the gap between arena events. Below 1 makes events more frequent. */
  intervalScale: number
  /** Black holes scatter valuable motes inside their pull region. */
  voidMotes?: boolean
}
export interface SeasonalEventDefinition {
  id: string
  name: string
  theme: SeasonalTheme
  description: string
  announcement: string
  startsAt: string
  endsAt: string
  modes: GameMode[]
  eligibility: { minimumLevel: number; verifiedAccount: boolean }
  arena?: SeasonalArenaRules
  objectives: SeasonalObjective[]
  completion: { required: number; xp: number; coins: number; items: string[] }
  /** Existing designs shown with the event, including its own reward. */
  cosmetics: string[]
  rules: string[]
}

/** Void motes reuse the event drop path, so collection, expiry and drain are already accounted. */
export const voidMoteRules = Object.freeze({
  innerRadius: 220,
  outerRadius: 560,
  waveSeconds: 2,
  waveCount: 3,
  maxLive: 18,
  maxSpawned: 54,
  lifetime: 12,
})
export const seasonalEventLimits = Object.freeze({
  /** Rewards stay claimable this long after the event ends. */
  claimGraceHours: 72,
  maximumDays: 28,
  maximumObjectives: 6,
  maximumCoins: 500,
  maximumXp: 2000,
  minimumActiveSeconds: 60,
})

const hours = (start: Date, h: number) => new Date(start.getTime() + h * 3_600_000).toISOString()

/** The four initial events. `start` is a UTC day boundary. */
export function seasonalEventTemplates(start: Date): SeasonalEventDefinition[] {
  const day = 24
  return [
    {
      id: 'golden-harvest',
      name: 'Golden Harvest',
      theme: 'harvest',
      description: 'Golden Rain and Treasure Vaults fall more often across public arenas.',
      announcement: 'Golden Harvest has begun. Valuable energy is falling across the field.',
      startsAt: hours(start, 0),
      endsAt: hours(start, 7 * day),
      modes: ['endless'],
      eligibility: { minimumLevel: 1, verifiedAccount: false },
      arena: { featured: ['golden-rain', 'treasure-zone'], intervalScale: 0.75 },
      objectives: [
        {
          id: 'gather',
          name: 'Collect 60 golden particles',
          metric: 'gold',
          target: 60,
          xp: 60,
          coins: 15,
        },
        {
          id: 'rains',
          name: 'Take part in 4 Golden Rain events',
          metric: 'event',
          kind: 'golden-rain',
          target: 4,
          xp: 50,
          coins: 12,
        },
        {
          id: 'vaults',
          name: 'Complete 2 Treasure Vaults',
          metric: 'event',
          kind: 'treasure-zone',
          target: 2,
          xp: 50,
          coins: 12,
        },
      ],
      completion: { required: 3, xp: 80, coins: 20, items: ['harvest-sigil'] },
      cosmetics: ['harvest-sigil', 'ember-core', 'quasar-heart'],
      rules: [
        'Public Endless lives only.',
        'Gold counts when your organism collects it. Lost mass does not reduce progress.',
        'Rewards stay claimable for 72 hours after the event ends.',
      ],
    },
    {
      id: 'mutation-invasion',
      name: 'Mutation Invasion',
      theme: 'invasion',
      description: 'The Broodheart appears more often. Strike it together to repel the invasion.',
      announcement: 'Mutation Invasion: Broodhearts are spreading through public arenas.',
      startsAt: hours(start, 7 * day),
      endsAt: hours(start, 14 * day),
      modes: ['endless'],
      eligibility: { minimumLevel: 1, verifiedAccount: false },
      arena: { featured: ['world-boss', 'king-arena'], intervalScale: 0.8 },
      objectives: [
        {
          id: 'strike',
          name: 'Land 12 hits on a Broodheart',
          metric: 'boss-hits',
          target: 12,
          xp: 60,
          coins: 15,
        },
        {
          id: 'repel',
          name: 'Qualify in 3 Broodheart events',
          metric: 'event',
          kind: 'world-boss',
          target: 3,
          xp: 60,
          coins: 15,
        },
        {
          id: 'patrol',
          name: 'Play 5 active public lives',
          metric: 'lives',
          target: 5,
          xp: 30,
          coins: 8,
        },
      ],
      completion: { required: 2, xp: 80, coins: 20, items: ['invasion-crest'] },
      cosmetics: ['invasion-crest', 'void-collapse', 'spore-burst'],
      rules: [
        'Public Endless lives only.',
        'A hit counts when the room confirms your pellet struck the core.',
        'A Broodheart event qualifies after at least two confirmed hits.',
      ],
    },
    {
      id: 'void-awakening',
      name: 'Void Awakening',
      theme: 'void',
      description:
        'Black holes and Twin Gates open more often. Valuable motes drift inside each pull.',
      announcement: 'Void Awakening: the field tears open. Risk the pull for valuable motes.',
      startsAt: hours(start, 14 * day),
      endsAt: hours(start, 21 * day),
      modes: ['endless'],
      eligibility: { minimumLevel: 1, verifiedAccount: false },
      arena: { featured: ['black-hole', 'portals'], intervalScale: 0.8, voidMotes: true },
      objectives: [
        {
          id: 'brave',
          name: 'Spend 90 seconds inside a black hole’s pull',
          metric: 'void-seconds',
          target: 90,
          xp: 60,
          coins: 15,
        },
        {
          id: 'motes',
          name: 'Collect 30 void motes or gold',
          metric: 'gold',
          target: 30,
          xp: 50,
          coins: 12,
        },
        {
          id: 'survive',
          name: 'Survive 3 black holes',
          metric: 'event',
          kind: 'black-hole',
          target: 3,
          xp: 50,
          coins: 12,
        },
      ],
      completion: { required: 3, xp: 80, coins: 20, items: ['void-sigil'] },
      cosmetics: ['void-sigil', 'aurora-film', 'abyssal-bloom'],
      rules: [
        'Public Endless lives only.',
        'Motes appear between the core and the edge of a black hole. The core still drains mass.',
        'A black hole counts after two seconds inside its pull.',
      ],
    },
    {
      id: 'ranked-championship',
      name: 'Ranked Championship',
      theme: 'championship',
      description: 'Complete and win qualified ranked duels. Ranked rules are unchanged.',
      announcement: 'The Ranked Championship is open to verified competitors.',
      startsAt: hours(start, 0),
      endsAt: hours(start, 21 * day),
      modes: ['ranked-duel'],
      eligibility: { minimumLevel: 3, verifiedAccount: true },
      objectives: [
        {
          id: 'compete',
          name: 'Finish 10 ranked matches',
          metric: 'ranked-matches',
          target: 10,
          xp: 80,
          coins: 20,
        },
        {
          id: 'victor',
          name: 'Win 5 ranked matches',
          metric: 'ranked-wins',
          target: 5,
          xp: 80,
          coins: 20,
        },
        {
          id: 'contender',
          name: 'Reach a 1200 rating',
          metric: 'ranked-rating',
          target: 1200,
          xp: 100,
          coins: 25,
        },
      ],
      completion: { required: 2, xp: 120, coins: 30, items: ['championship-laurel'] },
      cosmetics: ['championship-laurel', 'founder-helix'],
      rules: [
        'Only finished, unreversed ranked matches count. Invalidated matches are removed.',
        'Matchmaking, ratings and arena rules are the same as every ranked match.',
        'Nothing in this event can be bought.',
      ],
    },
  ]
}

/**
 * Seasonal ranked rewards, paid once per account and mode after a season's ratings are final.
 * A match counts only if it finished, was never reversed and is within the per-opponent limit.
 */
export const rankedSeasonRewards = Object.freeze({
  /** Ranked matches may still settle shortly after a season ends. */
  settleAfterMinutes: 60,
  minimumMatches: 10,
  minimumOpponents: 3,
  perOpponentLimit: 3,
  tiers: Object.freeze({
    Bronze: { coins: 20, item: 'ranked-bronze' },
    Silver: { coins: 35, item: 'ranked-silver' },
    Gold: { coins: 55, item: 'ranked-gold' },
    Platinum: { coins: 80, item: 'ranked-platinum' },
    Diamond: { coins: 110, item: 'ranked-diamond' },
    Master: { coins: 150, item: 'ranked-master' },
    Grandmaster: { coins: 200, item: 'ranked-grandmaster' },
  }) as Record<(typeof tierNames)[number], { coins: number; item: string }>,
})

const reward = (
  id: string,
  name: string,
  slot: Cosmetic['slot'],
  rarity: Cosmetic['rarity'],
  color: string,
  glyph: string,
  source: 'event' | 'ranked',
  description: string,
): Cosmetic => ({
  id,
  name,
  slot,
  rarity,
  price: 0,
  color,
  glyph,
  variant: 1,
  pattern: 'glyph',
  source,
  description,
})
/** Earned designs. They cannot be bought and stay owned after their event or season. */
export const earnedDesigns: Cosmetic[] = [
  reward(
    'harvest-sigil',
    'Harvest Sigil',
    'badge',
    'Epic',
    '#ffcf5a',
    '❂',
    'event',
    'Awarded for completing Golden Harvest.',
  ),
  reward(
    'invasion-crest',
    'Invasion Crest',
    'banner',
    'Epic',
    '#ff7a5c',
    '✹',
    'event',
    'Awarded for repelling the Mutation Invasion.',
  ),
  reward(
    'void-sigil',
    'Void Sigil',
    'victory',
    'Epic',
    '#b18cff',
    '◉',
    'event',
    'Awarded for completing Void Awakening.',
  ),
  reward(
    'championship-laurel',
    'Championship Laurel',
    'badge',
    'Legendary',
    '#f4e08a',
    '❦',
    'event',
    'Awarded for completing the Ranked Championship.',
  ),
  ...(
    [
      ['bronze', 'Bronze', 'Common', '#c98b5b', '▲'],
      ['silver', 'Silver', 'Common', '#c9d4dc', '◆'],
      ['gold', 'Gold', 'Rare', '#ffd257', '★'],
      ['platinum', 'Platinum', 'Rare', '#8fe3dc', '✦'],
      ['diamond', 'Diamond', 'Epic', '#8ac8ff', '♦'],
      ['master', 'Master', 'Legendary', '#d99bff', '♛'],
      ['grandmaster', 'Grandmaster', 'Mythic', '#ff8fb8', '♔'],
    ] as const
  ).map(([id, tier, rarity, color, glyph]) =>
    reward(
      'ranked-' + id,
      tier + ' Competitor',
      'badge',
      rarity,
      color,
      glyph,
      'ranked',
      'Finished a ranked season at ' + tier + ' with enough legitimate matches.',
    ),
  ),
]
