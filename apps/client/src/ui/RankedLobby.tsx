import { useState, useEffect, useRef, useCallback } from 'react'
import type {
  RankedProfile,
  RankedEntry,
  QueueView,
  RankedBoard,
  RatingChange,
} from '@mutant-io/shared'
import { tierNames } from '@mutant-io/game-config'
import {
  rankedProfile,
  queueStatus,
  rankedBoard,
  joinQueue,
  readyQueue,
  cancelQueue,
} from '../network/ranked'
import { openSocial } from '../network/social'
import { GuestError } from '../network/account'
import { FieldDialog } from './FieldDialog'
import { Icon } from './Icons'
const clock = (s: number) => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0')
/** Season IDs are slugs such as `second-culture`. Show them as words. */
const seasonLabel = (id: string) => id.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
const delta = (change: RatingChange) => {
  const d = change.after - change.before
  return (d > 0 ? '+' : '') + d
}
export default function RankedLobby({
  join,
  close,
  account,
  reduced,
  mode,
  changeMode,
  initialTab,
  autoFind = false,
}: {
  autoFind?: boolean
  initialTab: 'record' | 'ladder'
  changeMode: (mode: import('@mutant-io/shared').QueueMode) => void
  mode: import('@mutant-io/shared').QueueMode
  join: (entry: RankedEntry) => void
  close: () => void
  account: () => void
  reduced: boolean
}) {
  const duo = mode === 'duo-battle',
    survival = mode === 'ranked-survival'
  const [profile, setProfile] = useState<RankedProfile>(),
    [queue, setQueue] = useState<QueueView>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const [now, setNow] = useState(0),
    [tab, setTab] = useState<'record' | 'ladder'>(initialTab),
    [page, setPage] = useState(1),
    [scope, setScope] = useState<'public' | 'friends'>('public'),
    [board, setBoard] = useState<RankedBoard>()
  const [promotion, setPromotion] = useState<RatingChange>()
  const mounted = useRef(false),
    revision = useRef(0),
    active = useRef(false),
    entered = useRef(''),
    offset = useRef(0),
    onJoin = useRef(join)
  useEffect(() => {
    onJoin.current = join
  }, [join])
  const apply = useCallback(
    (q: QueueView) => {
      if (q.mode && q.mode !== mode) changeMode(q.mode)
      offset.current = q.serverTime - performance.now()
      setNow(q.serverTime)
      setQueue(q)
      if (q.entry && entered.current !== q.matchId) {
        entered.current = q.matchId!
        onJoin.current(q.entry)
      }
    },
    [mode, changeMode],
  )
  useEffect(() => {
    mounted.current = true
    const c = new AbortController()
    let timer: ReturnType<typeof setTimeout>,
      nextProfile = 0,
      sessionReady = false
    async function refresh() {
      if (!active.current) {
        const v = revision.current
        try {
          if (!sessionReady) {
            await openSocial()
            if (c.signal.aborted) return
            sessionReady = true
          }
          if (Date.now() >= nextProfile && !c.signal.aborted) {
            const p = await rankedProfile(c.signal, mode)
            if (!c.signal.aborted) {
              setProfile(p)
              nextProfile = Date.now() + 8000
            }
          }
          const q = await queueStatus(c.signal)
          if (!c.signal.aborted && v === revision.current) {
            apply(q)
            setError('')
          }
        } catch (e) {
          if (!c.signal.aborted && v === revision.current) {
            if (e instanceof GuestError && e.status === 401) {
              sessionReady = false
              nextProfile = 0
              setProfile(undefined)
              setQueue(undefined)
              setBoard(undefined)
            }
            setError((e as Error).message)
          }
        }
      }
      if (!c.signal.aborted) timer = setTimeout(() => void refresh(), 1600)
    }
    void refresh()
    return () => {
      mounted.current = false
      c.abort()
      clearTimeout(timer)
    }
  }, [apply, mode])
  useEffect(() => {
    const change = profile?.history.find((h) => h.fromTier !== h.toTier)
    if (!profile || !change || Date.now() - Date.parse(change.at) > 86400000) return
    const key = 'mutant-ranked-change/' + profile.season + '/' + profile.mode
    if (sessionStorage.getItem(key) === change.id) return
    sessionStorage.setItem(key, change.id)
    setPromotion(change)
  }, [profile])
  const tracking = queue?.phase === 'waiting' || queue?.phase === 'ready'
  useEffect(() => {
    if (!tracking) return
    const ticker = setInterval(() => setNow(performance.now() + offset.current), 500)
    return () => clearInterval(ticker)
  }, [tracking])
  const season = profile?.season
  useEffect(() => {
    if (tab !== 'ladder' || !season) return
    const c = new AbortController()
    setBoard(undefined)
    void rankedBoard(page, scope, c.signal, mode)
      .then((r) => {
        if (!c.signal.aborted) setBoard(r)
      })
      .catch((e: Error) => {
        if (!c.signal.aborted) setError(e.message)
      })
    return () => c.abort()
  }, [tab, page, scope, season, mode])
  const act = useCallback(
    async (work: () => Promise<QueueView>, exit = false) => {
      if (active.current) return
      active.current = true
      revision.current++
      setBusy(true)
      setError('')
      try {
        const q = await work()
        if (mounted.current) {
          apply(q)
          if (exit && !q.entry) close()
        }
      } catch (e) {
        if (mounted.current) setError((e as Error).message)
      } finally {
        active.current = false
        if (mounted.current) setBusy(false)
      }
    },
    [apply, close],
  )
  const findRequested = useRef(autoFind)
  useEffect(() => {
    if (!findRequested.current || !queue || !profile) return
    findRequested.current = false
    if (profile.eligible && queue.phase === 'idle') void act(() => joinQueue(mode))
  }, [queue, profile, mode, act])
  const dismiss = () => {
    if (active.current) return
    if (queue?.phase === 'ready' || queue?.phase === 'waiting')
      void act(() => cancelQueue(queue.matchId ?? null), true)
    else close()
  }
  const phase = queue?.phase ?? 'idle',
    n = profile ? profile.wins + profile.losses + profile.draws : 0
  const remaining = queue?.deadline ? Math.max(0, Math.ceil((queue.deadline - now) / 1000)) : 0
  const searching = phase === 'waiting' || phase === 'ready',
    up =
      promotion &&
      (promotion.fromTier === 'Unranked' ||
        tierNames.findIndex((t) => t === promotion.toTier) >
          tierNames.findIndex((t) => t === promotion.fromTier))
  return (
    <FieldDialog
      title={survival ? 'Ranked Survival' : duo ? 'Duo Battle' : 'Ranked Duel'}
      close={dismiss}
    >
      <div className="ranked-lobby" data-motion={reduced ? 'reduced' : 'full'}>
        {error && <p role="alert">{error}</p>}
        {!profile ? (
          !error && <p role="status">Loading competitive record…</p>
        ) : (
          <>
            <header className="ranked-heading">
              <span className="ranked-emblem">
                <Icon name="rank" size={38} />
              </span>
              <div>
                <small>
                  {seasonLabel(profile.season)} · {profile.region}
                </small>
                <h3>{profile.rank}</h3>
              </div>
              <div className="ranked-value">
                <strong aria-label="Skill rating">{profile.rating}</strong>
                <small>Skill rating</small>
              </div>
            </header>
            {promotion && (
              <p role="status" className={'ranked-change ' + (up ? 'rank-up' : 'rank-down')}>
                {up ? 'Rank up' : 'Rank down'} · {promotion.toTier}
              </p>
            )}
            <div className="ranked-progress">
              <label htmlFor="rank-progress">
                {profile.placements < profile.placementTarget
                  ? 'Placements · ' + profile.placements + ' / ' + profile.placementTarget
                  : profile.nextRank
                    ? profile.nextRank + ' at ' + profile.nextRating
                    : 'Grandmaster attained'}
              </label>
              <progress
                id="rank-progress"
                value={
                  profile.placements < profile.placementTarget
                    ? profile.placements
                    : profile.nextRating
                      ? Math.max(0, profile.rating - profile.floor)
                      : 1
                }
                max={
                  profile.placements < profile.placementTarget
                    ? profile.placementTarget
                    : profile.nextRating
                      ? profile.nextRating - profile.floor
                      : 1
                }
              />
            </div>
            <dl className="ranked-stats">
              {[
                ['Wins', profile.wins],
                ['Losses', profile.losses],
                ['Draws', profile.draws],
                ['Win rate', n ? Math.round((profile.wins / n) * 100) + '%' : '—'],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            <section className="ranked-search" aria-label="Matchmaking">
              <strong role="status">
                {
                  {
                    idle: duo ? 'Ranked 2v2 · Solo or party of two' : 'Solo matchmaking',
                    waiting: survival
                      ? 'Assembling the survival field'
                      : duo
                        ? 'Forming two teams'
                        : 'Searching for an opponent',
                    ready: 'Match found',
                    creating: 'Reserving arena',
                    reserved: 'Joining arena',
                    playing: 'Match in progress',
                  }[phase]
                }
              </strong>
              {searching && queue?.joinedAt !== undefined && (
                <span aria-label="Queue duration">
                  {clock(Math.max(0, Math.floor((now - queue.joinedAt) / 1000)))}
                </span>
              )}
              {queue?.latencyMs !== undefined && searching && (
                <small>Measured regional latency · {queue.latencyMs} ms</small>
              )}
              {survival && phase === 'idle' && (
                <small>
                  One life. Your placement and the strength of the field determine your rating. A
                  top-quarter finish in a match lasting at least a minute can earn a daily XP
                  reward.
                </small>
              )}
              {duo && phase === 'idle' && (
                <small>
                  Both party members must queue and accept. Solo players can fill either team.
                </small>
              )}
              {phase === 'idle' &&
                (profile.eligible ? (
                  <button
                    className="lobby-primary"
                    disabled={busy || !queue}
                    onClick={() => void act(() => joinQueue(mode))}
                  >
                    {survival
                      ? 'Find survival match'
                      : duo
                        ? 'Find Duo Battle'
                        : 'Find ranked duel'}
                  </button>
                ) : (
                  <>
                    <small>{profile.eligibility}</small>
                    <button onClick={account}>Account and sign-in options</button>
                  </>
                ))}
              {phase === 'ready' && (
                <>
                  <small>
                    {queue?.accepted
                      ? survival
                        ? 'Waiting for the field to confirm'
                        : duo
                          ? 'Waiting for all four players'
                          : 'Waiting for opponent confirmation'
                      : 'Confirm within ' + remaining + 's'}
                  </small>
                  {!queue?.accepted && (
                    <button
                      className="lobby-primary"
                      disabled={busy}
                      onClick={() => void act(() => readyQueue(queue!.matchId!))}
                    >
                      Accept match
                    </button>
                  )}
                </>
              )}
              {searching && (
                <button
                  disabled={busy}
                  onClick={() => void act(() => cancelQueue(queue?.matchId ?? null))}
                >
                  {phase === 'ready' ? 'Decline match' : 'Cancel search'}
                </button>
              )}
            </section>
            <nav aria-label="Competitive records">
              <button aria-pressed={tab === 'record'} onClick={() => setTab('record')}>
                Rating history
              </button>
              <button aria-pressed={tab === 'ladder'} onClick={() => setTab('ladder')}>
                Leaderboard
              </button>
            </nav>
            {tab === 'record' ? (
              <section aria-label="Recent rating changes">
                {profile.history.length ? (
                  <ol className="ranked-rows">
                    {profile.history.map((h) => (
                      <li key={h.id}>
                        <span>
                          {h.placement
                            ? '#' +
                              h.placement.place +
                              ' of ' +
                              h.placement.field +
                              (h.placement.xp ? ' · +' + h.placement.xp + ' XP' : '')
                            : h.reason}{' '}
                          <small>{new Date(h.at).toLocaleDateString()}</small>
                        </span>
                        <span>
                          {h.after} <b>{delta(h)}</b>
                        </span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p>Your completed ranked matches appear here.</p>
                )}
              </section>
            ) : (
              <section aria-label="Competitive leaderboard">
                <label>
                  Leaderboard scope{' '}
                  <select
                    value={scope}
                    onChange={(e) => {
                      setScope(e.target.value as typeof scope)
                      setPage(1)
                    }}
                  >
                    <option value="public">Public</option>
                    <option value="friends">Friends</option>
                  </select>
                </label>
                {!board ? (
                  <p role="status">Loading standings…</p>
                ) : (
                  <>
                    {board.rows.length ? (
                      <ol className="ranked-rows">
                        {board.rows.map((r) => (
                          <li key={r.place}>
                            <span>
                              #{r.place}{' '}
                              {r.username ? (
                                <a
                                  href={'/?profile=' + encodeURIComponent(r.username)}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  {r.name}
                                </a>
                              ) : (
                                r.name
                              )}
                            </span>
                            <span>
                              {r.rank} · {r.rating}
                            </span>
                          </li>
                        ))}
                      </ol>
                    ) : (
                      <p>No placed players on this page.</p>
                    )}
                    <div className="ranked-pages">
                      <button disabled={page === 1} onClick={() => setPage(page - 1)}>
                        Previous
                      </button>
                      <span>Page {page}</span>
                      <button disabled={!board.hasMore} onClick={() => setPage(page + 1)}>
                        Next
                      </button>
                    </div>
                  </>
                )}
              </section>
            )}
          </>
        )}
      </div>
    </FieldDialog>
  )
}
