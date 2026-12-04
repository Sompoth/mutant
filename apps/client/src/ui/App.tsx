import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from 'react'
import { PresentationSettings } from '../game/preferences'
import { ArenaAudio } from '../audio/arena-audio'
import { Settings } from './Settings'
import { FieldCamera, MAX_ZOOM, MIN_ZOOM } from '../input/camera'
import { useServerHealth, type ServerHealth } from '../network/useServerHealth'
import { Diagnostics } from './Diagnostics'
import { FullscreenButton } from './FullscreenButton'
import { Icon } from './Icons'
import { useObservation } from './useObservation'
import { Lobby } from './Lobby'
import type { FieldSection } from './FieldBook'
import type { LobbyAccount, QueueMode } from '@mutant-io/shared'
import type { ArenaEntry } from '../network/lobby'
import { Sandbox } from './Sandbox'
import { observePlaytest, trackPlaytest } from '../network/playtest'

import { consumeAccountLink, field } from '../network/social'
const RankedLobby = lazy(() => import('./RankedLobby'))
const FieldBook = lazy(() => import('./FieldBook'))
const OnlineArena = lazy(() => import('./OnlineArena'))
export function App() {
  const [rankedOpen, showRanked] = useState<QueueMode | null>(null)
  const [duelVisit, setDuelVisit] = useState(0)
  const [playing, setPlaying] = useState<'local' | 'tutorial' | ArenaEntry | null>(null)
  const [accountLink, setAccountLink] = useState(consumeAccountLink)
  const [networkOpen, openNetwork] = useState<FieldSection | 'Register' | null>(() =>
    accountLink
      ? 'Account'
      : new URLSearchParams(location.search).has('profile')
        ? 'Profile'
        : null,
  )
  const [account, setAccount] = useState<LobbyAccount | null>(null)
  const [rankedTab, setRankedTab] = useState<'record' | 'ladder'>('record')
  function visitField(section: FieldSection | 'Register') {
    sessionStorage.setItem('mutant-field-active', '1')
    openNetwork(section)
  }
  function visitRanked(mode: QueueMode, tab: 'record' | 'ladder' = 'record') {
    setRankedTab(tab)
    showRanked(mode)
  }
  useEffect(() => {
    if (playing || networkOpen || rankedOpen) return
    let current: AbortController | undefined
    const read = () => {
      if (document.visibilityState !== 'visible') return
      current?.abort()
      const request = new AbortController()
      current = request
      void field<LobbyAccount>('session', undefined, request.signal)
        .then((value) => {
          if (!request.signal.aborted) setAccount(value)
        })
        .catch(() => {
          if (!request.signal.aborted) setAccount(null)
        })
    }
    read()
    document.addEventListener('visibilitychange', read)
    return () => {
      current?.abort()
      document.removeEventListener('visibilitychange', read)
    }
  }, [playing, networkOpen, rankedOpen])
  useEffect(() => {
    if (playing || networkOpen || !sessionStorage.getItem('mutant-field-active')) return
    const beat = () => {
      if (document.visibilityState === 'visible') void field('heartbeat').catch(() => {})
    }
    beat()
    const timer = setInterval(beat, 25000)
    return () => clearInterval(timer)
  }, [playing, networkOpen])
  useEffect(() => {
    const receive = () => {
      const link = consumeAccountLink()
      if (link) {
        setAccountLink(link)
        openNetwork('Account')
      }
    }
    window.addEventListener('hashchange', receive)
    return () => window.removeEventListener('hashchange', receive)
  }, [])
  const [settings] = useState(() => new PresentationSettings())
  const prefs = useSyncExternalStore(settings.subscribe, settings.get)
  useEffect(() => observePlaytest(prefs.sharePlaytest), [prefs.sharePlaytest])
  const [audio] = useState(() => new ArenaAudio(settings))
  const [settingsOpen, showSettings] = useState(false)
  useEffect(() => {
    const detach = settings.subscribe(audio.apply)
    document.addEventListener('visibilitychange', audio.visibility)
    return () => {
      detach()
      document.removeEventListener('visibilitychange', audio.visibility)
      audio.dispose()
    }
  }, [settings, audio])
  const health = useServerHealth()
  const modalOpen = !!networkOpen || !!rankedOpen || settingsOpen
  return (
    <main className="field-app" data-contrast={prefs.contrast ? 'high' : 'normal'}>
      <header
        className="top-bar flex items-center justify-between"
        inert={modalOpen}
        aria-hidden={modalOpen || undefined}
      >
        <div className="brand-group flex items-center">
          <img className="brand-mark" src="/mutant-mark.svg" alt="" width="39" height="39" />
          <div className="wordmark" aria-label="MUTANT.IO">
            MUTANT<span>.IO</span>
          </div>
          <span className="brand-divider" aria-hidden="true"></span>
          <span className="lab-name">Field Laboratory</span>
        </div>
        <div className="top-actions flex items-center">
          <div className={'connection ' + health.status} role="status">
            <i className="status-dot" />
            <span>
              <span className="connection-prefix">Server </span>
              {health.status}
            </span>
          </div>
          {!playing && (
            <div className="lobby-auth">
              <button onClick={() => visitField('Account')}>
                <Icon name="person" size={16} />
                {account?.duel ? 'My account' : 'Sign in'}
              </button>
              {!account?.duel && <button onClick={() => visitField('Register')}>Register</button>}
            </div>
          )}
          <button
            className="icon-button field-network-trigger"
            aria-label="Field network"
            title="Profiles and friends"
            onClick={() => visitField('Profile')}
          >
            <Icon name="layers" size={19} />
            <span>Field network</span>
          </button>
          <FullscreenButton />
          <button
            className="icon-button settings-trigger"
            aria-label="Settings"
            title="Field settings"
            onClick={() => showSettings(true)}
          >
            <Icon name="settings" size={19} />
          </button>
        </div>
      </header>
      {playing && typeof playing === 'object' ? (
        <Suspense
          fallback={
            <p className="arena-notice" role="status">
              Opening arena…
            </p>
          }
        >
          <OnlineArena
            key={duelVisit}
            playAgain={() => {
              if ('grant' in playing) {
                setPlaying(null)
                visitRanked(playing.mode)
              } else setDuelVisit((n) => n + 1)
            }}
            nickname={prefs.nickname}
            entry={playing}
            settings={settings}
            audio={audio}
            onExit={() => {
              trackPlaytest('return_lobby')
              const url = new URL(location.href)
              url.searchParams.delete('room')
              history.replaceState(null, '', url)
              setPlaying(null)
            }}
          />
        </Suspense>
      ) : playing === 'local' || playing === 'tutorial' ? (
        <Sandbox
          tutorial={playing === 'tutorial'}
          settings={settings}
          audio={audio}
          onExit={() => setPlaying(null)}
        />
      ) : (
        <Observation
          modalOpen={modalOpen}
          health={health}
          settings={settings}
          account={account}
          fieldSection={visitField}
          ranked={visitRanked}
          onStart={(entry) => {
            audio.unlock()
            setPlaying(entry)
          }}
        />
      )}
      {rankedOpen && !networkOpen && (
        <Suspense
          fallback={
            <p role="status" className="arena-notice">
              Opening ranked lobby…
            </p>
          }
        >
          <RankedLobby
            mode={rankedOpen}
            initialTab={rankedTab}
            changeMode={showRanked}
            reduced={settings.reduced}
            close={() => showRanked(null)}
            join={(entry) => {
              showRanked(null)
              audio.unlock()
              setPlaying(entry)
            }}
            account={() => visitField('Account')}
          />
        </Suspense>
      )}
      {networkOpen && (
        <Suspense
          fallback={
            <p className="arena-notice" role="status">
              Opening field network…
            </p>
          }
        >
          <FieldBook
            key={accountLink?.token || accountLink?.kind || 'field'}
            accountLink={accountLink}
            initialSection={networkOpen}
            rankedHistory={() => {
              openNetwork(null)
              visitRanked('ranked-duel')
            }}
            inArena={!!playing}
            close={() => {
              openNetwork(null)
              setAccountLink(null)
              if (new URLSearchParams(location.search).has('profile')) {
                const url = new URL(location.href)
                url.searchParams.delete('profile')
                history.replaceState(null, '', url)
              }
            }}
            join={(entry) => {
              openNetwork(null)
              showRanked(null)
              setAccountLink(null)
              audio.unlock()
              setPlaying(entry.kind === 'invite' ? { ...entry, accountRequired: true } : entry)
            }}
          />
        </Suspense>
      )}
      {settingsOpen && (
        <Settings settings={settings} audio={audio} onClose={() => showSettings(false)} />
      )}
    </main>
  )
}

