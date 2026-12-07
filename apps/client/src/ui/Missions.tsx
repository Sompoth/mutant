import { useCallback, useEffect, useRef, useState } from 'react'
import type { AchievementView, MissionBoard, MissionView } from '@mutant-io/shared'
import {
  claimAllMissionRewards,
  claimLoginReward,
  claimMissionReward,
  readMissions,
} from '../network/account'
import { SeasonClock } from './SeasonClock'
import { Icon } from './Icons'
import { trackView } from '../network/analytics'
import './missions.css'

export type MissionTab = 'Daily' | 'Weekly' | 'Season' | 'Login rewards' | 'Achievements'
const tabs: readonly MissionTab[] = ['Daily', 'Weekly', 'Season', 'Login rewards', 'Achievements']
const categoryNames: Record<AchievementView['category'], string> = {
  combat: 'Combat',
  growth: 'Growth',
  survival: 'Survival',
  evolution: 'Evolution',
  events: 'World events',
  competitive: 'Competitive',
}
const utcDate = (iso: string) =>
  new Date(iso).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })

function MissionCard({
  mission,
  board,
  busy,
  claim,
}: {
  mission: MissionView
  board: MissionBoard
  busy: boolean
  claim: (key: string) => void
}) {
  const ranked = !mission.modes.includes('endless')
  const late =
    mission.state === 'complete' && Date.parse(mission.endsAt) <= Date.parse(board.serverTime)
  return (
    <li className={'mission-card mission-' + mission.state}>
      <div className="mission-copy">
        <span className={'mission-difficulty difficulty-' + mission.difficulty}>
          {mission.difficulty}
        </span>
        <strong>{mission.name}</strong>
        <small>
          {ranked ? 'Ranked matches · ' : 'Public arenas · '}
          {mission.state === 'active' ? (
            <SeasonClock serverTime={board.serverTime} endsAt={mission.endsAt} />
          ) : late ? (
            <>
              Claim within <SeasonClock serverTime={board.serverTime} endsAt={mission.claimUntil} />
            </>
          ) : mission.state === 'expired' ? (
            'Window closed'
          ) : (
            'Complete'
          )}
        </small>
        <progress aria-label={mission.name} value={mission.progress} max={mission.target} />
        <span className="mission-count">
          {mission.progress.toLocaleString('en-US')} / {mission.target.toLocaleString('en-US')}
        </span>
      </div>
      <div className="mission-reward">
        <span>
          <Icon name="pass" size={15} /> {mission.xp} XP
        </span>
        <span>
          <Icon name="coin" size={15} /> {mission.coins}
        </span>
        {mission.state === 'complete' ? (
          <button
            className="mission-claim"
            disabled={busy}
            aria-label={'Claim ' + mission.name}
            onClick={() => claim(mission.key)}
          >
            Claim
          </button>
        ) : (
          <span className="mission-state">
            {mission.state === 'claimed'
              ? 'Claimed'
              : mission.state === 'expired'
                ? 'Expired'
                : 'In progress'}
          </span>
        )}
      </div>
    </li>
  )
}

function MissionList({
  title,
  missions,
  board,
  busy,
  claim,
  empty,
}: {
  title: string
  missions: MissionView[]
  board: MissionBoard
  busy: boolean
  claim: (key: string) => void
  empty?: string
}) {
  if (!missions.length && !empty) return null
  return (
    <section className="mission-group" aria-label={title}>
      <h3>{title}</h3>
      {missions.length ? (
        <ul>
          {missions.map((m) => (
            <MissionCard key={m.key} mission={m} board={board} busy={busy} claim={claim} />
          ))}
        </ul>
      ) : (
        <p className="mission-empty">{empty}</p>
      )}
    </section>
  )
}

