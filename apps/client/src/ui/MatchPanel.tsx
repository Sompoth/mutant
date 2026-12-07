import { cosmeticsById, duelRank, gameModes } from '@mutant-io/game-config'
import type { MatchState } from '@mutant-io/shared'
import { teamColor } from '../game/team-colors'
import { Icon } from './Icons'
import { CosmeticPreview } from './CosmeticPreview'

/** The local player's equipped victory animation. Presentation only. */
function VictoryFlourish({ item }: { item: string | undefined }) {
  const design = item ? cosmeticsById.get(item) : undefined
  if (design?.slot !== 'victory') return null
  return (
    <div className="victory-flourish" aria-label={design.name + ' victory animation'} role="img">
      <CosmeticPreview item={design} animated />
    </div>
  )
}

interface PanelProps {
  match: MatchState
  owner: number
  seconds: number
  victory?: string | undefined
  waveSeconds?: number | undefined
  confirm(ready: boolean): void
  exit(): void
  playAgain?: (() => void) | undefined
}
export function MatchPanel(props: PanelProps) {
  const { match, owner, seconds, confirm, exit } = props
  if (gameModes[match.mode].duel) return <DuelPanel {...props} />
  const rules = gameModes[match.mode],
    seat = match.seats.find((s) => s.owner === owner)
  const result = match.result
  let title = 'Waiting for players'
  if (result)
    title =
      result.reason === 'abandoned' || result.reason === 'server-failure'
        ? 'Match cancelled'
        : result.winner === null
          ? match.survival && result.standings.find((row) => row.owner === owner)?.place !== 1
            ? 'Defeat'
            : 'Draw'
          : result.winner === seat?.side
            ? 'Victory'
            : 'Defeat'
  else if (match.phase === 'ready') title = 'Confirm readiness'
  else if (match.phase === 'countdown') title = 'Starting in ' + seconds
  else if (match.phase === 'active')
    title = match.mode === 'team-wars' ? 'Reinforcements incoming' : 'Eliminated'
  return (
    <section
      className={
        'death-panel hud-panel' +
        (match.survival ? ' survival-panel' : '') +
        (rules.teamSize > 1 ? ' team-panel' : '') +
        (result && result.winner !== null && rules.teamSize > 1
          ? result.winner === seat?.side
            ? ' duel-win'
            : ' duel-loss'
          : '')
      }
      aria-label="Match status"
    >
      <div className="eyebrow">{rules.name}</div>
      <h2 aria-live="polite">{title}</h2>
      {title === 'Victory' && <VictoryFlourish item={props.victory} />}
      {!result && match.phase !== 'active' && rules.teamSize > 1 && (
        <p>
          {match.mode === 'duo-battle'
            ? 'Eliminate both opponents. When time runs out, the team with more living mass wins.'
            : 'Hold resource zones to reach ' +
              match.territoryTarget +
              ' points. Capture faster alongside a teammate, especially with an active Energy Shield.'}
        </p>
      )}
      {!result && match.survival && match.phase !== 'active' && (
        <p>One life. Outlast the field as the safe zone closes. Every spawn has equal supplies.</p>
      )}
      {result ? (
        <>
          <p>
            {
              {
                elimination: match.survival
                  ? result.winner === null
                    ? 'The final survivors fell on the same tick.'
                    : 'Last survivor standing'
                  : 'Last side standing',
                'score-limit': 'Territory score reached',
                'time-limit': 'Time limit reached',
                forfeit: 'Decided by forfeit',
                abandoned: 'Match ended without a winner',
                'server-failure': 'The host closed this match',
              }[result.reason]
            }
          </p>
          {result.teamScores && (
            <p>
              {result.teamScores
                .map((s) => 'Team ' + s.side + ' · ' + s.points + ' pts')
                .join(' / ')}
            </p>
          )}
          {props.playAgain && (
            <button className="enter-sandbox" onClick={props.playAgain}>
              Play Again
            </button>
          )}
          <dl>
            {result.standings.map((row) => (
              <div key={row.owner}>
                <dt>
                  {row.place !== undefined && '#' + row.place + ' · '}
                  {row.name}
                  {rules.teamSize > 1 && ' · Team ' + row.side}
                </dt>
                <dd>
                  {match.survival
                    ? ((row.exit &&
                        {
                          zone: 'Lost to the storm',
                          absorbed: 'Absorbed',
                          left: 'Left match',
                          'grace-expired': 'Disconnected',
                        }[row.exit]) ??
                        (result.winner === row.side ? 'Last survivor' : 'Survived')) +
                      ' · ' +
                      row.defeated +
                      ' KOs'
                    : row.forfeited
                      ? 'Forfeit'
                      : row.mass + ' mass'}
                </dd>
              </div>
            ))}
          </dl>
        </>
      ) : match.phase === 'active' && match.survival ? (
        <div aria-label="Survival spectator feed">
          <p>Spectating · {match.survival.remaining} remaining</p>
          <small>Delayed eliminations</small>
          <ol>
            {match.spectatorRecap?.map((r, i) => (
              <li key={i}>
                #{r.place} · {r.name}
              </li>
            ))}
          </ol>
        </div>
      ) : match.phase === 'active' ? (
        <p>
          {match.mode === 'team-wars'
            ? 'Next respawn wave' +
              (props.waveSeconds === undefined ? '' : ' · ' + props.waveSeconds + 's')
            : 'The remaining players are still competing.'}
        </p>
      ) : (
        <>
          <p>
            {match.phase === 'waiting'
              ? match.seats.filter((s) => s.connected).length +
                ' of ' +
                (match.requiredPlayers ?? rules.minPlayers) +
                ' players connected'
              : match.seats.filter((s) => s.ready).length + ' of ' + match.seats.length + ' ready'}
          </p>
          {rules.teamSize > 1 && (
            <ul className="team-lineup" aria-label="Team lineup">
              {match.seats.map((s) => (
                <li key={s.owner}>
                  <span style={{ color: teamColor(s.side) }}>Team {s.side}</span>
                  <strong>{s.name}</strong>
                  {s.owner === owner ? 'You' : (s.tier ?? '')}
                </li>
              ))}
            </ul>
          )}
          {!match.queueConfirmed &&
            (match.phase === 'ready' || match.phase === 'countdown') &&
            seat && (
              <button className="enter-sandbox" onClick={() => confirm(!seat.ready)}>
                {seat.ready ? 'Withdraw readiness' : 'Ready to play'}
              </button>
            )}
        </>
      )}
      <button className="practice-entry" onClick={exit}>
        Return to lobby
      </button>
    </section>
  )
}

