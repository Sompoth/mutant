import { abilityKeys, counterplay, speciesRules, wasdAbilityKeys } from '@mutant-io/game-config'
import { usesLabel } from '../game/arena-hud'
import type { GameSession } from '../game/session'
import { ArenaActionButton } from './ArenaActionButton'

type View = ReturnType<GameSession['getSnapshot']>
type Slot = View['abilitySlots'][number]

function slotStatus(state: View, slot: Slot) {
  if (slot.active) {
    if (state.abilityWindup > 0) return 'Charging ' + state.abilityWindup.toFixed(1) + 's'
    return 'Active ' + state.abilityActive.toFixed(1) + 's'
  }
  if (state.peak < slot.unlockMass) return 'Unlocks at ' + slot.unlockMass
  if (slot.cooldown > 0) return 'Cooldown ' + slot.cooldown + 's'
  if (slot.charges > 0) return usesLabel(slot.charges) + ' left'
  return slot.costLabel
}

/** One button per ability, each on its own fixed key. An empty pack is bought (mass or crystals) on press. */
export function AbilityBar({ state, cast }: { state: View; cast: (id: Slot['id']) => void }) {
  const keys = state.mode === 'wasd' ? wasdAbilityKeys : abilityKeys
  return (
    <div className="ability-bar" role="group" aria-label="Abilities">
      {state.fieldSpecies && state.ability && (
        <span
          className={'ability-control hud-panel field-ability ' + state.fieldSpecies}
          role="status"
          aria-label="Field ability"
        >
          <span className="species-art" aria-hidden="true" />
          <span>
            <strong>{state.ability.name}</strong>
            <small>Active {state.abilityActive.toFixed(1)}s</small>
          </span>
        </span>
      )}
      {state.abilitySlots.map((slot) => {
        const status = slotStatus(state, slot)
        const locked = state.peak < slot.unlockMass
        return (
          <ArenaActionButton
            key={slot.id}
            className={
              'ability-control game-action hud-panel ' +
              slot.id +
              (slot.active ? ' active' : '') +
              (slot.failure && !slot.active ? ' unavailable' : '')
            }
            aria-label={'Use ' + slot.name}
            aria-disabled={!!slot.failure && !slot.active}
            activate={() => cast(slot.id)}
            title={
              slot.name +
              ' · ' +
              (slot.failure ?? status) +
              (locked ? '' : ' · ' + counterplay[speciesRules[slot.id].ability.effect])
            }
          >
            <span className="species-art" aria-hidden="true" />
            <span>
              <strong>{slot.name}</strong>
              <small>{status}</small>
            </span>
            <kbd>{keys[slot.id]}</kbd>
          </ArenaActionButton>
        )
      })}
    </div>
  )
}
