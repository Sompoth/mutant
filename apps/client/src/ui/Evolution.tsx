import { firstUnlockMass, speciesChoices, speciesRules, type Species } from '@mutant-io/game-config'
import type { GameSession } from '../game/session'
import { Icon } from './Icons'

type View = ReturnType<GameSession['getSnapshot']>
export function EvolutionChoice({
  state,
  choose,
  close,
}: {
  state: View
  choose: (species: Species) => void
  close: () => void
}) {
  return (
    <section className="evolution-choice hud-panel" aria-labelledby="evolution-heading">
      <header>
        <h2 id="evolution-heading">{state.species ? 'Switch ability' : 'Choose your evolution'}</h2>
        {state.species ? (
          <button className="close-choice" onClick={close} aria-label="Close ability choices">
            Close
          </button>
        ) : (
          <span>Unlocks by peak mass</span>
        )}
      </header>
      <div className="evolution-options">
        {speciesChoices.map((id) => {
          const species = speciesRules[id]
          return (
            <button
              key={id}
              className={'species-card ' + id}
              aria-label={'Evolve into ' + species.name}
              aria-describedby={'trait-' + id + ' power-' + id + ' tier-' + id}
              disabled={
                !state.unlocked.includes(id) || state.species === id || state.abilityActive > 0
              }
              onClick={() => choose(id)}
            >
              <span className="species-art" aria-hidden="true" />
              <strong>{species.name}</strong>
              <span className="trait" id={'trait-' + id}>
                {species.description}
              </span>
              <span className="choice-ability" id={'power-' + id}>
                {species.ability.name}
                {species.ability.cost > 0 && <> · {species.ability.cost} mass</>}
              </span>
              <small className="unlock-tier" id={'tier-' + id}>
                {state.species === id
                  ? 'Equipped'
                  : (state.unlocked.includes(id) ? 'Unlocked · ' : 'Requires ') +
                    species.unlockMass +
                    ' mass'}
              </small>
            </button>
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
        {'Evolve at ' + firstUnlockMass}
      </span>
    )
  const active = state.abilityActive > 0
  const status = active
    ? 'Active ' + state.abilityActive.toFixed(1) + 's'
    : state.abilityCooldown > 0
      ? 'Cooldown ' + Math.ceil(state.abilityCooldown) + 's'
      : (state.abilityUnavailable ?? 'Ready')
  return (
    <button
      className={'ability-control game-action hud-panel ' + state.species}
      aria-label={'Use ' + state.ability.name}
      aria-describedby="ability-status"
      onClick={activate}
      title={state.ability.name + ' · ' + status}
    >
      <span className="species-art" aria-hidden="true" />
      <span>
        <strong>{state.ability.name}</strong>
        <small id="ability-status">{status}</small>
      </span>
      <kbd>Q</kbd>
    </button>
  )
}