function Observation({
  modalOpen,
  health,
  settings,
  onStart,
  ranked,
  account,
  fieldSection,
}: {
  modalOpen: boolean
  health: ServerHealth
  account: LobbyAccount | null
  fieldSection: (section: FieldSection) => void
  ranked: (mode: QueueMode, tab?: 'record' | 'ladder') => void
  settings: PresentationSettings
  onStart: (entry: 'local' | 'tutorial' | ArenaEntry) => void
}) {
  const [camera] = useState(() => new FieldCamera())
  const { zoom, x, y } = useSyncExternalStore(camera.subscribe, camera.get)
  const { host, stats, failed } = useObservation(camera, settings)
  const ready = stats.width > 0
  return (
    <>
      <div
        ref={host}
        inert={modalOpen}
        className="render-surface"
        tabIndex={0}
        aria-label="Observation camera. Use arrow keys to pan, plus and minus to zoom, and Home to reset."
      />
      <section
        className="hud lobby-hud"
        aria-label="Observation field"
        inert={modalOpen}
        aria-hidden={modalOpen || undefined}
      >
        <div className="field-title">
          <div className="eyebrow">
            <span className="live-indicator" aria-hidden="true"></span>Multiplayer lobby
          </div>
          <h1>Observation Field</h1>
          <div className="sector">
            <span>Sector 01</span>
            <i aria-hidden="true">/</i>Primordial Basin
          </div>
          <Lobby
            settings={settings}
            online={onStart}
            ranked={ranked}
            account={account}
            fieldSection={fieldSection}
            practice={() => onStart('local')}
            tutorial={() => onStart('tutorial')}
          />
        </div>
        {import.meta.env.DEV && <Diagnostics stats={stats} health={health} />}
        {failed && (
          <div className="render-error" role="alert">
            The observation canvas could not start. Reload to retry.
          </div>
        )}
        <aside className="legend hud-panel" aria-label="Specimen legend">
          <div className="legend-heading">
            <Icon name="layers" size={13} />
            Field legend
          </div>
          <ul>
            <li>
              <i className="swatch proto" />
              Protoform
            </li>
            <li>
              <i className="swatch vesicle" />
              Vesicle
            </li>
            <li>
              <i className="swatch phage" />
              Phage
            </li>
          </ul>
        </aside>
        <div className="gesture-hint">
          <span>
            <Icon name="hand" size={13} />
            Drag to pan
          </span>
          <i aria-hidden="true"></i>
          <span>
            <Icon name="mouse" size={13} />
            Scroll to zoom
          </span>
        </div>
        <div className="camera-tools" role="group" aria-label="Camera controls">
          <div className="zoom-control hud-panel">
            <button
              className="icon-button"
              onClick={() => camera.zoomBy(-0.25)}
              disabled={zoom <= MIN_ZOOM}
              aria-label="Zoom out"
              title="Zoom out"
            >
              <Icon name="minus" />
            </button>
            <output aria-label="Camera zoom">
              {Math.round(zoom * 100)}
              <span>%</span>
            </output>
            <button
              className="icon-button"
              onClick={() => camera.zoomBy(0.25)}
              disabled={zoom >= MAX_ZOOM}
              aria-label="Zoom in"
              title="Zoom in"
            >
              <Icon name="plus" />
            </button>
          </div>
          <button
            className="icon-button hud-panel reset"
            onClick={() => camera.reset()}
            aria-label="Reset view"
            title="Reset view"
          >
            <Icon name="fit" size={18} />
          </button>
        </div>
        <div className="frame-marks" aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
        </div>
      </section>
      <footer className="status-bar flex items-center justify-between">
        <div className="footer-group">
          <span className={'engine-state ' + (ready ? 'ready' : '')}>
            <Icon name="terminal" size={13} />
            {failed ? 'Engine error' : ready ? 'Engine ready' : 'Initializing'}
          </span>
          <i />
          <span>Build {__BUILD_VERSION__}</span>
        </div>
        <div className="footer-group">
          <Icon name="scope" size={12} />
          <span>
            X <b>{Math.round(-x / zoom)}</b>
          </span>
          <span>
            Y <b>{Math.round(-y / zoom)}</b>
          </span>
          <i />
          <span>Sector 01</span>
        </div>
      </footer>
    </>
  )
}
