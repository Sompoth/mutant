import { evolutionConfig, speciesChoices, speciesRules, type Species } from '@mutant-io/game-config'
import type { GameSession } from '../game/session'
import { Icon } from './Icons'

export function EvolutionChoice({ choose }: { choose: (species: Species) => void }) {
  return (
    <section className="evolution-choice hud-panel" aria-labelledby="evolution-heading">
      <header>
        <h2 id="evolution-heading">Choose your evolution</h2>
        <span>For this life</span>
      </header>
      <div className="evolution-options">
        {speciesChoices.map((id) => {
          const species = speciesRules[id]
          return (
            <button
              key={id}
              className={'species-card ' + id}
              aria-label={'Evolve into ' + species.name}
              aria-describedby={'trait-' + id + ' power-' + id}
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
        title={'Ability locked until evolution at ' + evolutionConfig.unlockMass + ' mass'}
      >
        <Icon name="lock" size={15} />
        {'Evolve at ' + evolutionConfig.unlockMass}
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