function LoginRewards({
  board,
  busy,
  claim,
}: {
  board: MissionBoard
  busy: boolean
  claim: () => void
}) {
  const login = board.login
  return (
    <section className="login-rewards" aria-label="Login rewards">
      <p>
        Visit once a UTC day to collect a small coin reward. Missing a day pauses the cycle. It
        never resets your progress, and nothing here requires a purchase.
      </p>
      <ol className="login-strip">
        {login.rewards.map((r) => {
          const today = r.day === login.cycleDay
          return (
            <li
              key={r.day}
              className={
                (r.claimed ? 'login-claimed' : '') + (today && !r.claimed ? ' login-today' : '')
              }
              aria-current={today ? 'step' : undefined}
            >
              <span>Day {r.day}</span>
              <b>
                <Icon name="coin" size={16} /> {r.coins}
              </b>
              <small>{r.claimed ? 'Collected' : today ? 'Today' : 'Upcoming'}</small>
            </li>
          )
        })}
      </ol>
      <div className="login-actions">
        <button className="lobby-primary" disabled={busy || login.claimedToday} onClick={claim}>
          {login.claimedToday ? 'Collected today' : 'Collect day ' + login.cycleDay + ' reward'}
        </button>
        <small>
          Next reward <SeasonClock serverTime={board.serverTime} endsAt={login.resetsAt} />
        </small>
      </div>
    </section>
  )
}

