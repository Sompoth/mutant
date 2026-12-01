import { arenaConfig, firstUnlockMass, speciesRules, type Species } from '@mutant-io/game-config'
import type { Player } from './entities.js'

export function canEvolve(player: Player, species?: Species) {
  return (
    player.diedAt === null &&
    player.cells.size > 0 &&
    player.peakMass >= (species ? speciesRules[species].unlockMass : firstUnlockMass)
  )
}
export function activeAbility(player: Player | undefined, tick: number) {
  return player?.species && player.abilityUntil > tick
    ? speciesRules[player.species].ability
    : undefined
}
export function isPhased(player: Player | undefined, tick: number) {
  return activeAbility(player, tick)?.intangible === true
}
export function absorptionRatio(defender: Player) {
  return (
    arenaConfig.consumeRatio * (defender.species ? speciesRules[defender.species].defenderRatio : 1)
  )
}
export function abilityFailure(player: Player, tick: number, mass: number) {
  if (!player.cells.size) return 'Respawn to use an ability.'
  if (!player.species)
    return canEvolve(player)
      ? 'Choose a species first.'
      : 'Evolution unlocks at ' + firstUnlockMass + ' mass.'
  const a = speciesRules[player.species].ability
  if (player.abilityUntil > tick) return a.name + ' is already active.'
  if (player.abilityReadyAt > tick) return a.name + ' is cooling down.'
  if (a.cost && mass - a.cost < arenaConfig.metabolicFloor)
    return 'Needs ' + (a.cost + arenaConfig.metabolicFloor) + ' mass'
  return undefined
}
