import { type ReactNode, useCallback, useEffect, useState } from 'react'
import type { AdminPlayerDetail, AdminPlayerRow, AdminReport } from '@mutant-io/shared'
import { get, money, post, when } from './api'

function Status({ row }: { row: AdminPlayerRow }) {
  if (row.closed) return <span className="badge muted">Closed</span>
  if (row.restricted) return <span className="badge warn">Restricted</span>
  return row.email ? (
    <span className="badge">Registered</span>
  ) : (
    <span className="badge muted">Guest</span>
  )
}

/** A change that needs a written reason. Asks before sending. */
function ReasonForm({
  label,
  confirm,
  submit,
  children,
}: {
  label: string
  confirm: string
  submit: (reason: string) => Promise<unknown>
  children?: ReactNode
}) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  return (
    <form
      className="action"
      onSubmit={async (e) => {
        e.preventDefault()
        if (!window.confirm(confirm)) return
        setBusy(true)
        setMessage('')
        try {
          await submit(reason)
          setReason('')
          setMessage('Done. Recorded in the audit log.')
        } catch (error) {
          setMessage(error instanceof Error ? error.message : 'Failed.')
        } finally {
          setBusy(false)
        }
      }}
    >
      {children}
      <label>
        Reason
        <input
          required
          maxLength={100}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Visible in the audit log"
        />
      </label>
      <button disabled={busy}>{busy ? 'Working…' : label}</button>
      {message && <p role="status">{message}</p>}
    </form>
  )
}

