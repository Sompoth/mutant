import { objectiveHints, worldEventRules } from '@mutant-io/game-config'
import type { DirectoryView, LobbyOverview } from '@mutant-io/shared'
import type { ReactNode } from 'react'
import { SeasonClock } from './SeasonClock'
import { Icon } from './Icons'

export type ProgressPanel =
  | 'Shop'
  | 'Collection'
  | 'Missions'
  | 'Achievements'
  | 'Seasons'
  | 'Battle Pass'
  | 'Login rewards'
  | 'Featured events'
export function featuredEvent(directory: DirectoryView | null | undefined) {
  const room = directory?.rooms.find((room) => room.event)
  return { room, event: room?.event }
}
export function LobbyRail({
  account,
  directory,
  open,
  leaderboard,
}: {
  account: LobbyOverview | null
  directory: DirectoryView | null | undefined
  open: (p: ProgressPanel) => void
  leaderboard?: ReactNode
}) {
  const { event } = featuredEvent(directory)
  const season = account?.seasons
  const kind = event?.kind ?? season?.active?.featuredEvents[0] ?? 'golden-rain'
  const missions = account?.progress?.missions,
    login = account?.progress?.login
  const ready = missions?.filter((m) => m.state === 'complete').length ?? 0
  // A live scheduled event leads the card. Its time comes from the server clock.
  const seasonal = account?.seasonalEvents?.find((e) => e.status === 'active')
  const left = seasonal
    ? Math.max(
        0,
        Date.parse(seasonal.endsAt) - Date.parse(account?.serverTime ?? new Date().toISOString()),
      )
    : 0
  return (
    <aside className="lobby-rail" aria-label="Field activity">
      <section className="rail-module mission-module">
        <div className="module-title">
          <Icon name="mission" />
          <h2>Daily missions</h2>
          {ready > 0 && <span className="rail-ready">{ready} ready</span>}
          <button aria-label="View all missions" onClick={() => open('Missions')}>
            <Icon name="arrow" />
          </button>
        </div>
        {missions?.length ? (
          <ul className="mission-progress">
            {missions.slice(0, 3).map((m) => (
              <li key={m.key}>
                <div>
                  <strong>{m.name}</strong>
                  <span>
                    {m.state === 'claimed'
                      ? 'Claimed'
                      : m.state === 'complete'
                        ? 'Ready to claim'
                        : m.progress + ' / ' + m.target}
                  </span>
                </div>
                <progress aria-label={m.name} value={m.progress} max={m.target} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="mission-progress">
            {!account
              ? 'Missions load with your profile.'
              : !account.progress
                ? 'Play a match to start your daily missions.'
                : 'Missions are unavailable right now.'}
          </p>
        )}
        {login && (
          <button className="rail-login" onClick={() => open('Login rewards')}>
            <Icon name="coin" size={16} />
            {login.claimedToday
              ? 'Login reward collected'
              : 'Collect day ' + login.cycleDay + ' login reward'}
          </button>
        )}
      </section>
      {leaderboard}
      <section className="rail-module season-module">
        <div className="module-title">
          <Icon name="rank" />
          <h2>Season progression</h2>
          <button onClick={() => open('Seasons')} aria-label="View season progression">
            <Icon name="arrow" />
          </button>
        </div>
        <strong className="season-name">
          {season?.active?.name ?? (season ? 'Season break' : 'Season unavailable')}
        </strong>
        {season?.active && (
          <small>
            {season.active.status === 'ending-soon' && 'Ending soon · '}
            <SeasonClock endsAt={season.active.endsAt} serverTime={season.serverTime} />
          </small>
        )}
        {season?.current && <small>{season.current.xp} seasonal XP</small>}
        {season?.current && (
          <button className="rail-pass" onClick={() => open('Battle Pass')}>
            <Icon name="pass" size={16} />
            Battle Pass · Tier {season.current.passTier}
          </button>
        )}
        <span className="season-standing">
          {account?.duel
            ? account.duel.rank + ' · ' + account.duel.rating + ' rating'
            : 'Ranked Duel'}
        </span>
        {account?.duel && (
          <>
            <progress
              aria-label="Season placements"
              value={account.placements}
              max={account.placementTarget}
            />
            <small>
              {account.placements} / {account.placementTarget} placements
            </small>
          </>
        )}
      </section>
      <button
        className={'event-feature event-' + kind + (seasonal ? ' season-' + seasonal.theme : '')}
        onClick={() => open('Featured events')}
        aria-label="Featured events"
      >
        <span className="event-kicker">
          <Icon name="orbit" />
          {seasonal
            ? 'Seasonal event · ' +
              Math.floor(left / 86_400_000) +
              'd ' +
              Math.floor((left % 86_400_000) / 3_600_000) +
              'h left'
            : event
              ? event.phase === 'announced'
                ? 'Incoming event'
                : 'Live arena event'
              : 'Arena event guide'}
        </span>
        <strong>{seasonal?.name ?? worldEventRules[kind].name}</strong>
        <span className="event-action">
          View event <Icon name="arrow" size={15} />
        </span>
      </button>
    </aside>
  )
}
export function ProgressDetails({
  directory,
}: {
  panel: 'Featured events'
  directory: DirectoryView | null | undefined
}) {
  const { event, room } = featuredEvent(directory)
  return (
    <section className="progress-detail">
      <p>
        {event && room
          ? worldEventRules[event.kind].name + ' · ' + event.phase + ' in ' + room.name
          : directory
            ? 'No announced event in a public arena.'
            : 'Live event information is unavailable.'}
      </p>
      <ul className="event-guide">
        {Object.entries(worldEventRules).map(([k, v]) => (
          <li key={k}>
            <strong>{v.name}</strong>
            <span>{objectiveHints[k as keyof typeof objectiveHints]}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}
