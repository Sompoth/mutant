import { useState } from 'react'
import { cosmeticsById, gameModes, type GameMode } from '@mutant-io/game-config'
import type {
  LobbyOverview,
  PlayerSeasonView,
  SeasonRewardView,
  SeasonArchive,
} from '@mutant-io/shared'
import { accountAction, readSeasonArchive } from '../network/account'
import { SeasonClock } from './SeasonClock'
import { Icon } from './Icons'

export function SeasonRewards({
  view,
  kind,
  busy,
  claim,
}: {
  view: PlayerSeasonView
  kind?: SeasonRewardView['kind']
  busy: boolean
  claim: (s: string, key: string) => void
}) {
  return (
    <ul className="season-rewards">
      {view.rewards
        .filter((r) => (kind ? r.kind === kind : r.kind !== 'weekly' || r.eligible))
        .map((r) => (
          <li key={r.key}>
            <div>
              <strong>{r.name}</strong>
              <small>
                {r.progress} / {r.target}
                {r.xp ? ' · ' + r.xp + ' XP' : ''}
                {r.coins ? ' · ' + r.coins + ' coins' : ''}
              </small>
            </div>
            <button disabled={busy || !r.eligible} onClick={() => claim(view.season.id, r.key)}>
              {r.claimed ? 'Claimed' : r.eligible ? 'Claim reward' : 'In progress'}
            </button>
          </li>
        ))}
    </ul>
  )
}
export function SeasonDetails({
  account,
  refresh,
  openRanked,
}: {
  account: LobbyOverview | null
  refresh: () => void
  openRanked: () => void
}) {
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState('')
  const [archive, setArchive] = useState<SeasonArchive | null>(null)
  async function history() {
    setBusy(true)
    try {
      const page = await readSeasonArchive(archive?.next ?? undefined)
      setArchive({ rows: [...(archive?.rows ?? []), ...page.rows], next: page.next })
      setMessage('')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to open the season archive.')
    } finally {
      setBusy(false)
    }
  }
  const seasons = account?.seasons
  if (!seasons) return <p>Season information is unavailable.</p>
  const { active, current, upcoming, previous, accountLevel } = seasons
  async function claim(id: string, key: string) {
    if (busy) return
    setBusy(true)
    try {
      await accountAction('claim-season', { season: id, reward: key })
      setMessage('Reward recorded.')
      refresh()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to claim this reward.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="progress-detail season-detail">
      <header className="season-title">
        <Icon name="rank" size={26} />
        <h3>{active?.name ?? 'Season break'}</h3>
      </header>
      {active && (
        <>
          <p>
            {active.theme} · <SeasonClock endsAt={active.endsAt} serverTime={seasons.serverTime} />
          </p>
          <p>{active.description}</p>
        </>
      )}
      <section className="season-upcoming">
        <h4>Upcoming season</h4>
        {upcoming ? (
          <p>
            {upcoming.name} · {new Date(upcoming.startsAt).toUTCString()}
          </p>
        ) : (
          <p>The next season has not been announced.</p>
        )}
      </section>
      <div className="season-readings">
        {account?.progress && accountLevel && (
          <section aria-label="Account progression">
            <h4>Permanent progression</h4>
            <p>
              Level {accountLevel.level} · {account.progress.xp} account XP
            </p>
            <progress
              aria-label="Next account level"
              value={account.progress.xp - accountLevel.floor}
              max={accountLevel.next - accountLevel.floor}
            />
            <small>
              Level {accountLevel.level + 1} at {accountLevel.next} XP
            </small>
          </section>
        )}
        {current && (
          <section aria-label="Season progression">
            <h4>{current.xp} seasonal XP</h4>
            {current.nextMilestone ? (
              <>
                <progress
                  aria-label="Next season milestone"
                  max={current.nextMilestone.xp}
                  value={current.xp}
                />
                <small>
                  {current.nextMilestone.name} at {current.nextMilestone.xp} XP
                </small>
              </>
            ) : (
              <p>All season milestones reached.</p>
            )}
            <p>
              {current.passXp} Battle Pass XP · {current.passTier}{' '}
              {current.passTier === 1 ? 'tier' : 'tiers'} completed
            </p>
          </section>
        )}
      </div>
      {current && (
        <section>
          <h4>Season rewards</h4>
          <SeasonRewards view={current} busy={busy} claim={(s, k) => void claim(s, k)} />
        </section>
      )}
      {seasons.claimableSeasons.map((view) => (
        <section key={view.season.id}>
          <h4>{view.season.name} rewards</h4>
          <p>Claim through {new Date(view.season.claimUntil).toUTCString()}.</p>
          <SeasonRewards view={view} busy={busy} claim={(s, k) => void claim(s, k)} />
        </section>
      ))}
      {message && <p role="status">{message}</p>}
      <button className="practice-entry" onClick={openRanked}>
        Ranked standings
      </button>
      {previous && (
        <p>
          Previous season · {previous.name} · {previous.status}
        </p>
      )}
      {account?.progress && previous && (
        <section aria-label="Season archive">
          <h4>Season archive</h4>
          {archive?.rows.map((r) => (
            <div key={r.season.id}>
              <strong>{r.season.name}</strong>
              <p>
                {r.xp} seasonal XP · {r.passXp} Battle Pass XP
              </p>
              <small>
                Battle Pass tier {r.passTier} · {r.passClaims}{' '}
                {r.passClaims === 1 ? 'reward' : 'rewards'} claimed
                {r.premium ? ' · Premium' : ''}
              </small>
              {r.rankings.map((v) => (
                <small key={v.mode}>
                  {gameModes[v.mode as GameMode]?.name ?? v.mode} · {v.rating} rating · {v.wins}W /{' '}
                  {v.losses}L / {v.draws}D
                  {v.reward && (
                    <span className="archive-reward">
                      Season reward · {v.reward.tier} · {v.reward.coins} coins
                      {v.reward.item
                        ? ' · ' + (cosmeticsById.get(v.reward.item)?.name ?? v.reward.item)
                        : ''}{' '}
                      · {v.reward.matches} qualifying matches against {v.reward.opponents} opponents
                    </span>
                  )}
                </small>
              ))}
            </div>
          ))}
          {archive && !archive.rows.length && <p>No completed seasons played.</p>}
          {(!archive || archive.next) && (
            <button className="practice-entry" disabled={busy} onClick={() => void history()}>
              {archive ? 'Older seasons' : 'View season archive'}
            </button>
          )}
        </section>
      )}
    </div>
  )
}
