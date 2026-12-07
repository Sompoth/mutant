import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ArenaAudio } from '../audio/arena-audio'
import type { MotionMode, PresentationSettings, Quality } from '../game/preferences'
import { counterToolIds, counterTools } from '@mutant-io/game-config'
import { Icon } from './Icons'
import { privacySignal } from '../network/playtest'
import { readAnalyticsPreference, saveAnalyticsPreference } from '../network/analytics'

export function Settings({
  settings,
  audio,
  onClose,
}: {
  settings: PresentationSettings
  audio: ArenaAudio
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const prefs = useSyncExternalStore(settings.subscribe, settings.get)
  const [analytics, setAnalytics] = useState<boolean | null>(null),
    [analyticsError, setAnalyticsError] = useState('')
  useEffect(() => {
    let live = true
    readAnalyticsPreference().then(
      (v) => live && setAnalytics(v.enabled),
      () => live && setAnalyticsError('Analytics settings are unavailable.'),
    )
    return () => {
      live = false
    }
  }, [])
  useEffect(() => {
    const el = dialog.current
    el?.showModal()
    return () => el?.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      className="settings-dialog"
      aria-labelledby="settings-title"
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === dialog.current) {
          const b = dialog.current.getBoundingClientRect()
          if (
            e.clientX < b.left ||
            e.clientX > b.right ||
            e.clientY < b.top ||
            e.clientY > b.bottom
          )
            onClose()
        }
      }}
    >
      <div className="settings-head">
        <h2 id="settings-title">Field settings</h2>
        <button className="icon-button" aria-label="Close settings" onClick={onClose} autoFocus>
          <Icon name="close" />
        </button>
      </div>
      <fieldset>
        <legend>Display</legend>
        <label>
          Graphics quality
          <select
            value={prefs.quality}
            onChange={(e) => settings.set({ quality: e.target.value as Quality })}
          >
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
            <option value="ultra">Ultra</option>
          </select>
        </label>
        <label>
          Motion
          <select
            value={prefs.motion}
            onChange={(e) => settings.set({ motion: e.target.value as MotionMode })}
          >
            <option value="system">System preference</option>
            <option value="reduced">Reduced</option>
            <option value="full">Full motion</option>
          </select>
        </label>
      </fieldset>
      <fieldset>
        <legend>Controls and accessibility</legend>
        <label>
          Preferred steering
          <select
            value={prefs.controls}
            onChange={(e) =>
              settings.set({ controls: e.target.value === 'wasd' ? 'wasd' : 'pointer' })
            }
          >
            <option value="pointer">Mouse</option>
            <option value="wasd">WASD</option>
          </select>
        </label>
        <label>
          High contrast
          <input
            type="checkbox"
            checked={prefs.contrast}
            onChange={(e) => settings.set({ contrast: e.target.checked })}
          />
        </label>
        <label>
          Mute quick messages
          <input
            type="checkbox"
            checked={prefs.muteSignals}
            onChange={(e) => settings.set({ muteSignals: e.target.checked })}
          />
        </label>
      </fieldset>
      <details className="tool-reference">
        <summary>Counter-tool controls</summary>
        {counterToolIds.map((id) => (
          <p key={id}>
            <strong>
              {counterTools[id].key} · {counterTools[id].name}
            </strong>{' '}
            {counterTools[id].description}
          </p>
        ))}
      </details>
      <fieldset>
        <legend>Privacy</legend>
        <label>
          Share anonymous playtest activity
          <input
            type="checkbox"
            checked={prefs.sharePlaytest && !privacySignal()}
            disabled={privacySignal()}
            onChange={(e) => settings.set({ sharePlaytest: e.target.checked })}
          />
        </label>
        <label>
          Product analytics for this account
          <input
            type="checkbox"
            checked={!!analytics && !privacySignal()}
            disabled={analytics === null || privacySignal()}
            onChange={(e) => {
              const next = e.target.checked
              setAnalytics(next)
              setAnalyticsError('')
              saveAnalyticsPreference(next).then(
                (v) => setAnalytics(v.enabled),
                () => {
                  setAnalytics(!next)
                  setAnalyticsError('Analytics settings are unavailable.')
                },
              )
            }}
          />
        </label>
        {privacySignal() && <p>Your browser privacy signal is active.</p>}
        {analyticsError && <p role="alert">{analyticsError}</p>}
        <p>
          Turning analytics off deletes the events already recorded for this account.{' '}
          <a href="/privacy.html" target="_blank" rel="noopener">
            Privacy policy
          </a>
        </p>
      </fieldset>
      <fieldset>
        <legend>Sound</legend>
        {(['music', 'effects'] as const).map((key) => (
          <label key={key} className="volume-control">
            <span>{key === 'music' ? 'Ambient music' : 'Sound effects'}</span>
            <input
              type="range"
              min="0"
              max="100"
              value={prefs[key]}
              onChange={(e) => {
                audio.unlock()
                settings.set({ [key]: Number(e.target.value) })
                if (key === 'effects') audio.play('feed')
              }}
            />
            <output aria-hidden="true">{prefs[key]}%</output>
          </label>
        ))}
      </fieldset>
    </dialog>
  )
}
