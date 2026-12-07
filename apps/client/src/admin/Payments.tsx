import { useCallback, useEffect, useState } from 'react'
import type { AdminOrderDetail, AdminOrderRow, AdminPaymentsStatus } from '@mutant-io/shared'
import { get, money, post, when } from './api'

const statuses = [
  'all',
  'open',
  'paid',
  'fulfilled',
  'review',
  'failed',
  'expired',
  'refunded',
  'disputed',
  'charged-back',
]

function OrderDetail({ id }: { id: string }) {
  const [order, setOrder] = useState<AdminOrderDetail | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    get<AdminOrderDetail>('order?id=' + id).then(setOrder, (e: Error) => setError(e.message))
  }, [id])
  if (error) return <p role="alert">{error}</p>
  if (!order) return <p role="status">Loading order…</p>
  const o = order
  return (
    <section aria-label="Order detail">
      <a href="#payments">← All orders</a>
      <header className="detail-head">
        <h2>
          {o.product} · {money(o.amountMinor, o.currency)}
        </h2>
        <span className={'badge' + (o.status === 'review' ? ' warn' : '')}>{o.status}</span>
      </header>
      <dl className="facts">
        <dt>Order</dt>
        <dd>
          <code>{o.id}</code>
        </dd>
        <dt>Player</dt>
        <dd>
          <a href={'#players/' + o.account}>{o.account}</a>
        </dd>
        <dt>Mode</dt>
        <dd>{o.mode}</dd>
        <dt>Created</dt>
        <dd>{when(o.createdAt)}</dd>
        <dt>Paid</dt>
        <dd>{when(o.paidAt)}</dd>
        <dt>Fulfilled</dt>
        <dd>{when(o.fulfilledAt)}</dd>
        {o.statusReason && (
          <>
            <dt>Reason</dt>
            <dd>{o.statusReason}</dd>
          </>
        )}
        <dt>Payment intent</dt>
        <dd>{o.paymentIntent ? <code>{o.paymentIntent}</code> : '—'}</dd>
      </dl>
      <p className="note">
        Refunds are issued in the Stripe Dashboard. Stripe then notifies the server, which revokes
        the purchase here.
      </p>
      <h3>Checkout attempts</h3>
      <ul className="plain">
        {o.attempts.map((a) => (
          <li key={a.id}>
            {when(a.createdAt)} · {a.status} {a.session && <code>{a.session}</code>}
          </li>
        ))}
      </ul>
      <h3>Stripe events</h3>
      <table>
        <thead>
          <tr>
            <th>Received</th>
            <th>Type</th>
            <th>State</th>
            <th>Outcome</th>
            <th>Attempts</th>
            <th>Last error</th>
          </tr>
        </thead>
        <tbody>
          {o.events.map((e) => (
            <tr key={e.event}>
              <td>{when(e.receivedAt)}</td>
              <td>{e.type}</td>
              <td>{e.state}</td>
              <td>{e.outcome}</td>
              <td>{e.attempts}</td>
              <td>{e.lastError ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!o.events.length && <p className="empty">No events yet.</p>}
      {(o.refunds.length > 0 || o.disputes.length > 0) && (
        <>
          <h3>Refunds and disputes</h3>
          <ul className="plain">
            {o.refunds.map((r) => (
              <li key={r.refund}>
                Refund {money(r.amountMinor, o.currency)} · {r.status} · {when(r.createdAt)}
              </li>
            ))}
            {o.disputes.map((d) => (
              <li key={d.dispute}>
                Dispute {money(d.amountMinor, o.currency)} · {d.status} · {when(d.createdAt)}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}

export function Payments({ open }: { open?: string | undefined }) {
  const [status, setStatus] = useState<AdminPaymentsStatus | null>(null)
  const [orders, setOrders] = useState<AdminOrderRow[] | null>(null)
  const [filter, setFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [error, setError] = useState('')
  const [result, setResult] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const loadStatus = useCallback(() => {
    get<AdminPaymentsStatus>('payments').then(setStatus, (e: Error) => setError(e.message))
  }, [])
  const loadOrders = useCallback(() => {
    setOrders(null)
    get<AdminOrderRow[]>(
      'orders?status=' + filter + (search.trim() ? '&q=' + encodeURIComponent(search.trim()) : ''),
    ).then(setOrders, (e: Error) => setError(e.message))
    // Search applies with the button.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter])
  useEffect(loadStatus, [loadStatus])
  useEffect(loadOrders, [loadOrders])
  if (open) return <OrderDetail id={open} />

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try {
      setResult(await work())
      loadStatus()
      loadOrders()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section aria-label="Payments">
      {error && <p role="alert">{error}</p>}
      {status && (
        <div className="tiles">
          <div className="tile">
            <span>Payments</span>
            <strong>{status.enabled ? 'On · ' + status.mode : 'Off'}</strong>
            {!status.enabled && <small>Set PAYMENTS_ENABLED on the server to turn on.</small>}
          </div>
          <div className="tile">
            <span>New purchases</span>
            <strong>
              {status.checkoutEnabled === null ? '—' : status.checkoutEnabled ? 'Open' : 'Paused'}
            </strong>
            {status.enabled && (
              <button
                disabled={busy}
                onClick={() => {
                  const next = !status.checkoutEnabled
                  if (
                    window.confirm(
                      next
                        ? 'Open new purchases?'
                        : 'Pause new purchases? Paid orders, refunds and recovery keep working.',
                    )
                  )
                    void run(() => post('payments/checkout', { enabled: next }))
                }}
              >
                {status.checkoutEnabled ? 'Pause purchases' : 'Open purchases'}
              </button>
            )}
          </div>
          <div className="tile">
            <span>Stripe events waiting</span>
            <strong>{status.pendingEvents}</strong>
          </div>
          <div className="tile">
            <span>Orders needing review</span>
            <strong>{status.review}</strong>
          </div>
          <div className="tile">
            <span>Last reconciliation</span>
            <strong>
              {status.lastReconciliation ? when(status.lastReconciliation.finishedAt) : 'Never'}
            </strong>
            {status.lastReconciliation && <small>{status.lastReconciliation.trigger}</small>}
          </div>
        </div>
      )}
      {status?.enabled && (
        <div className="row-actions">
          <button
            disabled={busy}
            onClick={() => void run(() => post('payments/reconcile', { apply: false }))}
          >
            Check orders with Stripe (dry run)
          </button>
          <button
            disabled={busy}
            onClick={() => {
              if (window.confirm('Compare open orders with Stripe and apply what Stripe reports?'))
                void run(() => post('payments/reconcile', { apply: true }))
            }}
          >
            Reconcile now
          </button>
        </div>
      )}
      {result !== null && <pre className="result">{JSON.stringify(result, null, 2)}</pre>}

      <form
        className="filters"
        onSubmit={(e) => {
          e.preventDefault()
          loadOrders()
        }}
      >
        <label>
          Status
          <select value={filter} onChange={(e) => setFilter(e.target.value)}>
            {statuses.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <label>
          Order or account ID
          <input value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <button>Search</button>
      </form>
      {!orders ? (
        <p role="status">Loading orders…</p>
      ) : orders.length ? (
        <table>
          <thead>
            <tr>
              <th>Created</th>
              <th>Product</th>
              <th>Amount</th>
              <th>Status</th>
              <th>Player</th>
            </tr>
          </thead>
          <tbody>
            {orders.map((o) => (
              <tr key={o.id}>
                <td>
                  <a href={'#payments/' + o.id}>{when(o.createdAt)}</a>
                </td>
                <td>{o.product}</td>
                <td>{money(o.amountMinor, o.currency)}</td>
                <td>{o.status}</td>
                <td>
                  <a href={'#players/' + o.account}>{o.account.slice(0, 8)}</a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="empty">No orders.</p>
      )}
    </section>
  )
}
