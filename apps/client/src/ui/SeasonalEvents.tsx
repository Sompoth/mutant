import { useCallback, useEffect, useRef, useState } from 'react'
import { cosmeticsById, gameModes, worldEventRules, type GameMode } from '@mutant-io/game-config'
import type { SeasonalEventBoard, SeasonalEventSummary, SeasonalEventView } from '@mutant-io/shared'
import { claimSeasonalEventReward, readSeasonalEvents } from '../network/account'
import { CosmeticPreview } from './CosmeticPreview'
import './seasonal-events.css'

const utc = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  }) + ' UTC'

/** Time until `target`, advanced from the server time with the browser's monotonic clock. */
function Countdown({ serverTime, target }: { serverTime: string; target: string }) {
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    const started = performance.now()
    setElapsed(0)
    const timer = setInterval(() => setElapsed(performance.now() - started), 30_000)
    return () => clearInterval(timer)
  }, [serverTime])
  const minutes = Math.max(
    0,
    Math.ceil((Date.parse(target) - Date.parse(serverTime) - elapsed) / 60_000),
  )
  const d = Math.floor(minutes / 1440),
    h = Math.floor((minutes % 1440) / 60)
  return (
    <time dateTime={target} title={utc(target)}>
      {d ? d + 'd ' + h + 'h' : h ? h + 'h ' + (minutes % 60) + 'm' : minutes + 'm'}
    </time>
  )
}

/** Original procedural artwork for each theme. Decorative only. */
export function EventArt({ theme }: { theme: SeasonalEventSummary['theme'] }) {
  const dots = Array.from({ length: 9 }, (_, i) => i)
  return (
    <svg className={'event-art art-' + theme} viewBox="0 0 160 90" aria-hidden="true">
      {theme === 'harvest' &&
        dots.map((i) => (
          <path
            key={i}
            d={`M${14 + i * 16} ${18 + ((i * 37) % 50)} l5 7 -5 7 -5 -7z`}
            fill="#ffd166"
            opacity={0.5 + (i % 3) * 0.2}
          />
        ))}
      {theme === 'invasion' && (
        <>
          <circle cx="80" cy="46" r="24" fill="#ff7a5c33" stroke="#ff8a66" strokeWidth="2" />
          {dots.map((i) => (
            <path
              key={i}
              d={`M80 46 L${80 + Math.cos(i * 0.7) * 40} ${46 + Math.sin(i * 0.7) * 34}`}
              stroke="#ff9b7a"
              strokeWidth="1.5"
              opacity="0.7"
            />
          ))}
          <circle cx="80" cy="46" r="9" fill="#ffb199" />
        </>
      )}
      {theme === 'void' && (
        <>
          {[34, 26, 18, 10].map((r, i) => (
            <circle
              key={r}
              cx="80"
              cy="45"
              r={r}
              fill="none"
              stroke="#b18cff"
              strokeWidth="1.5"
              opacity={0.3 + i * 0.18}
            />
          ))}
          <circle cx="80" cy="45" r="5" fill="#120a24" stroke="#d3b8ff" />
          {dots.slice(0, 5).map((i) => (
            <circle key={i} cx={52 + i * 14} cy={22 + ((i * 29) % 46)} r="2" fill="#e0d2ff" />
          ))}
        </>
      )}
      {theme === 'championship' && (
        <>
          <path
            d="M80 70 C58 62 48 44 52 22 M80 70 C102 62 112 44 108 22"
            fill="none"
            stroke="#f4e08a"
            strokeWidth="2.5"
          />
          {dots.slice(0, 6).map((i) => (
            <g key={i}>
              <ellipse
                cx={54 + i * 1.5}
                cy={28 + i * 7}
                rx="6"
                ry="3"
                fill="#f4e08a"
                opacity=".75"
              />
              <ellipse
                cx={106 - i * 1.5}
                cy={28 + i * 7}
                rx="6"
                ry="3"
                fill="#f4e08a"
                opacity=".75"
              />
            </g>
          ))}
          <path d="M72 30 l8 -12 8 12 -8 6z" fill="#fff3b8" />
        </>
      )}
    </svg>
  )
}

