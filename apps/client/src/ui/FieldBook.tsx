import { useCallback, useEffect, useRef, useState } from 'react'
import type { FieldEntry, SocialMe } from '@mutant-io/shared'
import { field, openSocial, type FieldState } from '../network/social'
import { FieldDialog } from './FieldDialog'
import { Account, type Perform } from './social/Account'
import { Profile, History } from './social/Profile'
import { Contacts, Inbox } from './social/Contacts'
import { GroupsPanel } from './social/Groups'
import { Spectate } from './social/Spectate'
import './social/field-book.css'
export type FieldSection =
  | 'Profile'
  | 'Friends'
  | 'Party'
  | 'History'
  | 'Clans'
  | 'Inbox'
  | 'Account'
  | 'Spectate'
export default function FieldBook({
  close,
  join,
  inArena,
  accountLink,
  initialSection,
  rankedHistory,
}: {
  close: () => void
  join: (e: FieldEntry) => void
  initialSection: FieldSection | 'Register'
  rankedHistory: () => void
  inArena: boolean
  accountLink: { kind: string; token: string } | null
}) {
  const initialName = new URLSearchParams(location.search).get('profile') ?? ''
  const [name, view] = useState(initialName),
    [link, setLink] = useState(accountLink),
    [tab, select] = useState<FieldSection>(
      accountLink || initialSection === 'Register' ? 'Account' : initialSection,
    )
  const [me, identify] = useState<SocialMe | null>(null),
    [state, update] = useState<FieldState | null>(null),
    [error, fail] = useState(''),
    [message, tell] = useState(''),
    [busy, wait] = useState(false),
    [revision, revise] = useState(0)
  const alive = useRef(true),
    locked = useRef(false),
    sequence = useRef(0)
  const refresh = useCallback(async (withMe: boolean) => {
    const seq = ++sequence.current
    const [who, data] = await Promise.all([
      withMe ? field<SocialMe>('me') : null,
      field<FieldState>('state'),
    ])
    if (alive.current && seq === sequence.current) {
      if (who) identify(who)
      update(data)
    }
  }, [])
  useEffect(() => {
    alive.current = true
    const c = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function poll(first: boolean) {
      try {
        if (first) await openSocial()
        if (!c.signal.aborted && !locked.current) await refresh(first)
      } catch (e) {
        if (!c.signal.aborted) fail((e as Error).message)
      }
      if (!c.signal.aborted) timer = setTimeout(() => void poll(false), 4000)
    }
    void poll(true)
    return () => {
      alive.current = false
      c.abort()
      clearTimeout(timer)
    }
  }, [refresh])
  const perform: Perform = async (work, success = '') => {
    if (locked.current) return
    locked.current = true
    wait(true)
    fail('')
    tell('')
    try {
      await work()
      await refresh(!me || tab === 'Account' || tab === 'Profile')
      if (alive.current) {
        revise((n) => n + 1)
        tell(success)
      }
    } catch (e) {
      if (alive.current) fail((e as Error).message)
    } finally {
      locked.current = false
      if (alive.current) wait(false)
    }
  }
  const entered = useRef('')
  useEffect(() => {
    if (!inArena && state?.entry && entered.current !== state.entry.ticket) {
      entered.current = state.entry.ticket
      join(state.entry)
    }
  }, [inArena, state, join])
  const profile = (username: string) => {
    view(username)
    select('Profile')
    fail('')
    tell('')
  }
  const tabs: FieldSection[] = [
    'Profile',
    'Friends',
    'Party',
    'History',
    'Clans',
    'Inbox',
    'Account',
    ...(!inArena ? ['Spectate' as const] : []),
  ]
  return (
    <FieldDialog title="Field network" close={close}>
      <div className="field-book">
        <nav aria-label="Field network sections">
          {tabs.map((t) => (
            <button
              key={t}
              aria-current={tab === t ? 'page' : undefined}
              onClick={() => {
                select(t)
                fail('')
                tell('')
              }}
            >
              {t}
              {t === 'Inbox' && state?.notices.some((n) => !n.seen) ? ' •' : ''}
            </button>
          ))}
        </nav>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        {busy && !message && <p role="status">Updating field network…</p>}
        {message && (
          <p className="field-success" role="status">
            {message}
          </p>
        )}
        {!me || !state ? (
          <>
            {!error ? (
              <p>Opening field network…</p>
            ) : (
              <button
                onClick={() =>
                  void perform(async () => {
                    await openSocial()
                  })
                }
              >
                Retry connection
              </button>
            )}
          </>
        ) : (
          <fieldset className="field-content" disabled={busy} aria-busy={busy}>
            {tab === 'Profile' ? (
              <Profile
                name={name}
                me={me}
                revision={revision}
                perform={perform}
                own={() => profile('')}
              />
            ) : tab === 'Friends' ? (
              <Contacts
                state={state}
                perform={perform}
                view={profile}
                join={join}
                inArena={inArena}
              />
            ) : tab === 'Clans' && !me.clans ? (
              <section className="social-section">
                <h3>Clans</h3>
                <p>Coming Soon · Clans are disabled on this server.</p>
              </section>
            ) : tab === 'Party' || tab === 'Clans' ? (
              <GroupsPanel
                key={tab}
                kind={tab === 'Party' ? 'party' : 'clan'}
                me={me}
                state={state}
                join={join}
                perform={perform}
              />
            ) : tab === 'History' ? (
              <>
                {!inArena && <button onClick={rankedHistory}>Ranked Duel history</button>}
                <History />
              </>
            ) : tab === 'Account' ? (
              <Account
                me={me}
                perform={perform}
                link={link}
                initialMode={initialSection === 'Register' ? 'register' : 'login'}
                consumed={() => setLink(null)}
              />
            ) : tab === 'Inbox' ? (
              <Inbox state={state} perform={perform} join={join} />
            ) : (
              <Spectate />
            )}
          </fieldset>
        )}
      </div>
    </FieldDialog>
  )
}
