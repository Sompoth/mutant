import { useEffect, useRef } from 'react'
import { arenaConfig, simulationConfig, worldEventRules } from '@mutant-io/game-config'
import { eventRegion, type EventControl, type WorldEventState } from '@mutant-io/simulation'
import type { ArenaAudio } from '../audio/arena-audio'
import type { GameSession } from '../game/session'

type View = ReturnType<GameSession['getSnapshot']>
const phaseLabel = {
  scheduled: 'Scheduled',
  announced: 'Incoming',
  active: 'Active',
  ending: 'Ending',
  completed: 'Complete',
  cooldown: 'Cooldown',
} as const
export function EventBanner({
  state,
  audio,
  live,
}: {
  state: View
  audio: ArenaAudio
  live: boolean
}) {
  const event = state.worldEvent
  const { id, kind, phase } = event
  const played = useRef('')
  useEffect(() => {
    const key = id + '-' + phase
    if (!kind) {
      played.current = ''
      return
    }
    if (!live || played.current === key || (phase !== 'announced' && phase !== 'active')) return
    played.current = key
    audio.play(phase === 'announced' ? `${kind}-warning` : kind)
  }, [audio, id, kind, phase, live])
  if (!live || !kind || phase === 'scheduled' || phase === 'cooldown') return null
  const finished = phase === 'completed'
  const when = finished && event.cancelled ? 'Cancelled' : phaseLabel[phase]
  let description =
    kind === 'golden-rain'
      ? 'Collect gold for ' + worldEventRules['golden-rain'].foodMultiplier + '× food mass.'
      : 'Move out of the inner ring to avoid mass loss.'
  if (finished) {
    const stats = state.participation
    description = 'No recorded interaction'
    if (stats)
      description =
        kind === 'golden-rain'
          ? `${stats.goldCollected} collected · +${stats.massGained} mass`
          : `${(stats.exposureTicks / simulationConfig.ticksPerSecond).toFixed(1)}s exposed · ${stats.massDrained.toFixed(1)} mass lost`
  }
  return (
    <aside className={'event-banner ' + kind} aria-label="World event">
      <div>
        <i aria-hidden="true">{kind === 'golden-rain' ? '✧' : '◎'}</i>
        <strong>{worldEventRules[kind].name}</strong>
        <span role="status" aria-label={worldEventRules[kind].name + ' ' + when}>
          {when}
        </span>
        {!finished && (
          <time aria-label={phase === 'announced' ? 'Time until event' : 'Event time remaining'}>
            {state.eventSeconds}s
          </time>
        )}
      </div>
      <p>{description}</p>
    </aside>
  )
}
export function EventMapRegion({ event }: { event: WorldEventState }) {
  const area = eventRegion(event)
  if (!area) return null
  const scale = 100 / arenaConfig.size,
    gold = area.kind === 'golden-rain',
    ink = gold ? '#ffd376' : '#e5a6ff'
  return (
    <g
      aria-label={worldEventRules[area.kind].name + ' region'}
      transform={`translate(${area.center.x * scale} ${area.center.y * scale})`}
    >
      <title>{worldEventRules[area.kind].name}</title>
      <circle
        r={area.radius * scale}
        stroke={ink}
        strokeWidth="1.1"
        strokeDasharray={event.phase === 'announced' ? '2 1' : undefined}
        fill={ink}
        fillOpacity=".18"
      />
      {gold ? (
        <path d="m0 -1.8 1.2 1.8 -1.2 1.8 -1.2 -1.8z" fill={ink} />
      ) : (
        <circle
          r={worldEventRules['black-hole'].coreRadius * scale}
          stroke={ink}
          strokeWidth=".6"
          fill="#251531"
        />
      )}
    </g>
  )
}
export function EventTools({ session }: { session: GameSession }) {
  const state = session.getSnapshot()
  const operate = (action: EventControl) => session.eventControl(action)
  const running = !!eventRegion(state.worldEvent)
  return (
    <details className="event-tools hud-panel">
      <summary>Event tools</summary>
      <div>
        <button
          disabled={running || state.worldEvent.phase === 'completed'}
          onClick={() => operate('golden-rain')}
        >
          Trigger Golden Rain
        </button>
        <button
          disabled={running || state.worldEvent.phase === 'completed'}
          onClick={() => operate('black-hole')}
        >
          Trigger Black Hole
        </button>
        <button disabled={!running} onClick={() => operate('cancel')}>
          Cancel event
        </button>
        <button onClick={() => operate('inspect')}>Inspect event</button>
        {state.message.startsWith('Event ') && <p role="status">{state.message}</p>}
      </div>
    </details>
  )
}
