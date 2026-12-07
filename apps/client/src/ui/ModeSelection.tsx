import { gameModes } from '@mutant-io/game-config'
import type { DirectoryView, LobbyAccount } from '@mutant-io/shared'
import { modeChoice, type LobbyMode } from '../game/lobby-modes'
import { Icon, type IconName } from './Icons'

const modes = [
  ['endless', 'endless', 'Humans only · Casual'],
  ['ranked-duel', 'duel', '1v1 · Competitive'],
  ['practice', 'scope', '1v1 · AI opponent'],
  ['duo-battle', 'people', '2v2 · Team combat'],
  ['ranked-survival', 'trophy', 'Last survivor wins'],
  ['team-wars', 'flag', 'Territory control'],
  ['private', 'lock', 'Invite your friends'],
] as const satisfies readonly (readonly [string, IconName, string])[]
export function ModeSelection({
  directory,
  account,
  selected,
  select,
  busy,
  openPrivate,
}: {
  directory: DirectoryView | null | undefined
  account: LobbyAccount | null
  selected: LobbyMode
  select: (v: LobbyMode) => void
  busy: boolean
  openPrivate: (create: boolean) => void
}) {
  return (
    <section className="mode-selector" aria-labelledby="select-mode">
      <div className="mode-heading">
        <h2 id="select-mode">Game modes</h2>
        <span className="lobby-population" role="status">
          <i />
          {directory
            ? directory.humans + ' online'
            : directory === null
              ? 'Directory offline'
              : 'Connecting…'}
        </span>
      </div>
      <div className="mode-list">
        {modes.map(([id, icon, description]) => {
          const choice = modeChoice(id, directory, account)
          const name =
            id === 'private' ? 'Private Rooms' : id === 'practice' ? 'Practice' : gameModes[id].name
          const card = (
            <button
              type="button"
              className="mode-card"
              key={id}
              data-mode={id}
              aria-label={name}
              aria-pressed={selected === id}
              aria-describedby={'desc-' + id}
              disabled={busy || !choice.intent}
              onClick={() => select(id)}
            >
              <span className="mode-emblem">
                <Icon name={icon} size={20} />
              </span>
              <span className="mode-name">{name}</span>
              <span className="mode-detail" id={'desc-' + id}>
                {description}
                {choice.status && <small>{choice.status}</small>}
              </span>
              {!choice.intent ? (
                <Icon name="lock" size={13} />
              ) : selected === id ? (
                <span className="selected-pip" aria-hidden="true" />
              ) : null}
            </button>
          )
          return id === 'private' ? (
            <section className="private-mode" aria-label="Private Rooms" key={id}>
              {card}
              <div>
                <button
                  type="button"
                  aria-label="Create private room"
                  onClick={() => openPrivate(true)}
                >
                  Create
                </button>
                <button type="button" aria-label="Join room" onClick={() => openPrivate(false)}>
                  Join
                </button>
              </div>
            </section>
          ) : (
            card
          )
        })}
      </div>
    </section>
  )
}