function Achievements({ list }: { list: AchievementView[] }) {
  const earned = list.filter((a) => a.earnedAt).length
  return (
    <section className="achievement-board" aria-label="Achievements">
      <p>
        {earned} of {list.length} earned. Progress comes from recorded public lives and ranked
        matches.
      </p>
      {(Object.keys(categoryNames) as AchievementView['category'][]).map((category) => {
        const group = list.filter((a) => a.category === category)
        if (!group.length) return null
        return (
          <section key={category}>
            <h3>{categoryNames[category]}</h3>
            <ul>
              {group.map((a) => (
                <li
                  key={a.id}
                  className={
                    'achievement-card' +
                    (a.earnedAt ? ' achievement-earned' : '') +
                    (a.hidden && !a.earnedAt ? ' achievement-hidden' : '')
                  }
                >
                  <Icon name={a.earnedAt ? 'trophy' : a.hidden ? 'lock' : 'rank'} size={22} />
                  <div>
                    <strong>{a.name}</strong>
                    <small>{a.description}</small>
                    {a.earnedAt ? (
                      <small className="achievement-date">
                        Earned <time dateTime={a.earnedAt}>{utcDate(a.earnedAt)}</time>
                      </small>
                    ) : (
                      !a.hidden && (
                        <>
                          <progress aria-label={a.name} value={a.progress} max={a.target} />
                          <small>
                            {a.progress.toLocaleString('en-US')} /{' '}
                            {a.target.toLocaleString('en-US')}
                          </small>
                        </>
                      )
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </section>
  )
}

export function Missions({
  initialTab = 'Daily',
  refresh,
}: {
  initialTab?: MissionTab
  refresh?: () => void
}) {
  const [board, setBoard] = useState<MissionBoard | null>(null),
    [tab, setTab] = useState<MissionTab>(initialTab)
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [status, setStatus] = useState('')
  const alive = useRef(true),
    pending = useRef(false)
  useEffect(() => trackView('mission_viewed'), [])
  const run = useCallback(
    async (operation: () => Promise<MissionBoard>, changed = false) => {
      if (pending.current) return
      pending.current = true
      setBusy(true)
      setError('')
      try {
        const next = await operation()
        if (!alive.current) return
        setBoard(next)
        if (changed) refresh?.()
      } catch (e) {
        if (alive.current) setError(e instanceof Error ? e.message : 'Unable to load missions.')
      } finally {
        pending.current = false
        if (alive.current) setBusy(false)
      }
    },
    [refresh],
  )
  useEffect(() => {
    alive.current = true
    void run(readMissions)
    return () => {
      alive.current = false
    }
  }, [run])
  // Missions reset on the server's UTC boundaries. Reload when the next one passes.
  useEffect(() => {
    if (!board) return
    const wait = Date.parse(board.dailyResetsAt) - Date.parse(board.serverTime) + 1500
    const timer = setTimeout(() => void run(readMissions), Math.min(wait, 2 ** 31 - 1))
    return () => clearTimeout(timer)
  }, [board, run])
  const claim = (key: string) =>
    void run(async () => {
      const result = await claimMissionReward(key)
      setStatus('Reward claimed.')
      return result.board
    }, true)
  const ready = (list: MissionView[]) => list.filter((m) => m.state === 'complete').length
  const counts: Record<MissionTab, number> = board
    ? {
        Daily: ready(board.daily) + ready(board.unclaimed.filter((m) => m.kind === 'daily')),
        Weekly:
          ready(board.weekly) +
          ready(board.event) +
          ready(board.unclaimed.filter((m) => m.kind !== 'daily' && m.kind !== 'seasonal')),
        Season: ready(board.seasonal) + ready(board.unclaimed.filter((m) => m.kind === 'seasonal')),
        'Login rewards': board.login.claimedToday ? 0 : 1,
        Achievements: 0,
      }
    : { Daily: 0, Weekly: 0, Season: 0, 'Login rewards': 0, Achievements: 0 }
  const claimable = counts.Daily + counts.Weekly + counts.Season
  return (
    <section className="missions" aria-label="Missions and achievements">
      <div className="missions-head">
        <nav aria-label="Mission sections">
          {tabs.map((t) => (
            <button
              key={t}
              aria-label={t}
              aria-pressed={t === tab}
              aria-describedby={counts[t] > 0 ? 'mission-ready-' + t.replace(' ', '-') : undefined}
              onClick={() => setTab(t)}
            >
              {t}
              {counts[t] > 0 && (
                <>
                  <span className="mission-badge" aria-hidden="true">
                    {counts[t]}
                  </span>
                  <span hidden id={'mission-ready-' + t.replace(' ', '-')}>
                    {counts[t]} ready
                  </span>
                </>
              )}
            </button>
          ))}
        </nav>
        {board && claimable > 0 && tab !== 'Achievements' && tab !== 'Login rewards' && (
          <button
            className="lobby-primary mission-claim-all"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const result = await claimAllMissionRewards()
                setStatus(
                  result.claimed === 1
                    ? 'Claimed 1 mission reward.'
                    : 'Claimed ' + result.claimed + ' mission rewards.',
                )
                return result.board
              }, true)
            }
          >
            Claim all ({claimable})
          </button>
        )}
      </div>
      {status && (
        <p role="status" className="mission-status">
          {status}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {!board && !error && <p role="status">Loading missions…</p>}
      {!board && error && (
        <button disabled={busy} onClick={() => void run(readMissions)}>
          Retry missions
        </button>
      )}
      {board && tab === 'Daily' && (
        <>
          <p className="mission-note">
            Public arena lives count when they end. New missions in{' '}
            <SeasonClock serverTime={board.serverTime} endsAt={board.dailyResetsAt} />.
          </p>
          <MissionList
            title="Today"
            missions={board.daily}
            board={board}
            busy={busy}
            claim={claim}
          />
          <MissionList
            title="Ready from earlier days"
            missions={board.unclaimed.filter((m) => m.kind === 'daily')}
            board={board}
            busy={busy}
            claim={claim}
          />
        </>
      )}
      {board && tab === 'Weekly' && (
        <>
          <p className="mission-note">
            Weekly challenges reset on Monday at 00:00 UTC, in{' '}
            <SeasonClock serverTime={board.serverTime} endsAt={board.weeklyResetsAt} />.
          </p>
          <MissionList
            title="Weekly challenges"
            missions={board.weekly}
            board={board}
            busy={busy}
            claim={claim}
          />
          <MissionList
            title="Featured event"
            missions={board.event}
            board={board}
            busy={busy}
            claim={claim}
          />
          <MissionList
            title="Ready from last week"
            missions={board.unclaimed.filter((m) => m.kind === 'weekly' || m.kind === 'event')}
            board={board}
            busy={busy}
            claim={claim}
          />
        </>
      )}
      {board && tab === 'Season' && (
        <>
          <MissionList
            title="Season challenges"
            missions={board.seasonal}
            board={board}
            busy={busy}
            claim={claim}
            empty="Season challenges return when the next season starts."
          />
          <MissionList
            title="Ready from last season"
            missions={board.unclaimed.filter((m) => m.kind === 'seasonal')}
            board={board}
            busy={busy}
            claim={claim}
          />
        </>
      )}
      {board && tab === 'Login rewards' && (
        <LoginRewards
          board={board}
          busy={busy}
          claim={() =>
            void run(async () => {
              const result = await claimLoginReward()
              setStatus('Login reward collected.')
              return result.board
            }, true)
          }
        />
      )}
      {board && tab === 'Achievements' && <Achievements list={board.achievements} />}
    </section>
  )
}
