import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { RoomTools } from './RoomTools'
import { NetworkDiagnostics } from './NetworkDiagnostics'
import { signalLabels } from '@mutant-io/shared'
import { LocalSession, trainingSteps } from '../game/local-session'
import type { GameSession } from '../game/session'
import { attachArenaInput } from '../input/arena-input'
import { speciesRules } from '@mutant-io/game-config'
import { glyphFor } from '../rendering/cosmetic-marks'
import { ArenaActionButton } from './ArenaActionButton'
import { AbilityControl, EvolutionChoice } from './Evolution'
import { EventTools, EventBanner } from './WorldEvents'
import { Icon } from './Icons'
import { Joystick } from './Joystick'
import { CounterTools } from './CounterTools'
import { SandboxTools } from './SandboxTools'
import { Leaderboard, Minimap } from './Survey'
import type { PresentationSettings } from '../game/preferences'
import type { ArenaAudio } from '../audio/arena-audio'

export function Sandbox({
  onExit,
  settings,
  audio,
  supplied,
  retry,
  tutorial = false,
}: {
  onExit: () => void
  settings: PresentationSettings
  audio: ArenaAudio
  supplied?: GameSession
  retry?: (() => void) | undefined
  tutorial?: boolean
}) {
  const [session] = useState(() => supplied ?? new LocalSession(tutorial))
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot)
  const [switching, setSwitching] = useState(false)
  const prefs = useSyncExternalStore(settings.subscribe, settings.get)
  useEffect(() => {
    session.setMode(prefs.controls)
  }, [session, prefs.controls])
  const training = tutorial && session instanceof LocalSession ? session.tutorialStep : null
  const [dismissed, setDismissed] = useState(false)
  const closeShop = useCallback(() => {
    setSwitching(false)
    setDismissed(true)
  }, [])
  const shopVisible =
    (switching || (state.evolutionAvailable && !dismissed)) && (training === null || training === 4)
  const online = state.network
  const live = !online || online.state === 'live'
  const surface = useRef<HTMLDivElement>(null)
  const respawnButton = useRef<HTMLButtonElement>(null)
  const [engine, setEngine] = useState<'loading' | 'ready' | 'failed'>('loading')
  useEffect(() => {
    if (!state.alive) {
      setSwitching(false)
      setDismissed(false)
    }
    if (!state.alive && !document.activeElement?.closest('.sandbox-tools[open], dialog[open]'))
      respawnButton.current?.focus({ preventScroll: true })
  }, [state.alive])
  useEffect(() => {
    const host = surface.current
    if (!host) return
    const controller = new AbortController()
    const detach = attachArenaInput(host, session)
    const detachSound = session.onFeedback((event) => {
      if (event.owner === session.world.player.id) audio.play(event.kind)
    })
    host.focus({ preventScroll: true })
    void import('../rendering/arena-view')
      .then(async ({ mountArena }) => {
        if (controller.signal.aborted) return
        await mountArena(host, session, controller.signal, settings)
        if (!controller.signal.aborted) setEngine('ready')
      })
      .catch(() => {
        if (!controller.signal.aborted) setEngine('failed')
      })
    return () => {
      detach()
      detachSound()
      controller.abort()
    }
  }, [session, settings, audio])

  return (
    <>
      <div
        className="render-surface arena-surface"
        ref={surface}
        tabIndex={0}
        aria-label={online ? 'Online arena controls' : 'Local arena controls'}
      />
      <section
        data-motion={settings.reduced ? 'reduced' : 'full'}
        className="hud arena-hud"
        aria-label={online ? 'Online arena' : 'Local sandbox'}
      >
        <div className="field-title arena-title">
          <div className="eyebrow">
            <span className="live-indicator" />
            {online
              ? online.privateRoom
                ? 'Private arena'
                : 'Public arena'
              : tutorial
                ? 'Training basin'
                : 'Local sandbox'}
          </div>
          <h1>{state.region}</h1>
          <dl className="arena-vitals" aria-label="Player statistics">
            <div>
              <dt>Mass</dt>
              <dd>
                <output aria-label="Player mass">{state.mass}</output>
              </dd>
            </div>
            <div>
              <dt>Rank</dt>
              <dd>
                <output aria-label={online ? 'Room rank' : 'Local rank'}>
                  {state.rank ? '#' + state.rank : '—'}
                </output>
              </dd>
            </div>
            <div>
              <dt>Cells</dt>
              <dd>
                <output aria-label="Owned cells">{state.cells}</output>
              </dd>
            </div>
            <div>
              <dt>Food</dt>
              <dd>
                <output aria-label="Food eaten">{state.food}</output>
              </dd>
            </div>
          </dl>
          {online?.progress === 'unavailable' && (
            <small className="progress-note">Guest progress unavailable this life</small>
          )}
          <p className="arena-objective">
            {state.shieldSeconds > 0
              ? 'Spawn shield · ' + state.shieldSeconds + 's'
              : state.alive
                ? (state.species && state.abilityActive > 0
                    ? speciesRules[state.species].name
                    : 'Protoform') +
                  ' · ' +
                  (state.cells > 1 ? 'Divided' : 'Single cell')
                : 'Life ended'}
          </p>
          {live && state.alive && (training === null || training === 4) && (
            <button
              className="switch-ability hud-panel"
              aria-expanded={shopVisible}
              onClick={() => (shopVisible ? closeShop() : setSwitching(true))}
            >
              Ability shop
            </button>
          )}
          {training !== null && (
            <aside className="training-card hud-panel" aria-live="polite">
              <strong>
                {training < 6 ? 'Tutorial · ' + (training + 1) + '/6' : 'Tutorial complete'}
              </strong>
              <p>{trainingSteps[training]}</p>
              <button className="practice-entry" onClick={onExit}>
                {training < 6 ? 'Skip tutorial' : 'Return to lobby'}
              </button>
            </aside>
          )}
          {!tutorial && <EventBanner state={state} audio={audio} live={live} />}
          {live && state.distortion && (
            <p role="status" className="distortion-cue">
              Nearby distortion
            </p>
          )}
        </div>
        <div className="arena-sidebar">
          <div className="sandbox-menu">
            <button className="exit-field hud-panel" onClick={onExit}>
              {online ? 'Leave arena' : 'Exit sandbox'}
            </button>
            {import.meta.env.DEV && !tutorial && session instanceof LocalSession && (
              <SandboxTools session={session} />
            )}
          </div>
          {live && online && (
            <RoomTools
              network={online}
              session={session}
              muted={prefs.muteSignals}
              mute={() => settings.set({ muteSignals: !prefs.muteSignals })}
            />
          )}
          {!tutorial && <Leaderboard state={state} />}
          {import.meta.env.DEV && !tutorial && (
            <div className="collision-toggle hud-panel">
              <label>
                <input
                  type="checkbox"
                  defaultChecked={session.showCollisions}
                  onChange={(e) => {
                    session.showCollisions = e.currentTarget.checked
                  }}
                />{' '}
                Collision diagnostics
              </label>
              {state.collisionDiagnostics && (
                <>
                  {state.collisionDiagnostics.count > 1 && (
                    <button type="button" onClick={() => session.collisionContact.cursor++}>
                      Next contact
                    </button>
                  )}
                  <pre aria-label="Absorption decision">{state.collisionDiagnostics.report}</pre>
                </>
              )}
            </div>
          )}
          {import.meta.env.DEV && !tutorial && live && state.eventTools && (
            <EventTools session={session} />
          )}
          {import.meta.env.DEV && live && online?.supportsBotDiagnostics && (
            <details
              className="bot-debug hud-panel"
              onToggle={(e) => session.setBotDiagnostics?.(e.currentTarget.open)}
            >
              <summary>AI diagnostics</summary>
              <ul aria-label="Visible AI decisions">
                {online.decisions.map((row) => (
                  <li key={row.id}>
                    <span>
                      {session.nameOf(row.id)} · {row.difficulty}
                    </span>
                    <b>{row.activity}</b>
                  </li>
                ))}
              </ul>
              {!online.decisions.length && <p>No AI in view</p>}
            </details>
          )}
        </div>
        <Minimap state={state} />
        {live && online && !prefs.muteSignals && (
          <ul className="arena-signals" aria-live="polite">
            {online.signals?.map((s) => (
              <li key={s.owner}>
                <strong>{s.name}</strong> · {glyphFor(session.appearances.get(s.owner)?.emote)}{' '}
                {signalLabels[s.signal]}
              </li>
            ))}
          </ul>
        )}
        <div className="field-notification" role="status">
          {state.notice}
        </div>
        {engine !== 'ready' && (
          <div className="arena-notice" role="status">
            {engine === 'loading' ? 'Opening arena…' : 'The arena renderer could not start.'}
          </div>
        )}
        {!live && online && (
          <div className="death-panel hud-panel connection-panel" role="status">
            <h2>
              {online.state === 'lost'
                ? 'Room unavailable'
                : online.state === 'joining'
                  ? 'Joining arena'
                  : 'Connection interrupted'}
            </h2>
            <p>{online.detail}</p>
            {online.state === 'lost' && retry && (
              <button className="enter-sandbox" onClick={retry}>
                Join new arena
              </button>
            )}
            <button className="practice-entry" onClick={onExit}>
              Return to lobby
            </button>
          </div>
        )}
        {live &&
          (state.alive ? (
            <>
              <div className="steering-card hud-panel">
                <label>
                  Steering
                  <select
                    aria-label="Steering mode"
                    value={state.mode}
                    onChange={(e) => {
                      settings.set({ controls: e.target.value === 'wasd' ? 'wasd' : 'pointer' })
                      surface.current?.focus()
                    }}
                  >
                    <option value="pointer">Mouse</option>
                    <option value="wasd">WASD</option>
                  </select>
                </label>
                <p>
                  {state.mode === 'pointer'
                    ? 'Point to move. Arrow keys also steer.'
                    : 'Use W, A, S and D to move.'}
                </p>
              </div>
              <Joystick session={session} />
              {shopVisible && (
                <EvolutionChoice
                  state={state}
                  close={closeShop}
                  refill={(id) => session.buyAbility(id)}
                  choose={(id) => {
                    setSwitching(false)
                    session.evolve(id)
                    surface.current?.focus({ preventScroll: true })
                  }}
                />
              )}
              <CounterTools
                state={state}
                buy={(id) => session.buyTool(id)}
                cast={(id) => {
                  session.useTool(id)
                  surface.current?.focus({ preventScroll: true })
                }}
              />
              {state.revealed && (
                <div className="reveal-status" role="status">
                  Stealth revealed
                </div>
              )}
              <div className="arena-actions">
                {state.cells > 1 && (
                  <span className="merge-state">
                    {state.mergeSeconds
                      ? 'Merge in ' + state.mergeSeconds + 's'
                      : 'Regroup to merge'}
                  </span>
                )}
                <ArenaActionButton
                  className="game-action hud-panel"
                  aria-label="Split cell"
                  activate={() => {
                    session.action('split')
                    surface.current?.focus({ preventScroll: true })
                  }}
                >
                  <Icon name="split" size={18} />
                  <span>Split</span>
                  {state.splitCooldown > 0 ? (
                    <span className="action-timer">{state.splitCooldown.toFixed(1)}s</span>
                  ) : (
                    <kbd>Space</kbd>
                  )}
                </ArenaActionButton>
                <ArenaActionButton
                  className="game-action hud-panel"
                  aria-label="Eject mass"
                  hold={(held) => session.holdEject(held, 'pointer')}
                  activate={() => {
                    session.action('eject')
                    surface.current?.focus({ preventScroll: true })
                  }}
                >
                  <Icon name="eject" size={18} />
                  <span>Eject</span>
                  {state.ejectCooldown > 0 ? (
                    <span className="action-timer">{state.ejectCooldown.toFixed(1)}s</span>
                  ) : (
                    <kbd>{state.mode === 'wasd' ? 'F' : 'W'}</kbd>
                  )}
                </ArenaActionButton>
                {state.species && (
                  <button
                    className="game-action hud-panel cycle-pack"
                    aria-label="Cycle purchased ability"
                    onClick={() => {
                      session.cycleAbility()
                      surface.current?.focus()
                    }}
                  >
                    Cycle <kbd>E</kbd>
                  </button>
                )}
                <AbilityControl
                  state={state}
                  activate={() => {
                    session.activateAbility()
                    surface.current?.focus({ preventScroll: true })
                  }}
                />
              </div>
            </>
          ) : (
            <div className="death-panel hud-panel" role="dialog" aria-labelledby="death-title">
              <div className="eyebrow">Life summary</div>
              <h2 id="death-title">Specimen absorbed</h2>
              {online?.progress && (
                <p role="status">
                  {online.progress === 'saved'
                    ? 'Progress saved to your collection.'
                    : online.progress === 'pending'
                      ? 'Saving progress · retrying until confirmed.'
                      : online.progress === 'practice'
                        ? 'Private arena practice.'
                        : 'Progress unavailable this life.'}
                </p>
              )}
              <dl>
                <div>
                  <dt>Peak mass</dt>
                  <dd>{state.peak}</dd>
                </div>
                <div>
                  <dt>Time alive</dt>
                  <dd>{state.seconds}s</dd>
                </div>
                <div>
                  <dt>Food eaten</dt>
                  <dd>{state.food}</dd>
                </div>
                <div>
                  <dt>Cells consumed</dt>
                  <dd>
                    {online
                      ? state.consumed -
                        online.botCellsEaten +
                        ' human · ' +
                        online.botCellsEaten +
                        ' AI'
                      : state.consumed}
                  </dd>
                </div>
                <div>
                  <dt>Opponents consumed</dt>
                  <dd>{state.defeated}</dd>
                </div>
                <div>
                  <dt>Partial cell losses</dt>
                  <dd>{state.partialLosses}</dd>
                </div>
                <div>
                  <dt>Best rank</dt>
                  <dd>{state.bestRank ? '#' + state.bestRank : '—'}</dd>
                </div>
                <div>
                  <dt>Last evolution</dt>
                  <dd>{state.lastSpecies ? speciesRules[state.lastSpecies].name : 'Protoform'}</dd>
                </div>
              </dl>
              <button
                className="enter-sandbox"
                ref={respawnButton}
                onClick={() => {
                  setSwitching(false)
                  setDismissed(false)
                  session.respawn()
                  surface.current?.focus({ preventScroll: true })
                }}
              >
                Play again
              </button>
              <button className="practice-entry" onClick={onExit}>
                Return to lobby
              </button>
              {state.message.startsWith('No clear') && <p role="status">{state.message}</p>}
            </div>
          ))}
      </section>
      <footer className="status-bar arena-status flex items-center justify-between">
        <div className="footer-group">
          <span className="engine-state ready">
            <Icon name="terminal" size={13} /> {online ? 'Online arena' : 'Local arena'}
          </span>
          <i />
          {online ? (
            <span className="room-code">
              Room <output aria-label="Room ID">{online.roomId}</output>
            </span>
          ) : (
            <span>Seed {state.seed}</span>
          )}
          {online && (
            <span>
              <output aria-label="Connected players">{online.connected}</output>{' '}
              {online.connected === 1 ? 'human' : 'humans'} ·{' '}
              <output aria-label="AI opponents">{online.bots}</output> AI
            </span>
          )}
          {online ? (
            <NetworkDiagnostics connection={online} fps={state.fps} />
          ) : (
            <span className="local-ping" title="Local play runs in this browser">
              Ping N/A
            </span>
          )}
          <span className="local-fps">
            <output
              aria-label="Frame rate"
              data-frames={state.renderFrames}
              data-elapsed-ms={state.renderMs}
            >
              {state.fps || '—'}
            </output>{' '}
            FPS
          </span>
        </div>
        <div className="footer-group">
          <Icon name="scope" size={12} />
          <span>
            X <output aria-label="World X">{state.x}</output>
          </span>
          <span>
            Y <output aria-label="World Y">{state.y}</output>
          </span>
        </div>
      </footer>
    </>
  )
}
