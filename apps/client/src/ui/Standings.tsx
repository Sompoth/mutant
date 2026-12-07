import { useEffect, useState } from 'react'
import type { StandingsBoard, StandingsKind } from '@mutant-io/shared'
import { standings } from '../network/ranked'
import { Icon } from './Icons'

const boards: readonly [StandingsKind, string][] = [
  ['season', 'Season'],
  ['today', 'Today'],
]
const describe = (kind: StandingsKind) =>
  kind === 'season' ? 'Seasonal XP earned this season' : 'Biggest organism grown today (UTC)'
const unit = (kind: StandingsKind, value: number) =>
  kind === 'season' ? value.toLocaleString() + ' XP' : value.toLocaleString() + ' mass'

/** Loads one board. `version` reloads it, for example after a match updates the profile. */
function useStandings(kind: StandingsKind, limit: number, version: unknown) {
  const [board, setBoard] = useState<StandingsBoard | null | undefined>()
  useEffect(() => {
    const c = new AbortController()
    setBoard(undefined)
    standings(kind, limit, c.signal)
      .then((b) => !c.signal.aborted && setBoard(b))
      .catch(() => !c.signal.aborted && setBoard(null))
    return () => c.abort()
  }, [kind, limit, version])
  return board
}

function BoardTabs({ kind, pick }: { kind: StandingsKind; pick: (k: StandingsKind) => void }) {
  return (
    <div className="standings-tabs" role="group" aria-label="Leaderboard period">
      {boards.map(([id, label]) => (
        <button key={id} aria-pressed={kind === id} onClick={() => pick(id)}>
          {label}
        </button>
      ))}
    </div>
  )
}

function BoardRows({
  kind,
  board,
}: {
  kind: StandingsKind
  board: StandingsBoard | null | undefined
}) {
  if (board === undefined) return <p className="standings-note">Loading standings…</p>
  if (board === null) return <p className="standings-note">Standings are unavailable right now.</p>
  if (kind === 'season' && !board.period)
    return <p className="standings-note">The next season has not started yet.</p>
  const listed = board.rows.some((r) => r.you)
  return (
    <>
      {board.rows.length ? (
        <ol className="standings-rows">
          {board.rows.map((r) => (
            <li key={r.place + r.name} className={r.you ? 'standing-you' : undefined}>
              <span className={'standing-place place-' + r.place}>{r.place}</span>
              <span className="standing-name">{r.you ? r.name + ' (you)' : r.name}</span>
              <span className="standing-value">{unit(kind, r.value)}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="standings-note">
          {kind === 'today'
            ? 'Nobody has scored today. Play a round to lead the board.'
            : 'Nobody has earned season XP yet.'}
        </p>
      )}
      {!listed && (
        <p className="standing-own">
          {board.you
            ? 'Your place: #' + board.you.place + ' · ' + unit(kind, board.you.value)
            : kind === 'today'
              ? 'Play a round today to take a place.'
              : 'Play a round to earn season XP.'}
        </p>
      )}
    </>
  )
}

/** The lobby card: the top three on one board. */
export function StandingsCard({ version, open }: { version: unknown; open: () => void }) {
  const [kind, setKind] = useState<StandingsKind>('today')
  const board = useStandings(kind, 3, version)
  return (
    <section className="rail-module standings-module" aria-label="Leaderboard">
      <div className="module-title">
        <Icon name="trophy" />
        <h2>Leaderboard</h2>
        <button aria-label="View full leaderboard" onClick={open}>
          <Icon name="arrow" />
        </button>
      </div>
      <BoardTabs kind={kind} pick={setKind} />
      <BoardRows kind={kind} board={board} />
    </section>
  )
}

/** The full board, with the ranked ladder one step away. */
export function StandingsPanel({ ranked }: { ranked: () => void }) {
  const [kind, setKind] = useState<StandingsKind>('today')
  const board = useStandings(kind, 25, null)
  return (
    <section className="standings-panel" aria-label="Casual leaderboard">
      <BoardTabs kind={kind} pick={setKind} />
      <p className="standings-caption">
        {describe(kind)}
        {kind === 'season' && board?.period ? ' · ' + board.period : ''}. Players with a private
        profile appear unnamed. Change your visibility in Profile.
      </p>
      <BoardRows kind={kind} board={board} />
      <button className="practice-entry standings-ranked" onClick={ranked}>
        <Icon name="rank" size={16} /> Ranked ladder
      </button>
    </section>
  )
}