function PlayerDetail({ id, back }: { id: string; back: () => void }) {
  const [player, setPlayer] = useState<AdminPlayerDetail | null>(null)
  const [error, setError] = useState('')
  const [currency, setCurrency] = useState<'coins' | 'crystals'>('coins')
  const [amount, setAmount] = useState('')
  const [supportCase, setSupportCase] = useState('')
  const load = useCallback(() => {
    get<AdminPlayerDetail>('player?id=' + id).then(setPlayer, (e: Error) => setError(e.message))
  }, [id])
  useEffect(load, [load])
  if (error) return <p role="alert">{error}</p>
  if (!player) return <p role="status">Loading player…</p>
  const p = player
  return (
    <section aria-label="Player detail">
      <button className="link" onClick={back}>
        ← Back to search
      </button>
      <header className="detail-head">
        <h2>{p.username ?? p.label ?? 'Guest player'}</h2>
        <Status row={p} />
      </header>
      <dl className="facts">
        <dt>Account</dt>
        <dd>
          <code>{p.account}</code>
        </dd>
        <dt>Email</dt>
        <dd>
          {p.email ?? '—'}
          {p.google && ' (Google)'}
        </dd>
        <dt>Joined</dt>
        <dd>{when(p.createdAt)}</dd>
        <dt>Balances</dt>
        <dd>
          {p.coins.toLocaleString()} coins · {p.crystals.toLocaleString()} crystals
        </dd>
        <dt>Profile</dt>
        <dd>
          {p.visibility ?? 'private'} · {p.sessions} active session{p.sessions === 1 ? '' : 's'}
        </dd>
        <dt>Analytics</dt>
        <dd>{p.cohort === 'internal' ? 'Internal test account' : 'Player'}</dd>
      </dl>

      <div className="actions">
        <ReasonForm
          label="Adjust balance"
          confirm={`Change ${currency} by ${amount}?`}
          submit={(reason) =>
            post('player/adjust', {
              account: p.account,
              currency,
              amount: Number(amount),
              reason,
              ...(currency === 'crystals' && supportCase.trim()
                ? { case: supportCase.trim() }
                : {}),
            }).then(load)
          }
        >
          <label>
            Currency
            <select
              value={currency}
              onChange={(e) => setCurrency(e.target.value as typeof currency)}
            >
              <option value="coins">Coins</option>
              <option value="crystals">Crystals (payment owners)</option>
            </select>
          </label>
          <label>
            Amount (negative to remove)
            <input
              required
              type="number"
              step={1}
              min={currency === 'coins' ? -10000 : -100000}
              max={currency === 'coins' ? 10000 : 5000}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          {currency === 'crystals' && (
            <>
              <label>
                Payment support case ID (required to add crystals)
                <input value={supportCase} onChange={(e) => setSupportCase(e.target.value)} />
              </label>
              <small className="note">
                Crystals are bought with money. Only payment owners change them, with a recent
                sign-in, and additions must belong to a support case.
              </small>
            </>
          )}
        </ReasonForm>
        <ReasonForm
          label={p.restricted ? 'Lift restriction' : 'Restrict player'}
          confirm={
            p.restricted
              ? 'Lift the restriction on this player?'
              : 'Restrict this player? Their public name and profile are reset and they cannot send invitations.'
          }
          submit={(reason) =>
            post(p.restricted ? 'player/unrestrict' : 'player/restrict', {
              account: p.account,
              reason,
            }).then(load)
          }
        />
        <form
          className="action"
          onSubmit={async (e) => {
            e.preventDefault()
            await post('player/cohort', {
              account: p.account,
              cohort: p.cohort === 'internal' ? 'player' : 'internal',
            }).then(load, (error: Error) => setError(error.message))
          }}
        >
          <p className="note">Internal test accounts are excluded from player analytics.</p>
          <button>
            {p.cohort === 'internal' ? 'Count as a player' : 'Mark as internal test account'}
          </button>
        </form>
      </div>

      <h3>Recent lives</h3>
      <table>
        <thead>
          <tr>
            <th>Ended</th>
            <th>Seconds</th>
            <th>Peak mass</th>
            <th>Rank</th>
            <th>XP</th>
            <th>Coins</th>
          </tr>
        </thead>
        <tbody>
          {p.lives.map((l) => (
            <tr key={l.endedAt}>
              <td>{when(l.endedAt)}</td>
              <td>{l.seconds}</td>
              <td>{l.peak}</td>
              <td>{l.rank ?? '—'}</td>
              <td>{l.xp}</td>
              <td>{l.coins}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!p.lives.length && <p className="empty">No recorded lives.</p>}

      <h3>Shop purchases</h3>
      <table>
        <thead>
          <tr>
            <th>When</th>
            <th>Item</th>
            <th>Price</th>
            <th>Refund</th>
          </tr>
        </thead>
        <tbody>
          {p.purchases.map((x) => (
            <tr key={x.id}>
              <td>{when(x.at)}</td>
              <td>{x.item}</td>
              <td>
                {x.price} {x.currency}
              </td>
              <td>
                {x.refunded ? (
                  'Refunded'
                ) : (
                  <button
                    onClick={async () => {
                      const reason = window.prompt('Reason for refunding ' + x.item + '?')
                      if (!reason) return
                      await post('purchase/refund', { purchase: x.id, reason }).then(
                        load,
                        (e: Error) => setError(e.message),
                      )
                    }}
                  >
                    Refund
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!p.purchases.length && <p className="empty">No shop purchases.</p>}

      <h3>Real-money orders</h3>
      <table>
        <thead>
          <tr>
            <th>Created</th>
            <th>Product</th>
            <th>Amount</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {p.orders.map((o) => (
            <tr key={o.id}>
              <td>{when(o.createdAt)}</td>
              <td>{o.product}</td>
              <td>{money(o.amountMinor, o.currency)}</td>
              <td>
                <a href={'#payments/' + o.id}>{o.status}</a>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!p.orders.length && <p className="empty">No orders.</p>}

      <h3>Balance adjustments</h3>
      <ul className="plain">
        {p.adjustments.map((a) => (
          <li key={a.source}>
            {when(a.at)} · {a.amount > 0 ? '+' : ''}
            {a.amount} {a.currency} · {a.reason}
          </li>
        ))}
      </ul>
      {!p.adjustments.length && <p className="empty">No adjustments.</p>}

      <h3>Reports against this player</h3>
      <ul className="plain">
        {p.reports.map((r) => (
          <li key={r.id}>
            {r.day} · {r.reason} · {r.status}
          </li>
        ))}
      </ul>
      {!p.reports.length && <p className="empty">No reports.</p>}
    </section>
  )
}

export function Players({ open }: { open?: string | undefined }) {
  const [query, setQuery] = useState('')
  const [rows, setRows] = useState<AdminPlayerRow[] | null>(null)
  const [error, setError] = useState('')
  const [selected, select] = useState<string | null>(open ?? null)
  const search = useCallback((term: string) => {
    setError('')
    get<AdminPlayerRow[]>('players?q=' + encodeURIComponent(term)).then(setRows, (e: Error) =>
      setError(e.message),
    )
  }, [])
  useEffect(() => search(''), [search])
  useEffect(() => select(open ?? null), [open])
  if (selected)
    return (
      <PlayerDetail
        id={selected}
        back={() => {
          select(null)
          location.hash = 'players'
        }}
      />
    )
  return (
    <section aria-label="Players">
      <form
        className="filters"
        onSubmit={(e) => {
          e.preventDefault()
          search(query)
        }}
      >
        <label>
          Search by email, username, name or account ID
          <input value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <button>Search</button>
      </form>
      {error && <p role="alert">{error}</p>}
      {!rows ? (
        <p role="status">Loading players…</p>
      ) : rows.length ? (
        <table>
          <thead>
            <tr>
              <th>Player</th>
              <th>Email</th>
              <th>Status</th>
              <th>Coins</th>
              <th>Crystals</th>
              <th>Joined</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.account}>
                <td>
                  <a href={'#players/' + r.account}>
                    {r.username ?? r.label ?? r.account.slice(0, 8)}
                  </a>
                </td>
                <td>{r.email ?? '—'}</td>
                <td>
                  <Status row={r} />
                </td>
                <td>{r.coins.toLocaleString()}</td>
                <td>{r.crystals.toLocaleString()}</td>
                <td>{when(r.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="empty">No players match.</p>
      )}
    </section>
  )
}

export function Reports() {
  const [rows, setRows] = useState<AdminReport[] | null>(null)
  const [error, setError] = useState('')
  const load = useCallback(() => {
    get<AdminReport[]>('reports').then(setRows, (e: Error) => setError(e.message))
  }, [])
  useEffect(load, [load])
  const act = async (id: string, action: 'dismiss' | 'restrict') => {
    if (
      action === 'restrict' &&
      !window.confirm('Restrict this player? Their public profile is reset.')
    )
      return
    setError('')
    await post('report', { id, action }).then(load, (e: Error) => setError(e.message))
  }
  return (
    <section aria-label="Reports">
      {error && <p role="alert">{error}</p>}
      {!rows ? (
        <p role="status">Loading reports…</p>
      ) : rows.length ? (
        <table>
          <thead>
            <tr>
              <th>Day</th>
              <th>Player</th>
              <th>Reason</th>
              <th>Open reports</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{r.day}</td>
                <td>
                  <a href={'#players/' + r.target}>
                    {r.username ?? r.label ?? r.target.slice(0, 8)}
                  </a>
                </td>
                <td>{r.reason}</td>
                <td>{r.open}</td>
                <td className="row-actions">
                  <button onClick={() => void act(r.id, 'dismiss')}>Dismiss</button>
                  <button className="danger" onClick={() => void act(r.id, 'restrict')}>
                    Restrict
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="empty">No open reports.</p>
      )}
    </section>
  )
}
