import { gameModes, type CompetitiveMode } from '@mutant-io/game-config'
import type { DirectoryView, LobbyAccount, QueueMode } from '@mutant-io/shared'
import { Icon, type IconName } from './Icons'

const cards = [
  ['endless', 'endless', 'Casual · Infinite survival'],
  ['ranked-duel', 'duel', '1v1 · Competitive'],
  ['duo-battle', 'people', '2v2 · Team combat'],
  ['ranked-survival', 'trophy', 'Last survivor wins'],
  ['team-wars', 'flag', 'Capture territory'],
  ['practice', 'scope', 'Train against AI'],
] as const satisfies readonly (readonly [string, IconName, string])[]

export function ModeSelection({
  directory,
  account,
  busy,
  quick,
  ranked,
  preview,
  sandbox,
}: {
  directory: DirectoryView | null | undefined
  account: LobbyAccount | null
  busy: boolean
  quick: () => void
  ranked: (mode: QueueMode) => void
  preview: (mode: CompetitiveMode) => void
  sandbox: () => void
}) {
  const queues = {
    'ranked-duel': directory?.rankedQueue,
    'duo-battle': directory?.duoQueue,
    'ranked-survival': directory?.survivalQueue,
  }
  function entry(id: (typeof cards)[number][0]) {
    if (id === 'endless') return { play: quick }
    if (id === 'practice')
      return directory?.competitiveModes?.includes('practice-duel')
        ? { play: () => preview('practice-duel'), status: 'Practice Duel' }
        : { play: sandbox, status: 'Local sandbox' }
    if (id !== 'team-wars' && queues[id])
      return {
        play: () => ranked(id),
        status: account?.duel
          ? id === 'ranked-duel'
            ? account.duel.rank + ' · ' + account.duel.rating
            : 'Ranked queue'
          : account
            ? 'Sign in to compete'
            : 'Verified account required',
      }
    if (id !== 'ranked-duel' && directory?.competitiveModes?.includes(id))
      return { play: () => preview(id), status: 'Unrated preview' }
    return {
      status:
        directory === null
          ? 'Server unavailable'
          : directory === undefined
            ? 'Checking availability…'
            : 'Coming Soon',
    }
  }
  return (
    <section aria-labelledby="select-mode">
      <div className="mode-heading">
        <h2 id="select-mode">Select game mode</h2>
        <span className="lobby-population" role="status">
          {directory
            ? directory.humans +
              (directory.humans === 1 ? ' human · ' : ' humans · ') +
              directory.bots +
              ' AI online'
            : directory === null
              ? 'Population unavailable'
              : 'Checking population…'}
        </span>
      </div>
      <div className="mode-grid">
        {cards.map(([id, icon, description]) => {
          const { play, status } = entry(id)
          const name = id === 'practice' ? 'Practice' : gameModes[id].name
          return (
            <button
              key={id}
              className="mode-card"
              data-mode={id}
              disabled={!play || busy}
              aria-label={name}
              aria-describedby={'desc-' + id}
              onClick={play}
            >
              <Icon name={icon} size={22} />
              <strong>{name}</strong>
              <span id={'desc-' + id} className="mode-detail">
                {description}
                {status && <small>{status}</small>}
              </span>
            </button>
          )
        })}
      </div>
    </section>
  )
}
