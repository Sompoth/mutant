import {
  lazy,
  Suspense,
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import {
  defaultPrivateSettings,
  lobbyLimits,
  validCode,
  type DirectoryView,
  type Launch,
  type LobbyOverview,
  type QueueMode,
} from '@mutant-io/shared'
import { gameModes, packCrystalPrices, speciesChoices, speciesRules } from '@mutant-io/game-config'
import { usesLabel } from '../game/arena-hud'
import type { PresentationSettings } from '../game/preferences'
import { loadDirectory, prepareEntry, type ArenaEntry } from '../network/lobby'
import { FieldDialog } from './FieldDialog'
import {
  clearMembershipReturn,
  clearPurchaseReturn,
  membershipReturn,
  purchaseReturn,
} from '../network/payments'
import type { FieldSection } from './FieldBook'
import { ModeSelection } from './ModeSelection'
import { modeChoice, type LobbyMode } from '../game/lobby-modes'
import { Icon } from './Icons'
import { LobbyNavigation } from './LobbyNavigation'
import { LobbyRail, ProgressDetails, type ProgressPanel } from './LobbyRail'
import { StandingsCard, StandingsPanel } from './Standings'
import { Roadmap } from './Roadmap'
import { PolicyLinks } from './PolicyLinks'

const SeasonDetails = lazy(() =>
  import('./SeasonDetails').then((m) => ({ default: m.SeasonDetails })),
)
const Collection = lazy(() => import('./Collection').then((m) => ({ default: m.Collection })))
const BattlePass = lazy(() => import('./BattlePass').then((m) => ({ default: m.BattlePass })))
const Missions = lazy(() => import('./Missions').then((m) => ({ default: m.Missions })))
const Shop = lazy(() => import('./Shop').then((m) => ({ default: m.Shop })))
const PurchaseStatus = lazy(() =>
  import('./PurchaseStatus').then((m) => ({ default: m.PurchaseStatus })),
)
const PurchaseHistory = lazy(() =>
  import('./PurchaseHistory').then((m) => ({ default: m.PurchaseHistory })),
)
const Membership = lazy(() => import('./Membership').then((m) => ({ default: m.Membership })))
const SeasonalEvents = lazy(() =>
  import('./SeasonalEvents').then((m) => ({ default: m.SeasonalEvents })),
)
type Panel =
  | 'Private Rooms'
  | 'Public rooms'
  | 'Create private room'
  | 'Join room'
  | 'How to play'
  | 'Purchase status'
  | 'Purchase history'
  | 'VIP membership'
  | 'Leaderboard'
  | 'Roadmap'
  | ProgressPanel
export function Lobby({
  settings,
  online,
  practice,
  tutorial,
  ranked,
  account,
  showGuestName,
  fieldSection,
  preview,
  modalOpen,
  onOverlay,
  refreshAccount,
  request,
}: {
  /** A panel another part of the app asks the lobby to open. `n` changes with each request. */
  request?: { panel: 'Purchase history'; n: number } | null
  account: LobbyOverview | null
  showGuestName: boolean
  fieldSection: (section: FieldSection) => void
  settings: PresentationSettings
  online: (entry: ArenaEntry) => void
  practice: () => void
  tutorial: () => void
  ranked: (mode: QueueMode, tab?: 'record' | 'ladder' | 'queue') => void
  preview: (customize: () => void, play: ReactNode) => ReactNode
  modalOpen: boolean
  onOverlay: (open: boolean) => void
  refreshAccount: () => void
}) {
  const [selected, select] = useState<LobbyMode>('endless')
  const { nickname } = useSyncExternalStore(settings.subscribe, settings.get)
  const [code, setCode] = useState(
    () => new URL(location.href).searchParams.get('room')?.trim().toUpperCase() ?? '',
  )
  // Stripe returns the player here with the order in the address. The server decides its status.
  const [purchase] = useState(purchaseReturn)
  const [panel, setPanel] = useState<Panel | null>(() =>
    purchase
      ? 'Purchase status'
      : membershipReturn()
        ? 'VIP membership'
        : new URL(location.href).searchParams.has('room')
          ? 'Join room'
          : null,
  )
  const [options, setOptions] = useState({ ...defaultPrivateSettings })
  const [password, setPassword] = useState('')
  const [directory, setDirectory] = useState<DirectoryView | null>()
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const pending = useRef<AbortController | null>(null)
  useEffect(() => {
    let request: AbortController | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    async function refresh() {
      clearTimeout(timer)
      request?.abort()
      if (document.hidden) return
      const controller = new AbortController()
      request = controller
      try {
        const view = await loadDirectory(controller.signal)
        if (!controller.signal.aborted) setDirectory(view)
      } catch {
        if (!controller.signal.aborted) setDirectory(null)
      }
      if (!controller.signal.aborted) timer = setTimeout(() => void refresh(), 4000)
    }
    void refresh()
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearTimeout(timer)
      request?.abort()
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])
  useEffect(() => () => pending.current?.abort(), [])
  useEffect(() => {
    if (request) setPanel(request.panel)
  }, [request])
  useEffect(() => {
    onOverlay(!!panel)
  }, [panel, onOverlay])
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
    if (panel === 'Purchase status') clearPurchaseReturn()
    if (panel === 'VIP membership') clearMembershipReturn()
    if (
      panel &&
      [
        'Collection',
        'Shop',
        'Missions',
        'Achievements',
        'Login rewards',
        'Purchase status',
        'Purchase history',
        'VIP membership',
      ].includes(panel)
    )
      refreshAccount()
  }
  /** Purchases need a verified account: leave the shop for the account page. */
  function signIn() {
    close()
    fieldSection('Account')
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
  const guest = showGuestName && (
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
  const choice = modeChoice(selected, directory, account)
  function launchSelected() {
    const intent = choice.intent
    if (!intent || busy) return
    setError('')
    if (intent.kind === 'ranked') ranked(intent.mode, 'queue')
    else if (intent.kind === 'competitive') void enter(intent)
    else if (intent.kind === 'private') openPanel('Private Rooms')
    else if (intent.kind === 'quick') void enter(intent)
  }
  // The fastest way in: Endless Arena, whatever mode card is selected.
  const playNow = (
    <button
      className="play-now"
      disabled={busy}
      onClick={() => {
        setError('')
        void enter({ kind: 'quick' })
      }}
    >
      <span>{busy ? 'Joining…' : 'Play now'}</span>
      <small>Endless Arena</small>
      <Icon name="arrow" size={20} />
    </button>
  )
  return (
    <>
      <div className="lobby-deck" inert={modalOpen} aria-hidden={modalOpen || undefined}>
        <div className="lobby-scroll">
          <div className="lobby-columns">
            <header className="observation-heading">
              <span className="habitat">
                <i /> Primordial Basin
              </span>
              <h1>Observation Field</h1>
            </header>
            <section className="launch-column" aria-label="Game launch">
              <ModeSelection
                openPrivate={(create) => {
                  select('private')
                  openPanel(create ? 'Create private room' : 'Join room')
                }}
                selected={selected}
                select={(id) => {
                  select(id)
                  setError('')
                }}
                busy={busy}
                account={account}
                directory={directory}
              />
              <form
                className="mode-launch"
                onSubmit={(ev) => {
                  ev.preventDefault()
                  launchSelected()
                }}
              >
                {selected === 'endless' && guest}
                <button className="lobby-primary" type="submit" disabled={busy || !choice.intent}>
                  {busy ? 'Joining…' : choice.cta}
                  <Icon name="arrow" size={18} />
                </button>
              </form>
              {!panel && error && <p role="alert">{error}</p>}
              <nav className="utility-links" aria-label="Arena lobby">
                <button onClick={() => openPanel('Public rooms')}>Public rooms</button>
                <button onClick={practice}>Play sandbox</button>
                <button onClick={() => openPanel('How to play')}>How to play</button>
                <button onClick={() => openPanel('Roadmap')}>Roadmap</button>
              </nav>
              <PolicyLinks className="lobby-policies" label="Terms and policies" />
            </section>
            {preview(() => openPanel('Collection'), playNow)}
            <LobbyRail
              account={account}
              directory={directory}
              open={openPanel}
              leaderboard={
                <StandingsCard version={account} open={() => openPanel('Leaderboard')} />
              }
            />
          </div>
        </div>
        <LobbyNavigation
          open={openPanel}
          field={fieldSection}
          rankings={() => openPanel('Leaderboard')}
        />
      </div>
      {panel && (
        <FieldDialog title={panel} close={close}>
          {panel === 'Private Rooms' && (
            <section aria-label="Private Rooms">
              <p>Host a private arena or enter a six-character invitation code.</p>
              <div className="private-actions">
                <button className="lobby-primary" onClick={() => openPanel('Create private room')}>
                  Create private room
                </button>
                <button className="practice-entry" onClick={() => openPanel('Join room')}>
                  Join room
                </button>
              </div>
            </section>
          )}
          {panel === 'Leaderboard' && (
            <StandingsPanel
              ranked={() => {
                close()
                ranked('ranked-duel', 'ladder')
              }}
            />
          )}
          {panel === 'Roadmap' && <Roadmap directory={directory} account={account} />}
          {panel === 'Seasons' && (
            <Suspense fallback={<p>Loading season…</p>}>
              <SeasonDetails
                account={account}
                refresh={refreshAccount}
                openRanked={() => {
                  close()
                  ranked('ranked-duel', 'ladder')
                }}
              />
            </Suspense>
          )}
          {panel === 'Battle Pass' && (
            <Suspense fallback={<p role="status">Loading Battle Pass…</p>}>
              <BattlePass refresh={refreshAccount} signIn={signIn} />
            </Suspense>
          )}
          {(panel === 'Missions' || panel === 'Achievements' || panel === 'Login rewards') && (
            <Suspense fallback={<p role="status">Loading missions…</p>}>
              <Missions
                initialTab={panel === 'Missions' ? 'Daily' : panel}
                refresh={refreshAccount}
              />
            </Suspense>
          )}
          {panel === 'Featured events' && (
            <>
              <Suspense fallback={<p role="status">Loading events…</p>}>
                <SeasonalEvents
                  summaries={account?.seasonalEvents ?? []}
                  serverTime={account?.serverTime ?? null}
                  refresh={refreshAccount}
                  play={(mode) => {
                    // Event cards only enable modes the server reports as playable.
                    select(mode === 'practice-duel' ? 'practice' : mode)
                    close()
                  }}
                />
              </Suspense>
              <ProgressDetails panel={panel} directory={directory} />
            </>
          )}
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
          {panel === 'Purchase status' && purchase && (
            <Suspense fallback={<p role="status">Checking your purchase…</p>}>
              <PurchaseStatus
                order={purchase.order}
                result={purchase.result}
                close={close}
                onFulfilled={refreshAccount}
                history={() => {
                  clearPurchaseReturn()
                  openPanel('Purchase history')
                }}
                shop={() => {
                  clearPurchaseReturn()
                  refreshAccount()
                  openPanel('Shop')
                }}
              />
            </Suspense>
          )}
          {panel === 'Shop' && (
            <Suspense fallback={<p role="status">Loading shop…</p>}>
              <Shop
                refresh={refreshAccount}
                signIn={signIn}
                openHistory={() => openPanel('Purchase history')}
                openMembership={() => openPanel('VIP membership')}
              />
            </Suspense>
          )}
          {panel === 'Purchase history' && (
            <Suspense fallback={<p role="status">Loading purchases…</p>}>
              <PurchaseHistory signIn={signIn} shop={() => openPanel('Shop')} />
            </Suspense>
          )}
          {panel === 'VIP membership' && (
            <Suspense fallback={<p role="status">Loading membership…</p>}>
              <Membership signIn={signIn} />
            </Suspense>
          )}
          {panel === 'Collection' && (
            <>
              <Suspense fallback={<p role="status">Loading player collection…</p>}>
                <Collection registered={!!account?.duel} initialTab="Inventory" />
              </Suspense>
              {
                <details>
                  <summary>Ability packs</summary>
                  <p>
                    Ability packs last for one life. In Endless they cost crystals, and a free
                    credit from the daily wheel is spent first; in competitive modes they cost mass.
                  </p>
                  <div className="collection-list">
                    {speciesChoices.map((id) => {
                      const r = speciesRules[id]
                      return (
                        <div className={'collection-row ' + id} key={id}>
                          <i className="species-art" />
                          <div>
                            <strong>{r.ability.name}</strong>
                            <small>
                              {r.unlockMass} peak · {packCrystalPrices[id]} crystals ·{' '}
                              {usesLabel(r.ability.charges)} · {r.ability.duration}s
                            </small>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </details>
              }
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
