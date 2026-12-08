import { useState } from 'react'
import type { FieldEntry, PlayerCard, SocialList } from '@mutant-io/shared'
import { field } from '../../network/social'
import type { Perform } from './Account'
export function Contacts({
  state,
  perform,
  view,
  join,
  inArena,
  self,
}: {
  state: SocialList
  perform: Perform
  view: (name: string) => void
  join: (entry: FieldEntry) => void
  inArena: boolean
  self?: string | null
}) {
  const [query, setQuery] = useState('')
  const [results, search] = useState<PlayerCard[] | null>(null),
    [selection, choose] = useState('')
  const action = (command: string, name: string, reason?: string) =>
    void perform(async () => {
      await field('friend/' + command, { username: name, reason })
      if (command === 'block' || command === 'remove') {
        choose('')
        search(null)
      }
    }, 'Contacts updated.')
  const player = (p: PlayerCard) => (
    <button className="player-name" onClick={() => view(p.username!)}>
      {p.label} <small>@{p.username}</small>
    </button>
  )
  return (
    <section className="social-section">
      <h3>Friends</h3>
      <form
        className="field-search"
        onSubmit={(e) => {
          e.preventDefault()
          const q = String(new FormData(e.currentTarget).get('q'))
            .trim()
            .replace(/^@/, '')
            .toLowerCase()
          setQuery(q)
          void perform(async () =>
            search(await field<PlayerCard[]>('search?q=' + encodeURIComponent(q))),
          )
        }}
      >
        <label>
          Find players
          <input
            name="q"
            minLength={2}
            maxLength={21}
            required
            autoComplete="off"
            placeholder="username"
          />
        </label>
        <button>Search</button>
      </form>
      {results && (
        <div>
          {results.length === 0 ? (
            <p>
              {query === self
                ? 'That is your own username. Search for a friend’s username to add them.'
                : 'No matching players. Type a full username to find a player with a private profile.'}
            </p>
          ) : (
            results.map((p) => (
              <div className="field-row" key={p.username}>
                {player(p)}
                <button onClick={() => action('request', p.username!)}>Add friend</button>
                <button onClick={() => choose(p.username!)}>Safety</button>
              </div>
            ))
          )}
        </div>
      )}
      {selection && (
        <fieldset>
          <legend>Safety · @{selection}</legend>
          <button onClick={() => action('block', selection)}>Block player</button>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              action('report', selection, String(new FormData(e.currentTarget).get('reason')))
            }}
          >
            <label>
              Report reason
              <select name="reason">
                {['impersonation', 'harassment', 'inappropriate-name', 'cheating'].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <button>Report player</button>
          </form>
        </fieldset>
      )}
      {state.incoming.length > 0 && <h4>Incoming requests</h4>}
      {state.incoming.map((p) => (
        <div className="field-row" key={p.username}>
          {player(p)}
          <button onClick={() => action('accept', p.username!)}>Accept friend</button>
          <button onClick={() => action('reject', p.username!)}>Reject</button>
          <button onClick={() => choose(p.username!)}>Safety</button>
        </div>
      ))}
      {state.outgoing.length > 0 && <h4>Sent requests</h4>}
      {state.outgoing.map((p) => (
        <div className="field-row" key={p.username}>
          {player(p)}
          <button onClick={() => action('cancel', p.username!)}>Cancel request</button>
        </div>
      ))}
      <h4>My friends</h4>
      {!state.friends.length && <p>Search for a public username to add your first friend.</p>}
      {state.friends.map((p) => (
        <div className="field-row" key={p.username}>
          {player(p)}
          <small>{p.presence === 'hidden' ? 'Presence private' : p.presence}</small>
          {p.joinable && !inArena && (
            <button
              onClick={() =>
                void perform(async () =>
                  join(await field<FieldEntry>('arena/join', { username: p.username })),
                )
              }
            >
              Join friend
            </button>
          )}
          {inArena && (
            <button
              onClick={() =>
                void perform(async () => {
                  await field('arena/invite', { username: p.username })
                }, 'Arena invitation sent.')
              }
            >
              Invite to arena
            </button>
          )}
          <button onClick={() => action('remove', p.username!)}>Remove friend</button>
          <button onClick={() => choose(p.username!)}>Safety</button>
        </div>
      ))}
      {state.blocked.length > 0 && <h4>Blocked players</h4>}
      {state.blocked.map((p) => (
        <div className="field-row" key={p.username}>
          {p.label}
          <button onClick={() => action('unblock', p.username!)}>Unblock</button>
        </div>
      ))}
    </section>
  )
}
export function Inbox({
  state,
  perform,
  join,
}: {
  state: SocialList
  perform: Perform
  join: (entry: FieldEntry) => void
}) {
  const labels: Record<string, string> = {
    'friend-request': 'sent a friend request',
    'friend-accepted': 'accepted your friend request',
    'party-invite': 'invited you to a party',
    'clan-invite': 'invited you to a clan',
    'arena-invite': 'invited you to a private arena',
    'clan-logo-banned':
      'Moderators removed your clan’s custom logo. The arena shows its name again.',
  }
  return (
    <section className="social-section">
      <h3>Notifications</h3>
      {!state.notices.length ? (
        <p>No notifications yet.</p>
      ) : (
        <>
          {state.notices.some((n) => !n.seen) && (
            <button
              onClick={() =>
                void perform(async () => {
                  await field('notices/read', {})
                })
              }
            >
              Mark all as read
            </button>
          )}
          {state.notices.map((n) => (
            <div className="field-row" key={n.id}>
              <span>
                {n.seen ? '' : '• '}
                {n.actor ? '@' + n.actor + ' ' : ''}
                {labels[n.kind] ?? n.kind}
              </span>
              {n.kind === 'arena-invite' && (
                <button
                  onClick={() =>
                    void perform(async () =>
                      join(await field<FieldEntry>('arena/join', { username: n.actor })),
                    )
                  }
                >
                  Join invitation
                </button>
              )}
            </div>
          ))}
        </>
      )}
    </section>
  )
}
