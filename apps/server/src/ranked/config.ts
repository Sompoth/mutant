import { rankedDefaults, type RankedSettings } from '@mutant-io/game-config'

/** Read at process startup. An assignment retains its season and calculation settings until settlement. */
export function readRankedSettings(env: NodeJS.ProcessEnv = process.env): RankedSettings {
  const settings: RankedSettings = { ...rankedDefaults }
  const season = env.RANKED_SEASON ?? settings.season
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(season) || season === 'preseason')
    throw Error('Invalid RANKED_SEASON.')
  const floors = env.RANKED_TIER_FLOORS?.split(',').map(Number) ?? settings.rankFloors
  if (
    floors.length !== 6 ||
    floors.some(
      (n, i) => !Number.isInteger(n) || n <= 0 || n > 50000 || (i > 0 && n <= floors[i - 1]!),
    )
  )
    throw Error('RANKED_TIER_FLOORS requires six increasing ratings.')
  const values: Partial<Record<Exclude<keyof RankedSettings, 'season' | 'rankFloors'>, number>> = {}
  for (const key of Object.keys(rankedDefaults) as (keyof RankedSettings)[]) {
    if (key === 'season' || key === 'rankFloors') continue
    const name = 'RANKED_' + key.replace(/[A-Z]/g, (s) => '_' + s).toUpperCase()
    if (env[name] === undefined) continue
    const value = Number(env[name])
    if (!env[name]?.trim() || !Number.isSafeInteger(value) || value < 1 || value > 100000)
      throw Error(name + ' must be a positive integer up to 100000.')
    values[key] = value
  }
  const result = { ...settings, ...values, season, rankFloors: floors }
  if (
    result.establishedMatches < result.placementMatches ||
    result.maximumGap < result.initialGap ||
    result.pageSize > 100 ||
    result.queueCapacity > 512 ||
    result.queueCapacity < 2
  )
    throw Error('Invalid ranked settings bounds.')
  return result
}
