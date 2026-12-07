import { useEffect, useState, type CSSProperties } from 'react'
import { achievements, cosmeticsById, progressionRules, speciesRules } from '@mutant-io/game-config'
import type { FieldProfile, HistoryPage, HistoryRow, SocialMe } from '@mutant-io/shared'
import { field } from '../../network/social'
import { CosmeticPreview } from '../CosmeticPreview'
import type { Perform } from './Account'
export function Match({ row }: { row: HistoryRow }) {
  return (
    <details className="match-summary">
      <summary>
        <span>
          {row.mode === 'public' ? 'Public arena' : 'Private practice'} · {row.peak} peak
        </span>
        <small>{new Date(row.ended_at).toLocaleString()}</small>
      </summary>
      <p>
        {row.seconds}s survived · {row.humans + row.bots} absorbed ·{' '}
        {row.rank ? 'Rank #' + row.rank : 'Unranked'} · {row.cause ?? 'Outcome unrecorded'}
      </p>
      <p>
        {row.coins} coins · {row.xp} XP
      </p>
      <p>Evolution · {(row.mutations ?? row.species).join(' → ') || 'Protoform'}</p>
      <p>
        Abilities ·{' '}
        {row.abilities
          ? Object.entries(row.abilities)
              .map(([k, v]) => k + ' ×' + v)
              .join(', ') || 'None'
          : row.ability_casts === null
            ? 'Unrecorded'
            : row.ability_casts + ' activations'}
      </p>
      <small>Match {row.id}</small>
    </details>
  )
}
export function History() {
  const [mode, setMode] = useState(''),
    [page, setPage] = useState<HistoryPage | null>(null),
    [cursor, setCursor] = useState(''),
    [error, fail] = useState(''),
    [loading, load] = useState(true)
  useEffect(() => {
    const controller = new AbortController()
    load(true)
    fail('')
    field<HistoryPage>(
      'history?mode=' + mode + (cursor ? '&cursor=' + cursor : ''),
      undefined,
      controller.signal,
    )
      .then((p) =>
        setPage((prev) => ({ ...p, rows: cursor ? [...(prev?.rows ?? []), ...p.rows] : p.rows })),
      )
      .catch((e) => {
        if (!controller.signal.aborted) fail(e.message)
      })
      .finally(() => {
        if (!controller.signal.aborted) load(false)
      })
    return () => controller.abort()
  }, [mode, cursor])
  return (
    <section className="social-section">
      <h3>Match history</h3>
      <label>
        Arena filter
        <select
          value={mode}
          onChange={(e) => {
            setMode(e.target.value)
            setCursor('')
            setPage(null)
          }}
        >
          <option value="">All arenas</option>
          <option value="public">Public arenas</option>
          <option value="private">Private practice</option>
        </select>
      </label>
      {error && <p role="alert">{error}</p>}
      {page?.rows.map((row) => (
        <Match key={row.id} row={row} />
      ))}
      {loading ? (
        <p>Loading matches…</p>
      ) : (
        !page?.rows.length &&
        !error && <p>Completed matches appear here after death or departure.</p>
      )}
      {page?.next && (
        <button disabled={loading} onClick={() => setCursor(page.next!)}>
          Load older matches
        </button>
      )}
    </section>
  )
}
export function Profile({
  me,
  name,
  revision,
  perform,
  own,
}: {
  me: SocialMe
  name: string
  revision: number
  perform: Perform
  own: () => void
}) {
  const [data, setData] = useState<FieldProfile | null>(null),
    [error, fail] = useState(''),
    [editing, edit] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    fail('')
    setData(null)
    field<FieldProfile>(
      'profile' + (name ? '?username=' + encodeURIComponent(name) : ''),
      undefined,
      controller.signal,
    )
      .then(setData)
      .catch((e) => {
        if (!controller.signal.aborted) fail(e.message)
      })
    return () => controller.abort()
  }, [name, revision])
  const self = !name || name === me.username
  const form =
    data?.favorite && Object.hasOwn(speciesRules, data.favorite)
      ? speciesRules[data.favorite as keyof typeof speciesRules].name
      : null
  const skin = data?.equipped.skin ? cosmeticsById.get(data.equipped.skin) : undefined
  const banner = data?.equipped.banner ? cosmeticsById.get(data.equipped.banner) : undefined
  const badge = data?.equipped.badge ? cosmeticsById.get(data.equipped.badge) : undefined
  return (
    <section className="social-section">
      {!self && <button onClick={own}>Back to my profile</button>}
      {error ? (
        <p role="alert">{error}</p>
      ) : !data ? (
        <p>Loading profile…</p>
      ) : (
        <>
          <div
            className={
              'profile-hero avatar-' + data.player.avatar + (banner ? ' profile-banner' : '')
            }
            style={banner ? ({ '--banner': banner.color } as CSSProperties) : undefined}
            title={banner ? banner.name + ' banner' : undefined}
          >
            <i className="field-avatar" role="img" aria-label={data.player.avatar + ' avatar'} />
            <div>
              <h3>{data.player.label}</h3>
              <p>
                {data.player.username ? '@' + data.player.username : 'Unclaimed username'} · Level{' '}
                {data.level}
              </p>
              <small>
                {skin?.name ?? 'Base organism'}
                {badge && (
                  <span className="profile-badge" title={badge.name}>
                    {' · '}
                    {badge.glyph} {badge.name}
                  </span>
                )}
              </small>
              {skin && <CosmeticPreview item={skin} />}
            </div>
          </div>
          {data.competitive && (
            <p className="ranked-profile-summary">
              Ranked Duel · {data.competitive.rank} · {data.competitive.rating} rating ·{' '}
              {data.competitive.season}
            </p>
          )}
          <div className="xp-line">
            <span>Level {data.level}</span>
            <span>{data.xp} lifetime XP</span>
          </div>
          <progress
            aria-label="Experience toward next level"
            max={progressionRules.xpPerLevel}
            value={data.xp % progressionRules.xpPerLevel}
          />
          <dl className="profile-stats">
            {Object.entries({
              Matches: data.stats.lives,
              'Opponents absorbed': data.stats.humans + data.stats.bots,
              'Peak mass': data.stats.peak,
              'Longest survival': data.stats.bestSeconds + 's',
              'Best rank': data.stats.bestRank ? '#' + data.stats.bestRank : '—',
              'Favorite evolution': form ?? '—',
            }).map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
          <h4>Achievements</h4>
          <p>
            {data.achievements
              .map((id) => achievements.find((a) => a.id === id)?.name ?? id)
              .join(' · ') || 'Your first achievement is still ahead.'}
          </p>
          <h4>Recent public matches</h4>
          {data.recent.length ? (
            data.recent.map((row) => <Match row={row} key={row.id} />)
          ) : (
            <p>No completed public matches.</p>
          )}
        </>
      )}
      {self && (
        <>
          <button onClick={() => edit(!editing)}>
            {editing ? 'Close profile editor' : 'Edit profile'}
          </button>
          {me.visibility === 'public' && me.username && (
            <label>
              Public profile link
              <input
                readOnly
                value={location.origin + '/?profile=' + me.username}
                onFocus={(e) => e.target.select()}
              />
            </label>
          )}
          {editing && (
            <form
              key={me.username ?? 'guest'}
              onSubmit={(e) => {
                e.preventDefault()
                const d = new FormData(e.currentTarget)
                void perform(async () => {
                  await field('profile', {
                    username: d.get('username'),
                    label: d.get('label'),
                    avatar: d.get('avatar'),
                    visibility: d.get('visibility'),
                    show_presence: d.has('presence'),
                    accept_requests: d.has('requests'),
                  })
                  edit(false)
                }, 'Profile saved.')
              }}
            >
              <label>
                Username
                <input
                  name="username"
                  readOnly={!!me.username}
                  defaultValue={me.username ?? ''}
                  pattern="[a-z][a-z0-9_]{2,19}"
                  maxLength={20}
                  required
                  autoComplete="off"
                />
              </label>
              <label>
                Display name
                <input name="label" defaultValue={me.label} minLength={3} maxLength={24} required />
              </label>
              <label>
                Avatar
                <select name="avatar" defaultValue={me.avatar}>
                  {['protoform', 'vesicle', 'phage'].map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </label>
              <label>
                Profile visibility
                <select name="visibility" defaultValue={me.visibility}>
                  {['private', 'friends', 'public'].map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </label>
              <label>
                Show presence to friends and groups
                <input type="checkbox" name="presence" defaultChecked={me.show_presence} />
              </label>
              <label>
                Allow player invitations
                <input type="checkbox" name="requests" defaultChecked={me.accept_requests} />
              </label>
              <button className="lobby-primary">Save profile</button>
            </form>
          )}
        </>
      )}
    </section>
  )
}
