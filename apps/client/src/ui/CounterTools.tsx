import { useState } from 'react'
import { arenaConfig, type CounterTool } from '@mutant-io/game-config'
import { usesLabel } from '../game/arena-hud'
import type { GameSession } from '../game/session'
import { ArenaActionButton } from './ArenaActionButton'
import { FieldDialog } from './FieldDialog'
import { Icon } from './Icons'

export function CounterTools({
  state,
  cast,
  buy,
}: {
  state: ReturnType<GameSession['getSnapshot']>
  cast: (tool: CounterTool) => void
  buy: (tool: CounterTool) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <div className="counter-tools" role="group" aria-label="Counter-tools">
        {state.toolSlots.map(({ id, name, key, charges, remaining, description }) => (
          <ArenaActionButton
            key={id}
            className={'counter-tool ' + id}
            aria-label={name}
            aria-keyshortcuts={key}
            aria-describedby={'stock-' + id + ' clock-' + id}
            disabled={!charges || remaining > 0}
            title={name + ' (' + key + '). ' + description}
            activate={() => cast(id)}
          >
            <Icon name={id} size={18} />
            <span>{name}</span>
            <small id={'stock-' + id}>{usesLabel(charges)}</small>
            <kbd id={'clock-' + id}>{remaining ? remaining + 's' : key}</kbd>
          </ArenaActionButton>
        ))}
        <button
          type="button"
          className="refill-tools"
          aria-label="Refill tools"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen(true)}
        >
          <Icon name="plus" size={16} /> Refill
        </button>
      </div>
      {open && (
        <FieldDialog title="Refill tools" close={() => setOpen(false)} dismissOnBackdrop>
          <div className="tool-shop">
            <div className="refill-balance">
              <span>Available to spend</span>
              <output aria-label="Available to spend">{state.spendableMass} mass</output>
            </div>
            <ul>
              {state.toolSlots.map(({ id, name, charges, pack, purchaseFailure, costLabel }) => (
                <li key={id} className={id}>
                  <span className="refill-icon">
                    <Icon name={id} size={22} />
                  </span>
                  <div className="refill-stock">
                    <strong>{name}</strong>
                    <small id={'refill-stock-' + id} aria-live="polite">
                      {usesLabel(charges)} left
                    </small>
                  </div>
                  <button
                    type="button"
                    aria-label={'Buy ' + name + ' pack'}
                    aria-describedby={'pack-' + id + ' refill-stock-' + id}
                    disabled={!!purchaseFailure}
                    title={purchaseFailure}
                    onClick={() => buy(id)}
                  >
                    <span id={'pack-' + id}>
                      Buy {usesLabel(pack.uses)} <small>{costLabel}</small>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <p>
              Eat a hexagonal counter pickup for one use. Diamond ability pickups activate on
              contact. Refills last for this life.{' '}
              {state.crystalPacks
                ? 'Here packs cost crystals; a free credit from the daily wheel is used first.'
                : arenaConfig.metabolicFloor + ' mass stays in reserve.'}
            </p>
          </div>
        </FieldDialog>
      )}
    </>
  )
}
