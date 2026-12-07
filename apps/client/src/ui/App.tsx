import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { PresentationSettings } from '../game/preferences'
import { ArenaAudio } from '../audio/arena-audio'
import { FieldCamera, MAX_ZOOM, MIN_ZOOM } from '../input/camera'
import { cosmeticsById } from '@mutant-io/game-config'
import { useServerHealth, type ServerHealth } from '../network/useServerHealth'
import { Diagnostics } from './Diagnostics'
import { FullscreenButton } from './FullscreenButton'
import { Icon } from './Icons'
import { useObservation } from './useObservation'
import { Lobby } from './Lobby'
import type { FieldSection } from './FieldBook'
import type { LobbyOverview, QueueMode } from '@mutant-io/shared'
import type { ArenaEntry } from '../network/lobby'
import { observePlaytest, trackPlaytest } from '../network/playtest'

import { consumeAccountLink, field } from '../network/social'
const Settings = lazy(() => import('./Settings').then((m) => ({ default: m.Settings })))
const Sandbox = lazy(() => import('./Sandbox').then((m) => ({ default: m.Sandbox })))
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
  const [account, setAccount] = useState<LobbyOverview | null>()
  const [accountRevision, reviseAccount] = useState(0)
  // A lobby panel requested from outside the lobby, such as purchase history from the account page.
  const [lobbyRequest, requestLobby] = useState<{ panel: 'Purchase history'; n: number } | null>(
    null,
  )
  const [rankedTab, setRankedTab] = useState<'record' | 'ladder' | 'queue'>('record')
  // The wallet celebrates a confirmed increase. Balances come from the server, so nothing here is
  // optimistic: the animation follows the refreshed account after fulfillment or a reward claim.
  const crystals = account?.progress?.crystals
  const lastCrystals = useRef<number | undefined>(undefined)
  const [crystalGain, setCrystalGain] = useState(0)
  useEffect(() => {
    const before = lastCrystals.current
    lastCrystals.current = crystals
    if (crystals === undefined || before === undefined || crystals <= before) return
    setCrystalGain(crystals - before)
    const timer = setTimeout(() => setCrystalGain(0), 2600)
    return () => clearTimeout(timer)
  }, [crystals])
  function visitField(section: FieldSection | 'Register') {
    sessionStorage.setItem('mutant-field-active', '1')
    openNetwork(section)
  }
  function visitRanked(mode: QueueMode, tab: 'record' | 'ladder' | 'queue' = 'record') {
    setRankedTab(tab)
    showRanked(mode)
  }
  useEffect(() => {
    if (playing || networkOpen || rankedOpen) return
    let current: AbortController | undefined
    let timer: ReturnType<typeof setTimeout>
    const read = () => {
      clearTimeout(timer)
      if (document.visibilityState !== 'visible') return
      current?.abort()
      const request = new AbortController()
      current = request
      void field<LobbyOverview>('session?view=lobby', undefined, request.signal)
        .then((value) => {
          if (request.signal.aborted) return
          setAccount(value)
          const calendar = value.seasons
          const boundary = calendar
            ? Date.parse(calendar.refreshAt) - Date.parse(calendar.serverTime)
            : 300_000
          timer = setTimeout(read, Math.max(100, Math.min(300_000, boundary) + 50))
        })
        .catch(() => {
          if (!request.signal.aborted) {
            setAccount(null)
            timer = setTimeout(read, 60_000)
          }
        })
    }
    read()
    document.addEventListener('visibilitychange', read)
    return () => {
      clearTimeout(timer)
      current?.abort()
      document.removeEventListener('visibilitychange', read)
    }
  }, [playing, networkOpen, rankedOpen, accountRevision])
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
    <main
      className={playing ? 'field-app' : 'field-app observation-app'}
      data-contrast={prefs.contrast ? 'high' : 'normal'}
    >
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
            <>
              <div className="lobby-wallet" aria-label="Currency balances">
                <span
                  title="Coins"
                  aria-label={'Coins: ' + (account?.progress?.coins ?? 'unavailable')}
                >
                  <Icon name="coin" />
                  {account?.progress?.coins.toLocaleString() ?? '—'}
                </span>
                <span
                  title="Premium crystals"
                  className={crystalGain ? 'wallet-gain' : undefined}
                  aria-label={'Premium crystals: ' + (account?.progress?.crystals ?? 'unavailable')}
                >
                  <Icon name="crystal" />
                  {account?.progress?.crystals.toLocaleString() ?? '—'}
                  {crystalGain > 0 && (
                    <b className="wallet-delta" aria-hidden="true">
                      +{crystalGain.toLocaleString()}
                    </b>
                  )}
                </span>
              </div>
              <div className="lobby-auth">
                <button
                  aria-label={
                    account?.duel ? 'My account' : account === undefined ? 'Account' : 'Sign in'
                  }
                  aria-description={
                    account?.duel
                      ? [
                          account.player?.label,
                          account.progress && 'Level ' + account.progress.level,
                          account.duel.rank,
                        ]
                          .filter(Boolean)
                          .join(' · ')
                      : undefined
                  }
                  onClick={() => visitField('Account')}
                >
                  {account?.duel ? (
                    <>
                      <i
                        className={'pilot-avatar avatar-' + (account.player?.avatar ?? 'protoform')}
                        aria-hidden="true"
                      />
                      <span className="pilot-heading">
                        <strong>{account.player?.label ?? 'My account'}</strong>
                        <small>
                          {account.progress && 'Level ' + account.progress.level + ' · '}
                          {account.duel.rank}
                        </small>
                      </span>
                    </>
                  ) : (
                    <>
                      <Icon name="person" size={16} />
                      {account === undefined ? 'Account' : 'Sign in'}
                    </>
                  )}
                </button>
                {account !== undefined && !account?.duel && (
                  <button onClick={() => visitField('Register')}>Register</button>
                )}
              </div>
              <button
                className="icon-button inbox-trigger"
                aria-label="Notifications"
                title="Notifications"
                onClick={() => visitField('Inbox')}
              >
                <Icon name="bell" size={18} />
              </button>
            </>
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
            nickname={account?.duel && account.player ? account.player.label : prefs.nickname}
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
        <Suspense
          fallback={
            <p className="arena-notice" role="status">
              Opening sandbox…
            </p>
          }
        >
          <Sandbox
            tutorial={playing === 'tutorial'}
            settings={settings}
            audio={audio}
            onExit={() => setPlaying(null)}
          />
        </Suspense>
      ) : (
        <Observation
          modalOpen={modalOpen}
          refreshAccount={() => reviseAccount((v) => v + 1)}
          health={health}
          settings={settings}
          account={account}
          fieldSection={visitField}
          ranked={visitRanked}
          request={lobbyRequest}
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
            initialTab={rankedTab === 'queue' ? 'record' : rankedTab}
            autoFind={rankedTab === 'queue'}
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
            purchaseHistory={
              playing
                ? undefined
                : () => {
                    openNetwork(null)
                    setAccountLink(null)
                    requestLobby((r) => ({ panel: 'Purchase history', n: (r?.n ?? 0) + 1 }))
                  }
            }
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
        <Suspense
          fallback={
            <p className="arena-notice" role="status">
              Opening settings…
            </p>
          }
        >
          <Settings settings={settings} audio={audio} onClose={() => showSettings(false)} />
        </Suspense>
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
  refreshAccount,
  request,
}: {
  request: { panel: 'Purchase history'; n: number } | null
  modalOpen: boolean
  health: ServerHealth
  account: LobbyOverview | null | undefined
  fieldSection: (section: FieldSection) => void
  ranked: (mode: QueueMode, tab?: 'record' | 'ladder' | 'queue') => void
  settings: PresentationSettings
  onStart: (entry: 'local' | 'tutorial' | ArenaEntry) => void
  refreshAccount: () => void
}) {
  const [camera] = useState(() => new FieldCamera())
  const [overlay, setOverlay] = useState(false)
  const anchor = useRef<HTMLDivElement>(null)
  const { host, stats, failed } = useObservation(
    camera,
    settings,
    anchor,
    account?.progress?.equipped,
    modalOpen || overlay,
  )
  const zoom = useSyncExternalStore(camera.subscribe, () => camera.get().zoom)
  const skin = account?.progress?.equipped.skin
  const skinName = skin && cosmeticsById.get(skin)?.name
  return (
    <>
      <div
        ref={host}
        inert={modalOpen || overlay}
        className="render-surface"
        tabIndex={0}
        aria-label="Observation camera. Use arrow keys to pan, plus and minus to zoom, and Home to reset."
      />
      <Lobby
        settings={settings}
        online={onStart}
        ranked={ranked}
        account={account ?? null}
        showGuestName={account !== undefined && !account?.duel}
        fieldSection={fieldSection}
        modalOpen={modalOpen}
        onOverlay={setOverlay}
        refreshAccount={refreshAccount}
        request={request}
        practice={() => onStart('local')}
        tutorial={() => onStart('tutorial')}
        preview={(customize, play) => (
          <section className="specimen-preview" aria-label="Equipped organism preview">
            <div className="specimen-window" ref={anchor} aria-hidden="true">
              <i />
              <i />
            </div>
            <div className="specimen-caption">
              <span className="specimen-kicker">
                <i /> Equipped organism
              </span>
              <h2>Protoform</h2>
              <button className="skin-link" onClick={customize}>
                {skinName || 'Original membrane'} <Icon name="box" size={14} />
              </button>
              {play}
            </div>
            <div className="specimen-camera" role="group" aria-label="Camera controls">
              <button
                onClick={() => camera.zoomBy(-0.25)}
                disabled={zoom <= MIN_ZOOM}
                aria-label="Zoom out"
              >
                <Icon name="minus" size={14} />
              </button>
              <output aria-label="Camera zoom">{Math.round(zoom * 100)}%</output>
              <button
                onClick={() => camera.zoomBy(0.25)}
                disabled={zoom >= MAX_ZOOM}
                aria-label="Zoom in"
              >
                <Icon name="plus" size={14} />
              </button>
              <button onClick={() => camera.reset()} aria-label="Reset view">
                <Icon name="fit" size={15} />
              </button>
            </div>
            {failed && (
              <div role="alert" className="preview-fallback">
                Organism preview unavailable.
              </div>
            )}
          </section>
        )}
      />
      {import.meta.env.DEV && (
        <div className="lobby-dev" inert={modalOpen || overlay}>
          <Diagnostics stats={stats} health={health} />
          <span>{stats.width > 0 ? 'Engine ready' : 'Initializing'}</span>
        </div>
      )}
    </>
  )
}
