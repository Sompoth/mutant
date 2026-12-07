import { progressionRules as rules, seasonDefaults } from '@mutant-io/game-config'

/**
 * XP and coins one public life earns before the account's daily caps. The adapter applies the
 * caps. Kept pure so the economy workload measures exactly what the server pays.
 */
export function lifeEarnings(life: {
  activeSeconds: number
  food: number
  creditedHumans: number
  humans: number
  bots: number
  events: number
  objectives: number
  species: number
}) {
  const r = rules.xp
  const active = life.food > 0 || life.humans + life.bots + life.events + life.species > 0
  const xp = active
    ? Math.floor(life.activeSeconds / r.survivalInterval) +
      Math.floor(life.food / r.foodInterval) +
      life.creditedHumans * r.human +
      life.bots * r.bot +
      life.species * r.species +
      life.events * r.event +
      life.objectives * seasonDefaults.objectiveXp
    : 0
  return { xp, coins: Math.floor(xp / rules.xpPerCoin) }
}
