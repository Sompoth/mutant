import { useCallback, useEffect, useState } from 'react'
import type { AdminAuditRow, AdminUser } from '@mutant-io/shared'
import { get, post, when } from './api'

export function Admins({ me }: { me: string }) {
  const [admins, setAdmins] = useState<AdminUser[] | null>(null)
  const [email, setEmail] = useState('')
  const [message, setMessage] = useState('')
  const load = useCallback(() => {
    get<AdminUser[]>('admins').then(setAdmins, (e: Error) => setMessage(e.message))
  }, [])
  useEffect(load, [load])
  return (
    <section aria-label="Admins">
      <p className="note">
        An admin signs in to the game with this email (Google or a verified email account), then
        opens this page. Admins set in the server configuration cannot be removed here.
      </p>
      <form
        className="filters"
        onSubmit={async (e) => {
          e.preventDefault()
          if (!window.confirm('Give ' + email + ' full admin access?')) return
          setMessage('')
          try {
            await post('admins/add', { email })
            setEmail('')
            load()
          } catch (error) {
            setMessage(error instanceof Error ? error.message : 'Failed.')
          }
        }}
      >
        <label>
          Add admin by email
          <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <button>Add admin</button>
      </form>
      {message && <p role="alert">{message}</p>}
      {admins && (
        <table>
          <thead>
            <tr>
              <th>Email</th>
              <th>Added</th>
              <th>Access</th>
            </tr>
          </thead>
          <tbody>
            {admins.map((a) => (
              <tr key={a.email}>
                <td>
                  {a.email}
                  {a.email === me && ' (you)'}
                </td>
                <td>{a.locked ? 'Server configuration' : when(a.addedAt)}</td>
                <td>
                  {a.locked ? (
                    'Permanent'
                  ) : (
                    <button
                      className="danger"
                      onClick={async () => {
                        if (!window.confirm('Remove admin access for ' + a.email + '?')) return
                        try {
                          await post('admins/remove', { email: a.email })
                          load()
                        } catch (error) {
                          setMessage(error instanceof Error ? error.message : 'Failed.')
                        }
                      }}
                    >
                      Remove
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}

export function Audit() {
  const [rows, setRows] = useState<AdminAuditRow[]>([])
  const [more, setMore] = useState(true)
  const [error, setError] = useState('')
  const page = useCallback(async (before?: string) => {
    try {
      const next = await get<AdminAuditRow[]>('audit' + (before ? '?before=' + before : ''))
      setRows((r) => (before ? [...r, ...next] : next))
      setMore(next.length === 100)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Audit log unavailable.')
    }
  }, [])
  useEffect(() => void page(), [page])
  return (
    <section aria-label="Audit log">
      <p className="note">Every change made in this portal. Entries cannot be edited or deleted.</p>
      {error && <p role="alert">{error}</p>}
      <table>
        <thead>
          <tr>
            <th>When</th>
            <th>Admin</th>
            <th>Action</th>
            <th>Target</th>
            <th>Detail</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>{when(r.at)}</td>
              <td>{r.actorEmail}</td>
              <td>{r.action}</td>
              <td>{r.target ? <code>{r.target}</code> : '—'}</td>
              <td>
                {r.detail && Object.keys(r.detail as object).length ? (
                  <code>{JSON.stringify(r.detail)}</code>
                ) : (
                  '—'
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && !error && <p className="empty">No admin actions yet.</p>}
      {more && rows.length > 0 && (
        <button onClick={() => void page(rows.at(-1)!.id)}>Older entries</button>
      )}
    </section>
  )
}
