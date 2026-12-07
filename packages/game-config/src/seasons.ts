import { shopCatalog, progressionRules } from './progression.js'
import { genesisPassTrack, type BattlePassRules } from './battle-pass.js'
import { rankedDefaults } from './ranked.js'
import type { WorldEventKind } from './world-events.js'

export const dayMs = 86_400_000
export const seasonDefaults = {
  durationDays: 45,
  upcomingDays: 7,
  endingDays: 3,
  claimGraceDays: 14,
  activeWindowSeconds: 30,
  maximumRecordedOpponentsPerLife: 96,
  objectiveXp: 5,
  accountCurve: { first: progressionRules.xpPerLevel, increment: 0 },
} as const

export type SeasonStatus =
  | 'scheduled'
  | 'upcoming'
  | 'active'
  | 'ending-soon'
  | 'completed'
  | 'archived'
export type WeeklyMetric = 'food' | 'humans' | 'objectives'
export interface SeasonRules {
  battlePass: BattlePassRules
  seasonalXpPercent: number
  milestones: { id: string; name: string; xp: number; coins: number }[]
  weeklyMissions: {
    id: string
    name: string
    metric: WeeklyMetric
    target: number
    xp: number
    coins: number
  }[]
  ranked: {
    carryPercent: number
    minimumSeconds: number
    completionXp: number
    victoryXp: number
    dailyXp: number
    rewardWins: number
    rewardGames: number
    rewardCoins: number
  }
  featuredEvents: WorldEventKind[]
  catalog: string[]
}
export interface SeasonDefinition {
  id: string
  name: string
  description: string
  theme: string
  startsAt: string
  endsAt: string
  upcomingAt: string
  endingAt: string
  claimUntil: string
  rules: SeasonRules
}
export function genesisSeason(start: Date, id: string = rankedDefaults.season): SeasonDefinition {
  const iso = (days: number) => new Date(start.getTime() + days * dayMs).toISOString()
  const d = seasonDefaults
  return {
    id,
    name: 'Genesis',
    theme: 'Observation Field',
    description: 'Trace the first mutations of the Observation Field.',
    startsAt: iso(0),
    endsAt: iso(d.durationDays),
    upcomingAt: iso(-d.upcomingDays),
    endingAt: iso(d.durationDays - d.endingDays),
    claimUntil: iso(d.durationDays + d.claimGraceDays),
    rules: {
      seasonalXpPercent: 100,
      battlePass: {
        trackXp: true,
        first: 100,
        increment: 20,
        tiers: 50,
        percent: 100,
        track: genesisPassTrack({ first: 100, increment: 20, tiers: 50 }),
      },
      milestones: [
        { id: 'first-culture', name: 'First Culture', xp: 150, coins: 5 },
        { id: 'field-researcher', name: 'Field Researcher', xp: 600, coins: 15 },
        { id: 'genesis-scholar', name: 'Genesis Scholar', xp: 1800, coins: 30 },
      ],
      weeklyMissions: [
        {
          id: 'forage',
          name: 'Collect 300 nutrients',
          metric: 'food',
          target: 300,
          xp: 45,
          coins: 8,
        },
        {
          id: 'rivals',
          name: 'Absorb five human opponents',
          metric: 'humans',
          target: 5,
          xp: 55,
          coins: 10,
        },
        {
          id: 'fieldwork',
          name: 'Complete three arena objectives',
          metric: 'objectives',
          target: 3,
          xp: 60,
          coins: 12,
        },
      ],
      ranked: {
        carryPercent: 50,
        minimumSeconds: 60,
        completionXp: 12,
        victoryXp: 8,
        dailyXp: 80,
        rewardGames: 10,
        rewardWins: 3,
        rewardCoins: 25,
      },
      featuredEvents: ['golden-rain', 'treasure-zone', 'world-boss'],
      catalog: shopCatalog().map((item) => item.id),
    },
  }
}
export function seasonStatus(s: SeasonDefinition, at: number): SeasonStatus {
  if (at < Date.parse(s.upcomingAt)) return 'scheduled'
  if (at < Date.parse(s.startsAt)) return 'upcoming'
  if (at < Date.parse(s.endingAt)) return 'active'
  if (at < Date.parse(s.endsAt)) return 'ending-soon'
  return at < Date.parse(s.claimUntil) ? 'completed' : 'archived'
}
/** Level one begins at zero. Each subsequent interval costs first + increment × completed intervals. */
export function xpLevel(xp: number, curve: { first: number; increment: number }) {
  const { first, increment } = curve
  if (xp === 0) return { level: 1, floor: 0, next: first }
  const linear = first - increment / 2
  const n =
    increment === 0
      ? Math.floor(xp / first)
      : Math.floor((2 * xp) / (Math.sqrt(linear * linear + 2 * increment * xp) + linear))
  const floor = n * first + (increment * n * (n - 1)) / 2
  return { level: n + 1, floor, next: floor + first + n * increment }
}
