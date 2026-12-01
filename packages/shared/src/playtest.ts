/** Stable bit positions in the first-party playtest aggregate. Append new events at the end. */
export const playtestEvents = [
  'landing',
  'quick_play',
  'join',
  'first_food',
  'first_split',
  'first_evolution',
  'death',
  'respawn',
  'return_lobby',
  'shop_visit',
  'coin_purchase',
  'returning',
] as const
export type PlaytestEvent = (typeof playtestEvents)[number]
export const playtestMask = (event: PlaytestEvent) => 1 << playtestEvents.indexOf(event)
export type PlaytestVisit = {
  id: string
  cohort: 'public' | 'internal'
  seen: number
  seconds: number
}
export function validPlaytestVisit(value: unknown): value is PlaytestVisit {
  if (!value || typeof value !== 'object') return false
  const data = value as Partial<PlaytestVisit>
  return (
    Object.keys(value).every((key) => ['id', 'cohort', 'seen', 'seconds'].includes(key)) &&
    typeof data.id === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(data.id) &&
    (data.cohort === 'internal' || data.cohort === 'public') &&
    typeof data.seen === 'number' &&
    Number.isInteger(data.seen) &&
    data.seen > 0 &&
    data.seen < 2 ** playtestEvents.length &&
    (data.seen & playtestMask('landing')) !== 0 &&
    typeof data.seconds === 'number' &&
    Number.isInteger(data.seconds) &&
    data.seconds >= 0 &&
    data.seconds <= 86400
  )
}
