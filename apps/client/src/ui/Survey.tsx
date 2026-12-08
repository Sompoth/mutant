import { teamColor } from '../game/team-colors'
import { useState } from 'react'
import { simulationConfig, fieldRewards } from '@mutant-io/game-config'
import type { LocalSession } from '../game/local-session'
import { EventMapRegion } from './WorldEvents'
import { Icon } from './Icons'

type View = ReturnType<LocalSession['getSnapshot']>

export function Leaderboard({ state }: { state: View }) {
  const [open, setOpen] = useState(
    () => window.matchMedia('(min-width: 760px) and (min-height: 520px)').matches,
  )
  return (
    <aside className="leaderboard hud-panel">
      <button
        aria-label={state.network ? 'Room leaderboard' : 'Local leaderboard'}
        aria-expanded={open}
        aria-controls="standings"
        onClick={() => setOpen(!open)}
      >
        <Icon name="rank" size={14} />
        <span>{state.network?.team ? 'Team standings' : 'Leaderboard'}</span>
        <Icon name="chevron" size={12} />
      </button>
      {open && (
        <div id="standings">
          <ol>
            {state.leaders.map((row, i) => (
              <li key={row.id} className={row.local ? 'self' : ''}>
                <b>{i + 1}</b>
                <span>
                  {state.bounty?.owner === row.id && (
                    <b className="bounty-mark" aria-label="Bounty target">
                      ⌖{' '}
                    </b>
                  )}
                  {row.name}
                </span>
                <strong title={row.local || state.seesMass ? undefined : 'A scout pass shows mass'}>
                  {row.local || state.seesMass ? Math.round(row.mass) : '—'}
                </strong>
              </li>
            ))}
          </ol>
          {state.bounty && (
            <div
              className="bounty-contract"
              role="status"
              title={
                state.bounty.local
                  ? 'Collect ' +
                    state.bounty.survivalFood +
                    ' food before time expires. Up to ' +
                    fieldRewards['bounty-survive'].coins +
                    ' coins and ' +
                    fieldRewards['bounty-survive'].xp +
                    ' XP.'
                  : 'Defeat the marked target. Up to ' +
                    fieldRewards['bounty-hunt'].coins +
                    ' coins and ' +
                    fieldRewards['bounty-hunt'].xp +
                    ' XP.'
              }
            >
              {state.bounty.local
                ? 'Survive · collect ' + state.bounty.survivalFood + ' food'
                : 'Hunt ' + state.bounty.name}{' '}
              ·{' '}
              {Math.max(
                0,
                Math.ceil((state.bounty.until - state.tick) / simulationConfig.ticksPerSecond),
              )}
              s
            </div>
          )}
          {state.rank > 3 && (
            <div className="standing-self">
              <b>{state.rank}</b>
              <span>You</span>
              <strong>{state.mass}</strong>
            </div>
          )}
        </div>
      )}
    </aside>
  )
}

