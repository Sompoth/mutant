import { arenaConfig } from './arena-settings.js'

/**
 * Growth boosts in Endless arenas (public and private). An owner's account level and spending
 * priority raise the mass each life starts with and the mass a single cell can reach. Other modes,
 * including every ranked mode, use the same starting mass for everyone and no cell limit.
 */
export const growthRules = Object.freeze({
  /** Mass. The largest a single cell can grow at level 1 and priority 0. */
  baseCellMassLimit: 2500,
  /** Starting mass gained every two account levels, up to `maxLevelStartMass`. */
  startMassPerTwoLevels: 1,
  maxLevelStartMass: 30,
  /** Cell mass limit gained per account level above 1, up to `maxLevelCellMass`. */
  cellMassPerLevel: 25,
  maxLevelCellMass: 1500,
  /**
   * US cents of completed real-money purchases, net of refunds, that reach priority 1 to 5.
   * Sandbox purchases count only on a server running sandbox payments.
   */
  priorityThresholdsMinor: [500, 2000, 5000, 10_000, 25_000] as readonly number[],
  /** Starting mass and cell mass limit added per priority tier. */
  startMassPerPriority: 4,
  cellMassPerPriority: 250,
})
export interface GrowthBoost {
  level: number
  priority: number
  /** Mass each life starts with. */
  startMass: number
  /** Largest mass of a single cell. */
  cellMassLimit: number
}
/** Priority tier 0–5 for net lifetime spending in US cents. */
export function priorityFor(spentMinor: number) {
  return growthRules.priorityThresholdsMinor.filter((t) => spentMinor >= t).length
}
export function growthBoost(level: number, priority: number): GrowthBoost {
  const l = Math.max(1, Math.floor(level)),
    p = Math.max(0, Math.min(growthRules.priorityThresholdsMinor.length, Math.floor(priority)))
  const r = growthRules
  return {
    level: l,
    priority: p,
    startMass:
      arenaConfig.startMass +
      Math.min(r.maxLevelStartMass, Math.floor((l - 1) / 2) * r.startMassPerTwoLevels) +
      p * r.startMassPerPriority,
    cellMassLimit:
      r.baseCellMassLimit +
      Math.min(r.maxLevelCellMass, (l - 1) * r.cellMassPerLevel) +
      p * r.cellMassPerPriority,
  }
}
