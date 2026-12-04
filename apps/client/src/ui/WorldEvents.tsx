import { useEffect, useRef } from 'react'
import {
  arenaConfig,
  simulationConfig,
  objectiveColors,
  objectiveHints,
  worldEventKinds,
  worldEventRules,
} from '@mutant-io/game-config'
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
    const cue = kind === 'world-boss' || kind === 'black-hole' ? 'black-hole' : 'golden-rain'
    audio.play(
      phase === 'announced'
        ? cue === 'black-hole'
          ? 'black-hole-warning'
          : 'golden-rain-warning'
        : cue,
    )
  }, [audio, id, kind, phase, live])
  if (!live || !kind || phase === 'scheduled' || phase === 'cooldown') return null
  const finished = phase === 'completed'
  const when = finished && event.cancelled ? 'Cancelled' : phaseLabel[phase]
  let description = objectiveHints[kind]
  if (event.phase !== 'announced' && kind === 'world-boss')
    description +=
      ' ' +
      event.progress +
      '/' +
      worldEventRules[kind].health +
      ' HP · pulse in ' +
      state.pulseSeconds +
      's'
  if (event.phase !== 'announced' && kind === 'king-arena')
    description += event.contested
      ? ' Contested.'
      : ' ' + event.progress + '/' + worldEventRules[kind].captureSeconds + 's'
  const stats = state.participation
  if (!finished && kind === 'treasure-zone')
    description += ' ' + (stats?.points ?? 0) + '/' + worldEventRules[kind].quota
  if (finished) {
    description = 'No recorded interaction'
    if (stats)
      description =
        kind === 'golden-rain'
          ? stats.goldCollected + ' collected · +' + stats.massGained + ' mass'
          : kind === 'black-hole'
            ? (stats.exposureTicks / simulationConfig.ticksPerSecond).toFixed(1) +
              's exposed · ' +
              stats.massDrained.toFixed(1) +
              ' mass lost'
            : (stats.qualified ? 'Objective secured' : 'Participation') +
              ' · ' +
              (stats.points ?? 0) +
              ' points'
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
export function EventMapRegion({
  event,
  size = arenaConfig.size,
}: {
  event: WorldEventState
  size?: number
}) {
  const area = eventRegion(event)
  if (!area) return null
  const scale = 100 / size,
    gold = area.kind === 'golden-rain',
    ink = '#' + objectiveColors[area.kind].toString(16).padStart(6, '0')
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
      {event.exit && (
        <circle
          cx={(event.exit.x - area.center.x) * scale}
          cy={(event.exit.y - area.center.y) * scale}
          r={area.radius * scale}
          stroke={ink}
          strokeWidth="1.1"
          fill={ink}
          fillOpacity=".25"
        />
      )}
      {gold || area.kind !== 'black-hole' ? (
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
        {worldEventKinds.map((kind) => (
          <button
            key={kind}
            disabled={running || state.worldEvent.phase === 'completed'}
            onClick={() => operate(kind)}
          >
            Trigger {worldEventRules[kind].name}
          </button>
        ))}
        <button disabled={!running} onClick={() => operate('cancel')}>
          Cancel event
        </button>
        <button onClick={() => operate('inspect')}>Inspect event</button>
        {state.message.startsWith('Event ') && <p role="status">{state.message}</p>}
      </div>
    </details>
  )
}