export function Minimap({ state }: { state: View }) {
  const x = (state.x * 100) / state.arenaSize,
    y = (state.y * 100) / state.arenaSize,
    w = state.viewWidth * 100,
    h = state.viewHeight * 100
  return (
    <aside className="radar hud-panel" aria-label="Arena minimap">
      <div>
        <Icon name="map" size={13} />
        <span>Minimap</span>
        {(state.worldEvent.phase === 'announced' ||
          state.worldEvent.phase === 'active' ||
          state.worldEvent.phase === 'ending') && (
          <time className="map-event-time" aria-label="Minimap event countdown">
            {state.eventSeconds}s
          </time>
        )}
      </div>
      <svg viewBox="0 0 100 100" role="img" aria-label={'Arena map, ' + state.region}>
        <rect width="100" height="100" fill="#111b31" />
        <path d="M0 0h100v33.33H0z" fill="#143234" />
        <path d="M66.67 33.33H100V100H66.67z" fill="#2b2146" />
        <path
          d="M0 33.33h100M0 66.67h100M33.33 0v100M66.67 0v100"
          stroke="#78839e"
          strokeOpacity=".23"
          strokeWidth=".6"
        />
        {state.survivalZone && (
          <g fill="none" strokeWidth="1.2">
            <circle
              aria-label="Upcoming safe zone"
              stroke="#e9b064"
              strokeDasharray="2 2"
              cx={(100 * state.survivalZone.nextX) / state.arenaSize}
              cy={(100 * state.survivalZone.nextY) / state.arenaSize}
              r={(100 * state.survivalZone.nextRadius) / state.arenaSize}
            />
            <circle
              aria-label="Current safe zone"
              stroke="#79e9d5"
              cx={(100 * state.survivalZone.x) / state.arenaSize}
              cy={(100 * state.survivalZone.y) / state.arenaSize}
              r={(100 * state.survivalZone.radius) / state.arenaSize}
            />
          </g>
        )}
        <EventMapRegion event={state.worldEvent} size={state.arenaSize} />
        {state.bounty && (
          <g
            transform={`translate(${state.bounty.x * 100} ${state.bounty.y * 100})`}
            aria-label="Bounty target sector"
          >
            <title>
              Bounty sector ·{' '}
              {Math.max(
                0,
                Math.ceil((state.bounty.until - state.tick) / simulationConfig.ticksPerSecond),
              )}
              s
            </title>
            <path d="M0 -3.2 3.2 0 0 3.2 -3.2 0Z" fill="none" stroke="#ffc66b" strokeWidth="1.2" />
          </g>
        )}
        {state.network?.team?.zones.map((z) => (
          <circle
            key={'z' + z.id}
            aria-label={'Resource zone ' + (z.id + 1) + (z.contested ? ' contested' : '')}
            cx={(z.x * 100) / state.arenaSize}
            cy={(z.y * 100) / state.arenaSize}
            r={3.4}
            fill={teamColor(z.owner)}
            fillOpacity={0.42}
            stroke={z.contested ? 'white' : teamColor(z.owner)}
          />
        ))}
        {state.network?.team?.allies.map((a) => (
          <path
            key={a.owner}
            aria-label={
              'Teammate ' +
              (state.network?.match?.seats.find((s) => s.owner === a.owner)?.name ?? '')
            }
            transform={
              'translate(' +
              (a.x * 100) / state.arenaSize +
              ' ' +
              (a.y * 100) / state.arenaSize +
              ')'
            }
            d="M0 -2.3 2.3 1.8 -2.3 1.8Z"
            fill={teamColor(state.network!.team!.side)}
          />
        ))}
        {state.contacts
          .filter((c) => !c.local && !state.network?.team?.allies.some((a) => a.owner === c.id))
          .map((c) => (
            <circle
              key={c.id}
              aria-label={c.name}
              cx={c.x * 100}
              cy={c.y * 100}
              r=".85"
              fill={
                state.network?.team
                  ? teamColor(state.network.match?.seats.find((s) => s.owner === c.id)?.side ?? 0)
                  : '#bc9fe6'
              }
            >
              <title>
                {c.name} · {c.cells} {c.cells === 1 ? 'cell' : 'cells'} · {Math.round(c.mass)} mass
              </title>
            </circle>
          ))}
        <rect
          x={state.viewX * 100 - w / 2}
          y={state.viewY * 100 - h / 2}
          width={w}
          height={h}
          stroke="#78e5cf"
          strokeWidth=".8"
          fill="#64cbb8"
          fillOpacity=".15"
        />
        {state.alive && (
          <circle cx={x} cy={y} r="2.2" fill="#9cffdb" stroke="#0f453c" strokeWidth=".7" />
        )}
        <rect x=".5" y=".5" width="99" height="99" stroke="#476574" strokeWidth=".8" fill="none" />
      </svg>
    </aside>
  )
}
