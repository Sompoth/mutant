export const rankedDefaults = Object.freeze({
  season: 'season-1',
  startingRating: 1000,
  placementMatches: 10,
  placementK: 40,
  standardK: 32,
  establishedK: 16,
  establishedMatches: 100,
  scale: 400,
  rankFloors: Object.freeze([1000, 1200, 1400, 1600, 1800, 2000]),
  initialGap: 75,
  gapStep: 25,
  expandSeconds: 10,
  maximumGap: 500,
  maximumRttMs: 1200,
  initialLatencyGapMs: 150,
  latencyStepMs: 50,
  repeatMinutes: 30,
  dailyPairLimit: 2,
  readySeconds: 20,
  earlyDepartureSeconds: 90,
  arrivalSeconds: 45,
  heartbeatSeconds: 30,
  probeSeconds: 12,
  queueCapacity: 128,
  pageSize: 20,
})
export type RankedSettings = {
  [K in keyof typeof rankedDefaults]: K extends 'season'
    ? string
    : K extends 'rankFloors'
      ? readonly number[]
      : number
}
export const tierNames = [
  'Bronze',
  'Silver',
  'Gold',
  'Platinum',
  'Diamond',
  'Master',
  'Grandmaster',
] as const
export function ratingTier(
  rating: number,
  played: number,
  rules: Pick<RankedSettings, 'rankFloors' | 'placementMatches'>,
) {
  if (played < rules.placementMatches) return 'Unranked'
  return tierNames[rules.rankFloors.filter((floor) => rating >= floor).length]!
}
export function duelRatingChange(
  rating: number,
  opponent: number,
  games: number,
  score: 0 | 0.5 | 1,
  settings: RankedSettings,
) {
  const k = ratingK(games, settings)
  const raw = k * (score - 1 / (1 + 10 ** ((opponent - rating) / settings.scale)))
  return { k, delta: Math.sign(raw) * Math.round(Math.abs(raw)) }
}
function ratingK(games: number, settings: RankedSettings) {
  return games < settings.placementMatches
    ? settings.placementK
    : games >= settings.establishedMatches
      ? settings.establishedK
      : settings.standardK
}
/** Expected fraction of this field outranked. A tied cohort splits its occupied places. */
export function survivalRatingChange(
  self: { rating: number; place: number },
  opponents: readonly { rating: number; place: number }[],
  games: number,
  s: RankedSettings,
) {
  let observed = 0,
    expected = 0
  for (const rival of opponents) {
    observed += self.place < rival.place ? 1 : self.place === rival.place ? 0.5 : 0
    expected += 1 / (1 + 10 ** ((rival.rating - self.rating) / s.scale))
  }
  const k = ratingK(games, s),
    change = opponents.length ? (k * (observed - expected)) / opponents.length : 0
  return { k, delta: Math.sign(change) * Math.round(Math.abs(change)) }
}