function DuelPanel({ match, owner, seconds, confirm, exit, playAgain, victory }: PanelProps) {
  const own = match.seats.find((s) => s.owner === owner)
  const result = match.result,
    last = match.rounds.at(-1)
  const transition = match.phase === 'round-complete' && !result
  const winner = result ? result.winner : last?.winner
  const cancelled = result?.reason === 'abandoned' || result?.reason === 'server-failure'
  const outcome = cancelled
    ? 'cancelled'
    : winner == null
      ? 'draw'
      : winner === own?.side
        ? 'win'
        : 'loss'
  const finalTitle = { win: 'Victory', loss: 'Defeat', draw: 'Draw', cancelled: 'Match cancelled' }[
    outcome
  ]
  let title = 'Waiting for players'
  if (result) title = finalTitle
  else if (transition)
    title = { win: 'Round won', loss: 'Round lost', draw: 'Round drawn', cancelled: 'Round ended' }[
      outcome
    ]
  else if (match.phase === 'ready') title = 'Meet your opponent'
  else if (match.phase === 'countdown') title = 'Starting in ' + seconds
  else if (match.phase === 'active') title = 'Round ending'
  const ready =
    !match.queueConfirmed &&
    (match.phase === 'ready' || (match.phase === 'countdown' && match.round === 1))
  return (
    <section
      key={match.round + '/' + (result ? 'result' : match.phase)}
      className={
        'duel-panel death-panel hud-panel ' + (result || transition ? 'duel-' + outcome : '')
      }
      aria-label="Match status"
    >
      <header>
        <div className="eyebrow">
          {match.mode === 'ranked-duel' && !match.queueConfirmed
            ? 'Unrated Duel'
            : gameModes[match.mode].name}{' '}
          · {result ? 'Final result' : 'Round ' + match.round + ' of ' + match.maxRounds}
        </div>
        <h2 aria-live="polite">{title}</h2>
        {result && outcome === 'win' && <VictoryFlourish item={victory} />}
      </header>
      <ul className="duel-roster" aria-label="Duel competitors">
        {match.seats.map((s) => (
          <li key={s.owner}>
            <span className="duel-rank">
              <Icon name={s.bot ? 'scope' : 'rank'} size={17} />
              {s.bot
                ? 'AI opponent'
                : (s.tier ?? duelRank(s.rating)) + (s.rating === null ? '' : ' · ' + s.rating)}
            </span>
            <strong>{s.name}</strong>
            <span>
              {result?.standings.find((row) => row.owner === s.owner)?.forfeited
                ? 'Forfeit'
                : s.owner === owner
                  ? 'You'
                  : 'Opponent'}
            </span>
            <b aria-label={s.name + ' round wins'}>{s.wins}</b>
          </li>
        ))}
      </ul>
      {result ? (
        <>
          <p>
            {result.reason === 'forfeit'
              ? result.departure === 'grace-expired'
                ? 'Forfeit · Reconnect time exhausted'
                : 'Forfeit · ' +
                  (result.standings.find((s) => s.forfeited)?.name ?? 'Player') +
                  ' left'
              : result.reason === 'server-failure'
                ? 'Host interrupted · Unrated'
                : result.reason === 'abandoned'
                  ? 'The match did not start.'
                  : result.winner === null
                    ? 'Equal round wins after three rounds.'
                    : 'Series decided by round wins.'}
          </p>
          {result.rounds.length > 0 && (
            <ol className="duel-rounds" aria-label="Round results">
              {result.rounds.map((r) => (
                <li key={r.round}>
                  Round {r.round}
                  <span>
                    {r.winner === null
                      ? 'Draw'
                      : match.seats.find((s) => s.side === r.winner)?.name}{' '}
                    · {r.reason === 'time-limit' ? 'Time limit' : 'Absorption'}
                  </span>
                </li>
              ))}
            </ol>
          )}
          {playAgain && (
            <button className="enter-sandbox" onClick={playAgain}>
              Play Again
            </button>
          )}
        </>
      ) : transition ? (
        <p>
          {last?.reason === 'time-limit'
            ? 'Time limit'
            : outcome === 'loss'
              ? 'All your cells were absorbed'
              : outcome === 'draw'
                ? 'Both players were eliminated'
                : 'All enemy cells absorbed'}{' '}
          · Next round in {seconds}s
        </p>
      ) : match.phase === 'waiting' ? (
        <p>Waiting for the second player to join.</p>
      ) : (
        <p>
          {ready
            ? match.seats.filter((s) => s.ready).length + ' of 2 ready'
            : match.round === 1
              ? 'Seats confirmed'
              : 'Sides switched'}{' '}
          · {match.rated ? 'Rated duel' : 'Unrated duel'}
        </p>
      )}
      {!result && ready && own && (
        <button className="enter-sandbox" onClick={() => confirm(!own.ready)}>
          {own.ready ? 'Withdraw readiness' : 'Ready to play'}
        </button>
      )}
      <button className="practice-entry" onClick={exit}>
        Return to lobby
      </button>
    </section>
  )
}
