import {
  arenaConfig,
  firstUnlockMass,
  mutationParents,
  speciesChoices,
  speciesRules,
  type Species,
} from '@mutant-io/game-config'
import type { Player } from './entities.js'
import { ticksFor } from './fixed-step.js'

export function canEvolve(player: Player, species?: Species) {
  return (
    player.diedAt === null &&
    player.cells.size > 0 &&
    (!species ||
      !mutationParents[species] ||
      player.charges[species] !== undefined ||
      (!!player.species && mutationParents[species]!.includes(player.species))) &&
    player.peakMass >= (species ? speciesRules[species].unlockMass : firstUnlockMass)
  )
}
type FormState = Pick<Player, 'species' | 'abilityUntil'> & Partial<Pick<Player, 'fieldSpecies'>>

export function activeAbility(player: FormState | undefined, tick: number) {
  const source = player?.fieldSpecies ?? player?.species
  return player && source && player.abilityUntil > tick ? speciesRules[source].ability : undefined
}
/** Start one active effect. A field pickup borrows the ability without changing the equipped pack or its cooldown. */
export function beginAbility(player: Player, species: Species, tick: number, fromField: boolean) {
  const ability = speciesRules[species].ability
  player.fieldSpecies = fromField ? species : null
  player.abilityStartedAt = tick
  player.abilityUntil = tick + ticksFor(ability.duration)
  player.abilityAim = { ...player.aim }
  player.protectedUntil = 0
  player.revealedUntil = 0
  if (!fromField) player.abilityReadyAt = tick + ticksFor(ability.cooldown)
}

export function isPhased(player: FormState | undefined, tick: number) {
  return activeAbility(player, tick)?.intangible === true
}
/** Dust makes an active Phantom visible while its physical phase continues. */
export function isHidden(player: Player | undefined, tick: number) {
  return isPhased(player, tick) && (player?.revealedUntil ?? 0) <= tick
}
export function nextPurchased(player: Player) {
  const start = player.species ? speciesChoices.indexOf(player.species) + 1 : 0
  for (let n = 0; n < speciesChoices.length; n++) {
    const id = speciesChoices[(start + n) % speciesChoices.length]!
    if ((player.charges[id] ?? 0) > 0) return id
  }
  return undefined
}
export function packMassFailure(mass: number, cost: number) {
  if (mass - cost < arenaConfig.metabolicFloor)
    return 'Needs ' + (arenaConfig.metabolicFloor + cost) + ' current mass.'
  return undefined
}
function unlockFailure(player: Player, id: Species) {
  if (player.peakMass < speciesRules[id].unlockMass)
    return 'Requires ' + speciesRules[id].unlockMass + ' peak mass.'
  const parents = mutationParents[id]
  return parents
    ? 'Equip ' + parents.map((s) => speciesRules[s].name).join(' or ') + '.'
    : 'Respawn to evolve.'
}
export function abilityPackFailure(player: Player, id: Species, mass: number) {
  if (!canEvolve(player, id)) return unlockFailure(player, id)
  return packMassFailure(mass, speciesRules[id].ability.cost)
}
export function purchaseFailure(player: Player, id: Species, mass: number) {
  if (!canEvolve(player, id)) return unlockFailure(player, id)
  if (player.charges[id] === 0) return 'Pack spent. Refill to equip.'
  if (player.charges[id] === undefined) return packMassFailure(mass, speciesRules[id].ability.cost)
  return undefined
}
export function activeForm(player: FormState | undefined, tick: number) {
  return player?.species &&
    ((!player.fieldSpecies && player.abilityUntil > tick) || mutationParents[player.species])
    ? speciesRules[player.species]
    : undefined
}
export function absorptionRatio(defender: FormState, tick: number) {
  return arenaConfig.consumeRatio * (activeForm(defender, tick)?.defenderRatio ?? 1)
}
export function abilityFailure(player: Player, tick: number) {
  if (!player.cells.size) return 'Respawn to use an ability.'
  const active = activeAbility(player, tick)
  if (active) return active.name + ' is already active.'
  if (!player.species)
    return canEvolve(player)
      ? 'Purchase an ability pack first.'
      : 'Evolution unlocks at ' + firstUnlockMass + ' mass.'
  const a = speciesRules[player.species].ability
  if (player.abilityReadyAt > tick) return a.name + ' is cooling down.'
  if (!player.charges[player.species]) return 'No charges left. Refill in the ability shop.'
  return undefined
}