function modeName(mode: GameMode) {
  return gameModes[mode]?.name ?? mode
}

function EventCard({
  event,
  serverTime,
  detail,
  busy,
  claim,
  play,
}: {
  event: SeasonalEventSummary | SeasonalEventView
  serverTime: string
  detail: SeasonalEventView | null
  busy: boolean
  claim: (event: string, reward: string | null) => void
  play: (mode: GameMode) => void
}) {
  const active = event.status === 'active'
  const ready = detail
    ? detail.objectives.filter((o) => o.state === 'complete').length +
      (detail.completion.state === 'complete' ? 1 : 0)
    : 0
  return (
    <li className={'season-event theme-' + event.theme + ' status-' + event.status}>
      <article aria-labelledby={'event-' + event.id}>
        <EventArt theme={event.theme} />
        <div className="season-event-head">
          <span className="season-event-status">
            {event.status === 'active' ? (
              <>
                Live · <Countdown serverTime={serverTime} target={event.endsAt} /> remaining
              </>
            ) : event.status === 'upcoming' ? (
              <>
                Starts in <Countdown serverTime={serverTime} target={event.startsAt} />
              </>
            ) : (
              <>
                Ended · claim within <Countdown serverTime={serverTime} target={event.claimUntil} />
              </>
            )}
          </span>
          <h3 id={'event-' + event.id}>{event.name}</h3>
          <p>{event.description}</p>
          <small>
            {utc(event.startsAt)} – {utc(event.endsAt)}
          </small>
        </div>
        {event.featured.length > 0 && (
          <p className="season-event-featured">
            Featured: {event.featured.map((k) => worldEventRules[k].name).join(', ')}
          </p>
        )}
        <div className="season-event-modes">
          {event.modes.map(({ mode, playable }) => {
            const reason = !playable
              ? modeName(mode) + ' is not available right now.'
              : !active
                ? event.status === 'upcoming'
                  ? 'Opens when the event starts.'
                  : 'The event has ended.'
                : detail?.ineligible
            return (
              <span key={mode}>
                <button
                  className="lobby-primary"
                  disabled={!!reason}
                  aria-describedby={reason ? 'event-mode-' + event.id + '-' + mode : undefined}
                  onClick={() => play(mode)}
                >
                  Play {modeName(mode)}
                </button>
                {reason && (
                  <small id={'event-mode-' + event.id + '-' + mode} className="season-event-note">
                    {reason}
                  </small>
                )}
              </span>
            )
          })}
        </div>
        {detail ? (
          <>
            {detail.ineligible && <p className="season-event-note">{detail.ineligible}</p>}
            <ul className="season-objectives" aria-label={event.name + ' objectives'}>
              {detail.objectives.map((o) => (
                <li key={o.id} className={'objective-' + o.state}>
                  <div>
                    <strong>{o.name}</strong>
                    <span>
                      {o.progress} / {o.target} · {o.coins} coins · {o.xp} XP
                    </span>
                  </div>
                  <progress aria-label={o.name} value={o.progress} max={o.target} />
                  {o.state === 'complete' ? (
                    <button
                      className="shop-action"
                      disabled={busy}
                      onClick={() => claim(event.id, o.id)}
                    >
                      Claim {o.name}
                    </button>
                  ) : o.state === 'claimed' ? (
                    <span className="season-claimed">Claimed</span>
                  ) : null}
                </li>
              ))}
            </ul>
            <div className="season-completion">
              <div>
                <strong>
                  Completion reward · {detail.completion.done} of {detail.completion.required}{' '}
                  objectives
                </strong>
                <span>
                  {detail.completion.coins} coins · {detail.completion.xp} XP
                </span>
              </div>
              <div className="season-reward-items">
                {detail.completion.items.map((id) => {
                  const design = cosmeticsById.get(id)
                  return design ? (
                    <span key={id} title={design.description}>
                      <CosmeticPreview item={design} />
                      {design.name}
                    </span>
                  ) : null
                })}
              </div>
              {detail.completion.state === 'complete' ? (
                <button
                  className="shop-action"
                  disabled={busy}
                  onClick={() => claim(event.id, 'completion')}
                >
                  Claim completion reward
                </button>
              ) : (
                detail.completion.state === 'claimed' && (
                  <span className="season-claimed">Claimed</span>
                )
              )}
              {ready > 1 && (
                <button
                  className="shop-action"
                  disabled={busy}
                  onClick={() => claim(event.id, null)}
                >
                  Claim all ({ready})
                </button>
              )}
            </div>
            <details>
              <summary>Rules and eligibility</summary>
              <ul>
                {detail.rules.map((r) => (
                  <li key={r}>{r}</li>
                ))}
                <li>
                  Eligibility: account level {detail.eligibility.minimumLevel}
                  {detail.eligibility.verifiedAccount ? ' and a verified account' : ''}.
                </li>
                <li>
                  Rewards can be claimed until {utc(detail.claimUntil)}. Nothing in this event can
                  be bought.
                </li>
              </ul>
            </details>
          </>
        ) : (
          <p className="season-event-note">Sign in or play as a guest to track progress.</p>
        )}
      </article>
    </li>
  )
}

