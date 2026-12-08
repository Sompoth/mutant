import {
  arenaConfig,
  firstUnlockMass,
  isSpecies,
  speciesRules,
  type CounterTool,
  type Species,
} from '@mutant-io/game-config'
import type { Player } from './entities.js'
import { ticksFor } from './fixed-step.js'

export function canEvolve(player: Player, species?: Species) {
  return (
    player.diedAt === null &&
    player.cells.size > 0 &&
    player.peakMass >= (species ? speciesRules[species].unlockMass : firstUnlockMass)
  )
}
type FormState = Pick<Player, 'species' | 'abilityUntil'> & Partial<Pick<Player, 'fieldSpecies'>>

export function activeAbility(player: FormState | undefined, tick: number) {
  const source = player?.fieldSpecies ?? player?.species
  return player && source && player.abilityUntil > tick ? speciesRules[source].ability : undefined
}
/** Tick at which this ability's own cooldown ends. Each ability keeps a separate cooldown. */
export function abilityReadyAt(player: Pick<Player, 'abilityReadyAt'>, species: Species) {
  return player.abilityReadyAt[species] ?? 0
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
  if (!fromField)
    player.abilityReadyAt = {
      ...player.abilityReadyAt,
      [species]: tick + ticksFor(ability.cooldown),
    }
}

export function isPhased(player: FormState | undefined, tick: number) {
  return activeAbility(player, tick)?.intangible === true
}
/** Dust makes an active Phantom visible while its physical phase continues. */
export function isHidden(player: Player | undefined, tick: number) {
  return isPhased(player, tick) && (player?.revealedUntil ?? 0) <= tick
}
export function packMassFailure(mass: number, cost: number) {
  if (mass - cost < arenaConfig.metabolicFloor)
    return 'Needs ' + (arenaConfig.metabolicFloor + cost) + ' current mass.'
  return undefined
}
function unlockFailure(player: Player, id: Species) {
  if (player.diedAt !== null || !player.cells.size) return 'Respawn to use an ability.'
  return 'Unlocks at ' + speciesRules[id].unlockMass + ' peak mass.'
}
/** Why an empty pack cannot be refilled as part of an action. Crystal packs are bought separately. */
export function emptyPackFailure(mass: number, cost: number, name: string, crystalPacks: boolean) {
  return crystalPacks
    ? 'No ' + name + ' charges. Buy a pack with crystals.'
    : packMassFailure(mass, cost)
}
export function abilityPackFailure(player: Player, id: Species, mass: number) {
  if (!canEvolve(player, id)) return unlockFailure(player, id)
  return packMassFailure(mass, speciesRules[id].ability.cost)
}
/** Why the host cannot grant a pack bought with crystals now. */
export function packGrantFailure(player: Player, pack: Species | CounterTool) {
  if (player.diedAt !== null || !player.cells.size) return 'Respawn to buy a pack.'
  if (isSpecies(pack) && !canEvolve(player, pack)) return unlockFailure(player, pack)
  return undefined
}
/** Equipping a form whose pack is empty buys a fresh pack from current mass, where packs cost mass. */
export function purchaseFailure(player: Player, id: Species, mass: number, crystalPacks = false) {
  if (!canEvolve(player, id)) return unlockFailure(player, id)
  const a = speciesRules[id].ability
  if (!player.charges[id]) return emptyPackFailure(mass, a.cost, a.name, crystalPacks)
  return undefined
}
/** A base form's traits apply while its own ability is active. */
export function activeForm(player: FormState | undefined, tick: number) {
  return player?.species && !player.fieldSpecies && player.abilityUntil > tick
    ? speciesRules[player.species]
    : undefined
}
export function absorptionRatio(defender: FormState, tick: number) {
  return arenaConfig.consumeRatio * (activeForm(defender, tick)?.defenderRatio ?? 1)
}
/** Why the ability for `species` (the equipped one by default) cannot start now. */
export function abilityFailure(player: Player, tick: number, species = player.species) {
  if (!player.cells.size) return 'Respawn to use an ability.'
  const active = activeAbility(player, tick)
  if (active) return active.name + ' is already active.'
  if (!species)
    return canEvolve(player)
      ? 'Purchase an ability pack first.'
      : 'Evolution unlocks at ' + firstUnlockMass + ' mass.'
  const a = speciesRules[species].ability
  if (abilityReadyAt(player, species) > tick) return a.name + ' is cooling down.'
  if (!player.charges[species]) return 'No charges left. Refill in the ability shop.'
  return undefined
}
/**
 * Why pressing an ability's own key cannot cast it now. An empty pack is bought from current
 * mass as part of the cast, so only unlock, an active effect, cooldown and mass can refuse it.
 */
export function castFailure(
  player: Player,
  tick: number,
  species: Species,
  mass: number,
  crystalPacks = false,
) {
  if (!player.cells.size) return 'Respawn to use an ability.'
  if (!canEvolve(player, species)) return unlockFailure(player, species)
  const active = activeAbility(player, tick)
  if (active) return active.name + ' is already active.'
  const a = speciesRules[species].ability
  if (abilityReadyAt(player, species) > tick) return a.name + ' is cooling down.'
  if (!player.charges[species]) return emptyPackFailure(mass, a.cost, a.name, crystalPacks)
  return undefined
}
