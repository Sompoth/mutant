import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  defaultPrivateSettings,
  lobbyLimits,
  validCode,
  type DirectoryView,
  type Launch,
  type LobbyAccount,
  type QueueMode,
} from '@mutant-io/shared'
import { gameModes, speciesChoices, speciesRules } from '@mutant-io/game-config'
import { usesLabel } from '../game/arena-hud'
import type { PresentationSettings } from '../game/preferences'
import { loadDirectory, prepareEntry, type ArenaEntry } from '../network/lobby'
import { Collection } from './Collection'
import { FieldDialog } from './FieldDialog'
import type { FieldSection } from './FieldBook'
import { ModeSelection } from './ModeSelection'
import { Icon, type IconName } from './Icons'

type Panel = 'Public rooms' | 'Create private room' | 'Join room' | 'Collection' | 'How to play'
const socialLinks = [
  ['Friends', 'people', 'Friends'],
  ['Rankings', 'trophy', 'Leaderboards'],
  ['History', 'history', 'Match history'],
  ['Collection', 'box', 'Collection'],
  ['Profile', 'person', 'Player profile'],
  ['Party', 'endless', 'Party management'],
  ['Clans', 'flag', 'Clans'],
] as const satisfies readonly (readonly [string, IconName, string])[]
export function Lobby({
  settings,
  online,
  practice,
  tutorial,
  ranked,
  account,
  fieldSection,
}: {
  account: LobbyAccount | null
  fieldSection: (section: FieldSection) => void
  settings: PresentationSettings
  online: (entry: ArenaEntry) => void
  practice: () => void
  tutorial: () => void
  ranked: (mode: QueueMode, tab?: 'record' | 'ladder') => void
}) {
  const { nickname } = useSyncExternalStore(settings.subscribe, settings.get)
  const [code, setCode] = useState(
    () => new URL(location.href).searchParams.get('room')?.trim().toUpperCase() ?? '',
  )
  const [panel, setPanel] = useState<Panel | null>(() =>
    new URL(location.href).searchParams.has('room') ? 'Join room' : null,
  )
  const [options, setOptions] = useState({ ...defaultPrivateSettings })
  const [password, setPassword] = useState('')
  const [directory, setDirectory] = useState<DirectoryView | null>()
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const pending = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      try {
        const view = await loadDirectory(controller.signal)
        if (!controller.signal.aborted) setDirectory(view)
      } catch {
        if (!controller.signal.aborted) setDirectory(null)
      }
      if (!controller.signal.aborted) timer = setTimeout(() => void refresh(), 4000)
    }
    void refresh()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [])
  useEffect(() => () => pending.current?.abort(), [])
  function openPanel(next: Panel) {
    setError('')
    setPanel(next)
  }
  function close() {
    pending.current?.abort()
    pending.current = null
    setBusy(false)
    setError('')
    setPanel(null)
  }
  async function enter(launch: Launch) {
    if (pending.current) return
    const c = new AbortController()
    pending.current = c
    setBusy(true)
    setError('')
    try {
      const entry = await prepareEntry(launch, c.signal)
      if (!c.signal.aborted) online(entry)
    } catch (e) {
      if (!c.signal.aborted)
        setError(e instanceof Error ? e.message : 'Unable to join. Please retry.')
    } finally {
      if (!c.signal.aborted) {
        pending.current = null
        setBusy(false)
      }
    }
  }
  const guest = (
    <label className="guest-field">
      Guest name
      <input
        value={nickname}
        maxLength={18}
        placeholder="Guest"
        autoComplete="off"
        onChange={(e) => settings.set({ nickname: e.target.value })}
      />
    </label>
  )
  return (
    <>
      <div className="lobby-entry mode-console">
        <ModeSelection
          directory={directory}
          account={account}
          busy={busy}
          quick={() => void enter({ kind: 'quick' })}
          preview={(mode) => void enter({ kind: 'competitive', mode })}
          ranked={ranked}
          sandbox={practice}
        />
        <section className="private-strip" aria-label="Private Rooms">
          <Icon name="lock" size={16} />
          <strong>Private Rooms</strong>
          <button aria-label="Create private room" onClick={() => openPanel('Create private room')}>
            Create
          </button>
          <button aria-label="Join room" onClick={() => openPanel('Join room')}>
            Join
          </button>
        </section>
        <form
          className="quick-entry"
          onSubmit={(e) => {
            e.preventDefault()
            void enter({ kind: 'quick' })
          }}
        >
          {guest}
          <button className="lobby-primary" disabled={busy} type="submit">
            Quick Play <span aria-hidden="true">→</span>
          </button>
        </form>
        <nav className="arena-shortcuts" aria-label="Arena lobby">
          <button onClick={() => openPanel('Public rooms')}>Public rooms</button>
          <button onClick={practice}>Play sandbox</button>
          <button onClick={() => openPanel('How to play')}>How to play</button>
        </nav>
        <nav className="player-shortcuts" aria-label="Player hub">
          {socialLinks.map(([label, icon, accessible]) => (
            <button
              key={label}
              aria-label={accessible}
              title={
                label === 'Clans' && account && !account.clans ? 'Clans · Coming Soon' : accessible
              }
              onClick={() => {
                if (label === 'Rankings') ranked('ranked-duel', 'ladder')
                else if (label === 'Collection') openPanel(label)
                else fieldSection(label)
              }}
            >
              <Icon name={icon} size={17} />
              <span>{label}</span>
            </button>
          ))}
        </nav>
        {!panel && error && <p role="alert">{error}</p>}
      </div>
      {panel && (
        <FieldDialog title={panel} close={close}>
          {panel === 'Public rooms' && (
            <>
              {directory?.rankedQueue && (
                <div className="room-row">
                  <div>
                    <strong>Ranked Duel</strong>
                    <small>Seasonal rating · Solo matchmaking</small>
                  </div>
                  <button
                    className="practice-entry"
                    onClick={() => {
                      close()
                      ranked('ranked-duel')
                    }}
                  >
                    Join Ranked Duel
                  </button>
                </div>
              )}
              {directory?.duoQueue && (
                <div className="room-row">
                  <div>
                    <strong>Duo Battle</strong>
                    <small>Ranked 2v2 · Solo or two-player party</small>
                  </div>
                  <button
                    onClick={() => {
                      close()
                      ranked('duo-battle')
                    }}
                  >
                    Find Duo Battle
                  </button>
                </div>
              )}
              {directory?.survivalQueue && (
                <div className="room-row">
                  <div>
                    <strong>Ranked Survival</strong>
                    <small>{directory.survivalPlayers} players · Solo placement ladder</small>
                  </div>
                  <button
                    onClick={() => {
                      close()
                      ranked('ranked-survival')
                    }}
                  >
                    Find Ranked Survival
                  </button>
                </div>
              )}
              {directory?.competitiveModes?.map((mode) => (
                <div className="room-row" key={mode}>
                  <div>
                    <strong>
                      {mode === 'ranked-duel' ? 'Unrated Duel' : gameModes[mode].name}
                    </strong>
                    <small>
                      {gameModes[mode].duel
                        ? (gameModes[mode].duel === 'ai'
                            ? '1 player vs AI · Unrated'
                            : '2 human players · Unrated') + ' · Best of three'
                        : (gameModes[mode].minPlayers === gameModes[mode].maxPlayers
                            ? mode === 'team-wars'
                              ? (directory.teamWarsPlayers ?? gameModes[mode].minPlayers)
                              : mode === 'ranked-survival'
                                ? directory.survivalPlayers
                                : gameModes[mode].minPlayers
                            : gameModes[mode].minPlayers + '–' + gameModes[mode].maxPlayers) +
                          ' players · ' +
                          gameModes[mode].durationSeconds! / 60 +
                          ' min' +
                          (gameModes[mode].teamSize > 1 || mode === 'ranked-survival'
                            ? ' · Unrated preview'
                            : '')}
                    </small>
                  </div>
                  <button
                    disabled={busy}
                    className="practice-entry"
                    onClick={() => void enter({ kind: 'competitive', mode })}
                  >
                    Join {mode === 'ranked-duel' ? 'Unrated Duel' : gameModes[mode].name}
                  </button>
                </div>
              ))}
              {directory?.rooms.map((room) => (
                <div key={room.id} className="room-row">
                  <div>
                    <strong>{room.name}</strong>
                    <small>
                      {room.region ?? 'Region unlisted'} · {room.humans}/{room.capacity} humans ·{' '}
                      {room.bots} AI
                    </small>
                  </div>
                  <button
                    className="practice-entry"
                    disabled={room.full || busy}
                    onClick={() => void enter({ kind: 'public', id: room.id })}
                  >
                    {room.full ? 'Full' : 'Join'}
                  </button>
                </div>
              ))}
              {!directory?.rooms.length && (
                <p>
                  {directory
                    ? 'No public arenas yet. Quick Play opens one.'
                    : directory === null
                      ? 'Room directory unavailable.'
                      : 'Checking rooms…'}
                </p>
              )}
              <button
                disabled={busy}
                className="lobby-primary"
                onClick={() => void enter({ kind: 'quick' })}
              >
                Quick Play
              </button>
            </>
          )}
          {panel === 'Create private room' && (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void enter({ kind: 'create', settings: options })
              }}
            >
              <label>
                Room name
                <input
                  required
                  maxLength={lobbyLimits.nameLength}
                  value={options.name}
                  onChange={(e) => setOptions({ ...options, name: e.target.value })}
                />
              </label>
              <label>
                Human capacity
                <input
                  type="number"
                  required
                  min={lobbyLimits.minCapacity}
                  max={lobbyLimits.maxCapacity}
                  value={options.capacity || ''}
                  onChange={(e) => setOptions({ ...options, capacity: Number(e.target.value) })}
                />
              </label>
              <label>
                AI opponents
                <input
                  type="checkbox"
                  checked={options.bots}
                  onChange={(e) => setOptions({ ...options, bots: e.target.checked })}
                />
              </label>
              <label>
                World events
                <select
                  value={options.frequency}
                  onChange={(e) =>
                    setOptions({
                      ...options,
                      frequency: e.target.value as typeof options.frequency,
                    })
                  }
                >
                  <option value="off">Off</option>
                  <option value="standard">Standard</option>
                  <option value="frequent">Frequent</option>
                </select>
              </label>
              <label>
                Password (optional)
                <input
                  type="password"
                  maxLength={lobbyLimits.passwordLength}
                  autoComplete="new-password"
                  value={options.password}
                  onChange={(e) => setOptions({ ...options, password: e.target.value })}
                />
              </label>
              <label>
                Allow my friends to join an unlocked room
                <input
                  type="checkbox"
                  checked={!!options.allowFriends}
                  onChange={(e) => setOptions({ ...options, allowFriends: e.target.checked })}
                />
              </label>
              <label>
                Allow spectators
                <input
                  type="checkbox"
                  checked={!!options.spectators}
                  onChange={(e) => setOptions({ ...options, spectators: e.target.checked })}
                />
              </label>
              <label>
                Spawn protection
                <select
                  value={options.protectionSeconds}
                  onChange={(e) =>
                    setOptions({ ...options, protectionSeconds: Number(e.target.value) })
                  }
                >
                  {[0, 3, 5, 10].map((n) => (
                    <option key={n} value={n}>
                      {n} seconds
                    </option>
                  ))}
                </select>
              </label>
              <p>Only invited guests can join. Room settings last until the arena closes.</p>
              <button className="lobby-primary" disabled={busy}>
                {busy ? 'Creating…' : 'Create arena'}
              </button>
            </form>
          )}
          {panel === 'Join room' && (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                if (!validCode(code)) setError('Enter the six-character invitation code.')
                else void enter({ kind: 'invite', code, password })
              }}
            >
              {guest}
              <label>
                Room code
                <input
                  required
                  value={code}
                  maxLength={6}
                  autoCapitalize="characters"
                  onChange={(e) => setCode(e.target.value.trim().toUpperCase())}
                />
              </label>
              <label>
                Room password
                <input
                  type="password"
                  maxLength={lobbyLimits.passwordLength}
                  autoComplete="off"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </label>
              <button className="lobby-primary" disabled={busy}>
                {busy ? 'Joining…' : 'Join arena'}
              </button>
            </form>
          )}
          {panel === 'Collection' && (
            <>
              <Collection />
              <details>
                <summary>Ability packs</summary>
                <p>Ability packs are purchased with mass and last for one life.</p>
                <div className="collection-list">
                  {speciesChoices.map((id) => {
                    const r = speciesRules[id]
                    return (
                      <div className={'collection-row ' + id} key={id}>
                        <i className="species-art" />
                        <div>
                          <strong>{r.ability.name}</strong>
                          <small>
                            {r.unlockMass} peak · {r.ability.cost} mass ·{' '}
                            {usesLabel(r.ability.charges)} · {r.ability.duration}s
                          </small>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </details>
            </>
          )}
          {panel === 'How to play' && (
            <>
              <p>
                Steer into nutrients and smaller cells to grow. Split to reach prey, then regroup to
                merge. The arena is endless. Missions are optional goals.
              </p>
              <p>
                Space splits. W ejects with mouse steering, F with WASD. Buy a pack, cycle it with E
                and activate with Q. Touch controls are available in the arena.
              </p>
              <button className="lobby-primary" onClick={tutorial}>
                Start tutorial
              </button>
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </FieldDialog>
      )}
    </>
  )
}