export function SeasonalEvents({
  summaries,
  serverTime,
  play,
  refresh,
}: {
  summaries: SeasonalEventSummary[]
  serverTime: string | null
  play: (mode: GameMode) => void
  refresh?: () => void
}) {
  const [board, setBoard] = useState<SeasonalEventBoard | null>(null)
  const [busy, setBusy] = useState(false),
    [status, setStatus] = useState(''),
    [error, setError] = useState('')
  const alive = useRef(true),
    changed = useRef(refresh)
  changed.current = refresh
  const load = useCallback(async () => {
    try {
      const next = await readSeasonalEvents()
      if (alive.current) setBoard(next)
    } catch {
      // Guests without a profile still see the public schedule.
    }
  }, [])
  useEffect(() => {
    alive.current = true
    void load()
    return () => {
      alive.current = false
    }
  }, [load])
  async function claim(event: string, reward: string | null) {
    setBusy(true)
    setError('')
    try {
      const result = await claimSeasonalEventReward(event, reward)
      if (!alive.current) return
      setBoard(result.board)
      setStatus(
        result.claimed
          ? 'Claimed ' + result.claimed + ' event reward' + (result.claimed === 1 ? '.' : 's.')
          : 'Already claimed.',
      )
      changed.current?.()
    } catch (e) {
      if (alive.current) setError(e instanceof Error ? e.message : 'Claim failed. Retry.')
    } finally {
      if (alive.current) setBusy(false)
    }
  }
  const events = board?.events ?? summaries
  const now = board?.serverTime ?? serverTime ?? new Date().toISOString()
  const shown = (status: SeasonalEventSummary['status']) =>
    events.filter((e) => e.status === status)
  const section = (title: string, list: (SeasonalEventSummary | SeasonalEventView)[]) =>
    list.length > 0 && (
      <section className="season-event-group" aria-label={title}>
        <h3>{title}</h3>
        <ul>
          {list.map((e) => (
            <EventCard
              key={e.id}
              event={e}
              serverTime={now}
              detail={'objectives' in e ? e : null}
              busy={busy}
              claim={(id, r) => void claim(id, r)}
              play={play}
            />
          ))}
        </ul>
      </section>
    )
  return (
    <div className="seasonal-events">
      {status && (
        <p role="status" className="shop-status">
          {status}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {events.length === 0 && <p>No seasonal event is scheduled in the next two weeks.</p>}
      {section('Active events', shown('active'))}
      {section('Upcoming events', shown('upcoming'))}
      {section('Recently ended', shown('ended'))}
    </div>
  )
}
