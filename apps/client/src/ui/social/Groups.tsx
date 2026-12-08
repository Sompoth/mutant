import { useState } from 'react'
import type { FieldEntry, GroupKind, SocialMe } from '@mutant-io/shared'
import { field, type FieldState } from '../../network/social'
import type { Perform } from './Account'
import { ClanIdentity, ClanMarkPreview } from './ClanIdentity'
export function GroupsPanel({
  kind,
  me,
  state,
  perform,
  join,
}: {
  kind: GroupKind
  me: SocialMe
  state: FieldState
  perform: Perform
  join: (e: FieldEntry) => void
}) {
  const g = state[kind],
    member = g?.members.find((p) => p.username === me.username),
    manager = member?.role === 'leader' || member?.role === 'officer',
    leader = member?.role === 'leader'
  const [results, search] = useState<
    { id: string; name: string; number: number; members: number }[] | null
  >(null)
  const cmd = (action: string, data: Record<string, unknown> = {}, message?: string) =>
    void perform(async () => {
      await field('group/' + action, { kind, ...data })
    }, message ?? 'Group updated.')
  const party = kind === 'party',
    title = party ? 'Party' : 'Clan'
  return (
    <section className="social-section">
      <h3>{g?.name ?? (g ? 'Your party' : title)}</h3>
      {party && (
        <p>Up to four ready players can enter a reserved private practice arena together.</p>
      )}
      {state.offers
        .filter((o) => o.kind === kind && !o.application)
        .map((o) => (
          <div className="field-row" key={o.id}>
            <strong>
              {o.name ?? 'Party invitation'} from @{o.sender}
            </strong>
            <button onClick={() => cmd('accept', { group: o.id })}>Accept invitation</button>
            <button onClick={() => cmd('decline', { group: o.id })}>Decline</button>
          </div>
        ))}
      {!g ? (
        <>
          {party ? (
            <button onClick={() => cmd('create')}>Create party</button>
          ) : (
            <>
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  const d = new FormData(e.currentTarget)
                  cmd('create', { name: d.get('name') || undefined })
                }}
              >
                <label>
                  Clan name (optional)
                  <input name="name" minLength={3} maxLength={24} placeholder="Team <number>" />
                </label>
                <button>Create clan</button>
              </form>
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  const q = String(new FormData(e.currentTarget).get('query'))
                  void perform(async () => search(await field('clans?q=' + encodeURIComponent(q))))
                }}
              >
                <label>
                  Find a clan by name or number
                  <input name="query" minLength={1} maxLength={24} required />
                </label>
                <button>Search clans</button>
              </form>
              {results &&
                (!results.length ? (
                  <p>No matching clans.</p>
                ) : (
                  results.map((c) => (
                    <div className="field-row" key={c.id}>
                      <strong>
                        {c.name} · #{c.number}
                      </strong>
                      <small>{c.members} members</small>
                      <button
                        onClick={() => cmd('apply', { group: c.id }, 'Application submitted.')}
                      >
                        Apply to clan
                      </button>
                    </div>
                  ))
                ))}
            </>
          )}
        </>
      ) : (
        <>
          {g.stats && (
            <p>
              Clan #{g.number} · {g.stats.matches} public matches · {g.stats.absorbed} opponents
              absorbed by current members
            </p>
          )}
          {!party && (
            <p>
              In the arena: <ClanMarkPreview clan={g} />
            </p>
          )}
          {!party && leader && (
            <ClanIdentity clan={g} cmd={cmd} run={(work, message) => void perform(work, message)} />
          )}
          {g.members.map((p) => (
            <div className="field-row" key={p.username}>
              <div>
                <strong>{p.label}</strong>
                <small>
                  @{p.username} · {p.role} ·{' '}
                  {p.presence === 'hidden' ? 'Presence private' : p.presence}
                  {party ? ' · ' + (p.ready ? 'Ready' : 'Preparing') : ''}
                </small>
              </div>
              {p.username !== me.username && manager && p.role !== 'leader' && (
                <>
                  {leader && (
                    <button onClick={() => cmd('transfer', { username: p.username })}>
                      Transfer leadership
                    </button>
                  )}
                  {!party && leader && (
                    <button
                      onClick={() =>
                        cmd(p.role === 'officer' ? 'demote' : 'promote', { username: p.username })
                      }
                    >
                      {p.role === 'officer' ? 'Demote' : 'Make officer'}
                    </button>
                  )}
                  {(leader || p.role === 'member') && (
                    <button onClick={() => cmd('remove', { username: p.username })}>
                      Remove member
                    </button>
                  )}
                </>
              )}
            </div>
          ))}
          {party && (
            <div className="field-switch">
              <button
                aria-pressed={member?.ready ?? false}
                onClick={() => cmd('ready', { ready: !member?.ready })}
              >
                {member?.ready ? 'Mark unready' : 'Mark ready'}
              </button>
              {leader && (
                <button
                  disabled={g.members.length < 2 || !g.members.every((m) => m.ready)}
                  onClick={() => cmd('launch', {}, 'Party seats reserved.')}
                >
                  Reserve party arena
                </button>
              )}
              {state.entry && (
                <button className="lobby-primary" onClick={() => join(state.entry!)}>
                  Enter party arena
                </button>
              )}
            </div>
          )}
          {manager && (
            <>
              <h4>{party ? 'Invite friends' : 'Invite players'}</h4>
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  const input = e.currentTarget.elements.namedItem('username') as HTMLInputElement
                  const username = input.value.trim().replace(/^@/, '').toLowerCase()
                  cmd('invite', { username }, 'Invitation sent.')
                  input.value = ''
                }}
              >
                <label>
                  Invite by username
                  <input
                    name="username"
                    required
                    minLength={3}
                    maxLength={21}
                    autoComplete="off"
                    placeholder="@username"
                  />
                </label>
                <button>Send invitation</button>
              </form>
              <p>
                {party
                  ? 'Parties are for friends: the player must be on your friends list.'
                  : 'Any player who accepts requests can be invited.'}
              </p>
              {state.friends
                .filter((f) => !g.members.some((m) => m.username === f.username))
                .map((f) => (
                  <div className="field-row" key={f.username}>
                    <span>@{f.username}</span>
                    <button
                      onClick={() => cmd('invite', { username: f.username }, 'Invitation sent.')}
                    >
                      Invite to {kind}
                    </button>
                  </div>
                ))}
            </>
          )}
          {g.applications.length > 0 && <h4>Membership applications</h4>}
          {g.applications.map((p) => (
            <div className="field-row" key={p.username}>
              {p.label}
              <button onClick={() => cmd('approve', { username: p.username })}>Approve</button>
              <button onClick={() => cmd('reject', { username: p.username })}>
                Decline request
              </button>
            </div>
          ))}
          <div className="field-switch">
            <button onClick={() => cmd('leave')}>Leave {kind}</button>
            {leader && <button onClick={() => cmd('disband')}>Disband {kind}</button>}
          </div>
        </>
      )}
    </section>
  )
}
