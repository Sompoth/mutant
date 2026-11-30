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
import { Sandbox } from './Sandbox'

const OnlineArena = lazy(() => import('./OnlineArena'))
export function App() {
  const [playing, setPlaying] = useState<'local' | 'online' | null>(null)
  const [nickname, setNickname] = useState('')
  const [settings] = useState(() => new PresentationSettings())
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
  return (
    <main className="field-app">
      <header className="top-bar flex items-center justify-between">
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
            <span>Server {health.status}</span>
          </div>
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
      {playing === 'online' ? (
        <Suspense
          fallback={
            <p className="arena-notice" role="status">
              Opening public arena…
            </p>
          }
        >
          <OnlineArena
            nickname={nickname}
            settings={settings}
            audio={audio}
            onExit={() => setPlaying(null)}
          />
        </Suspense>
      ) : playing === 'local' ? (
        <Sandbox settings={settings} audio={audio} onExit={() => setPlaying(null)} />
      ) : (
        <Observation
          health={health}
          settings={settings}
          nickname={nickname}
          setNickname={setNickname}
          onOnline={() => {
            audio.unlock()
            setPlaying('online')
          }}
          onPlay={() => {
            audio.unlock()
            setPlaying('local')
          }}
        />
      )}
      {settingsOpen && (
        <Settings settings={settings} audio={audio} onClose={() => showSettings(false)} />
      )}
    </main>
  )
}

function Observation({
  health,
  settings,
  onPlay,
  nickname,
  setNickname,
  onOnline,
}: {
  health: ServerHealth
  settings: PresentationSettings
  onPlay: () => void
  nickname: string
  setNickname: (value: string) => void
  onOnline: () => void
}) {
  const [camera] = useState(() => new FieldCamera())
  const { zoom, x, y } = useSyncExternalStore(camera.subscribe, camera.get)
  const { host, stats, failed } = useObservation(camera, settings)
  const ready = stats.width > 0
  return (
    <>
      <div
        ref={host}
        className="render-surface"
        tabIndex={0}
        aria-label="Observation camera. Use arrow keys to pan, plus and minus to zoom, and Home to reset."
      />
      <section className="hud" aria-label="Observation field">
        <div className="field-title">
          <div className="eyebrow">
            <span className="live-indicator" aria-hidden="true"></span>Observation mode
          </div>
          <h1>Observation Field</h1>
          <div className="sector">
            <span>Sector 01</span>
            <i aria-hidden="true">/</i>Primordial Basin
          </div>
          <form
            className="field-entry"
            onSubmit={(e) => {
              e.preventDefault()
              onOnline()
            }}
          >
            <label htmlFor="guest-name">Guest name</label>
            <input
              id="guest-name"
              value={nickname}
              maxLength={18}
              placeholder="Guest"
              autoComplete="off"
              onChange={(e) => setNickname(e.target.value)}
            />
            <div>
              <button type="submit" className="enter-sandbox">
                Play online
              </button>
              <button type="button" className="practice-entry" onClick={onPlay}>
                Play sandbox
              </button>
            </div>
          </form>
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
