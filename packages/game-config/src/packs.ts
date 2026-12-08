import { isCounterTool, type CounterTool } from './counter-tools.js'
import { isSpecies, type Species } from './evolution.js'

/** An ability pack (by species) or a counter-tool pack (by tool). */
export type ArenaPack = Species | CounterTool
export const isArenaPack = (value: unknown): value is ArenaPack =>
  isSpecies(value) || isCounterTool(value)

/**
 * Crystal prices of one arena pack in modes whose `packCurrency` is `crystals`. A pack grants the
 * same uses as a mass-bought pack. A free pack credit, such as a daily wheel prize, is spent first.
 */
export const packCrystalPrices: Readonly<Record<ArenaPack, number>> = Object.freeze({
  predator: 10,
  titan: 15,
  spiky: 20,
  phantom: 25,
  disruptor: 10,
  dust: 8,
  wave: 12,
})

/** Free pack credits are stored per pack up to this many. */
export const maxPackCredits = 99

/**
 * The daily login wheel: one spin per server UTC day. `weight` is the relative chance of a
 * segment. Coin segments pay coins; pack segments add one free arena pack credit.
 */
export type WheelPrize = { kind: 'coins'; coins: number } | { kind: 'pack'; pack: ArenaPack }
export const loginWheel: readonly { id: string; prize: WheelPrize; weight: number }[] = [
  { id: 'coins-50', prize: { kind: 'coins', coins: 50 }, weight: 24 },
  { id: 'pack-predator', prize: { kind: 'pack', pack: 'predator' }, weight: 10 },
  { id: 'coins-100', prize: { kind: 'coins', coins: 100 }, weight: 16 },
  { id: 'pack-disruptor', prize: { kind: 'pack', pack: 'disruptor' }, weight: 10 },
  { id: 'coins-200', prize: { kind: 'coins', coins: 200 }, weight: 8 },
  { id: 'pack-titan', prize: { kind: 'pack', pack: 'titan' }, weight: 8 },
  { id: 'pack-dust', prize: { kind: 'pack', pack: 'dust' }, weight: 10 },
  { id: 'pack-spiky', prize: { kind: 'pack', pack: 'spiky' }, weight: 5 },
  { id: 'coins-500', prize: { kind: 'coins', coins: 500 }, weight: 2 },
  { id: 'pack-wave', prize: { kind: 'pack', pack: 'wave' }, weight: 4 },
  { id: 'pack-phantom', prize: { kind: 'pack', pack: 'phantom' }, weight: 3 },
]
export const loginWheelById = new Map(loginWheel.map((s) => [s.id, s]))
/** The segment a uniform number in [0, 1) lands on. */
export function wheelSegment(unit: number) {
  const total = loginWheel.reduce((sum, s) => sum + s.weight, 0)
  let at = Math.min(Math.max(unit, 0), 1 - Number.EPSILON) * total
  for (const s of loginWheel) {
    if (at < s.weight) return s
    at -= s.weight
  }
  return loginWheel[loginWheel.length - 1]!
}
