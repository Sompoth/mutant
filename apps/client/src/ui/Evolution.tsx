import { useEffect, useRef } from 'react'
import { firstUnlockMass, speciesChoices, speciesRules, type Species } from '@mutant-io/game-config'
import { usesLabel } from '../game/arena-hud'
import type { GameSession } from '../game/session'
import { ArenaActionButton } from './ArenaActionButton'
import { Icon } from './Icons'

type View = ReturnType<GameSession['getSnapshot']>
export function EvolutionChoice({
  state,
  choose,
  refill,
  close,
}: {
  state: View
  choose: (species: Species) => void
  refill: (species: Species) => void
  close: () => void
}) {
  const panel = useRef<HTMLElement>(null)
  useEffect(() => {
    function outside(event: PointerEvent) {
      const target = event.target
      if (
        target instanceof Element &&
        !panel.current?.contains(target) &&
        !target.closest('.switch-ability')
      )
        close()
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape)
    }
  }, [close])
  return (
    <section ref={panel} className="evolution-choice hud-panel" aria-labelledby="evolution-heading">
      <header>
        <h2 id="evolution-heading">Ability shop</h2>
        <button className="close-choice" onClick={close} aria-label="Close ability choices">
          Close
        </button>
      </header>
      <div className="evolution-options">
        {speciesChoices.map((id) => {
          const species = speciesRules[id]
          return (
            <div className="pack-choice" key={id}>
              <button
                className={'species-card ' + id}
                aria-label={
                  (state.charges[id] === undefined ? 'Buy ' : 'Equip ') + species.ability.name
                }
                aria-describedby={'trait-' + id + ' power-' + id + ' tier-' + id}
                disabled={
                  !!state.purchaseFailures[id] || state.species === id || state.abilityActive > 0
                }
                onClick={() => choose(id)}
              >
                <span className="species-art" aria-hidden="true" />
                <strong>{species.ability.name}</strong>
                <span className="trait" id={'trait-' + id}>
                  {species.description}
                </span>
                <span className="choice-ability" id={'power-' + id}>
                  {state.charges[id] === undefined
                    ? species.ability.cost + ' mass · ' + usesLabel(species.ability.charges)
                    : usesLabel(state.charges[id]) + ' left'}{' '}
                  · {species.ability.duration}s
                </span>
                <small className="unlock-tier" id={'tier-' + id}>
                  {state.species === id
                    ? 'Equipped'
                    : (state.purchaseFailures[id] ??
                      (state.charges[id] === undefined ? 'Buy pack' : 'Equip'))}
                </small>
              </button>
              {(state.charges[id] !== undefined || state.abilityActive > 0) && (
                <button
                  type="button"
                  className="pack-refill"
                  aria-label={
                    (state.charges[id] === undefined ? 'Stock ' : 'Refill ') + species.ability.name
                  }
                  disabled={!!state.refillFailures[id]}
                  title={state.refillFailures[id]}
                  onClick={() => refill(id)}
                >
                  +{usesLabel(species.ability.charges)} · {species.ability.cost} mass
                </button>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}

export function AbilityControl({
  state,
  activate,
}: {
  state: ReturnType<GameSession['getSnapshot']>
  activate: () => void
}) {
  if (state.evolutionAvailable) return null
  if (!state.species || !state.ability)
    return (
      <span
        className="ability-slot hud-panel"
        title={'Ability locked until evolution at ' + firstUnlockMass + ' mass'}
      >
        <Icon name="lock" size={15} />
        {'Abilities at ' + firstUnlockMass}
      </span>
    )
  const active = state.abilityActive > 0
  const status = active
    ? 'Active ' + state.abilityActive.toFixed(1) + 's'
    : state.abilityCooldown > 0
      ? 'Cooldown ' + Math.ceil(state.abilityCooldown) + 's'
      : (state.abilityUnavailable ?? 'Ready')
  return (
    <ArenaActionButton
      className={'ability-control game-action hud-panel ' + state.species}
      aria-label={'Use ' + state.ability.name}
      aria-describedby="ability-status ability-charges"
      activate={activate}
      title={state.ability.name + ' · ' + status}
    >
      <span className="species-art" aria-hidden="true" />
      <span>
        <strong>{state.ability.name}</strong>
        <small id="ability-status">{status}</small>
        <small id="ability-charges">{usesLabel(state.charges[state.species] ?? 0)} left</small>
      </span>
      <kbd>Q</kbd>
    </ArenaActionButton>
  )
}
