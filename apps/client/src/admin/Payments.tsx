import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { commercialOffers } from '@mutant-io/game-config'
import type {
  AdminOrderRow,
  AdminPaymentsStatus,
  FinanceCase,
  FinanceDashboard,
  FinanceMoney,
  FinanceOrderEvidence,
  FinanceRefundPreview,
  FinanceRestriction,
} from '@mutant-io/shared'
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
/** The reasons in docs/refund-policy.md. The server refuses any other. */
const policies = [
  ['accidental-purchase', 'Accidental purchase'],
  ['duplicate-charge', 'Duplicate charge'],
  ['not-delivered', 'Not delivered'],
  ['service-issue', 'Service issue'],
  ['unauthorized', 'Unauthorized payment'],
  ['goodwill', 'Goodwill'],
] as const
const productName = (id: string) => commercialOffers.find((o) => o.id === id)?.name ?? id
const total = (list: FinanceMoney[]) =>
  list.length ? list.map((m) => money(m.amountMinor, m.currency)).join(' + ') : money(0, 'usd')
const isoDay = (d: Date) => d.toISOString().slice(0, 10)
const reauth =
  'Refunds, case resolutions, restrictions and recovery need a sign-in within the last 15 minutes.'

function useAction(after: () => void) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<unknown>(null)
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try {
      setResult(await work())
      after()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed.')
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, result, run }
}

function Tile({ label, value, note }: { label: string; value: string | number; note?: string }) {
  return (
    <div className="tile">
      <span>{label}</span>
      <strong>{value}</strong>
      {note && <small>{note}</small>}
    </div>
  )
}

/** Figures read from recorded payments. Nothing is estimated: unverified fees are reported as such. */
function Summary() {
  const [from, setFrom] = useState(() => isoDay(new Date(Date.now() - 29 * 86_400_000)))
  const [to, setTo] = useState(() => isoDay(new Date()))
  const [product, setProduct] = useState('all')
  const [data, setData] = useState<FinanceDashboard | null>(null)
  const [loadError, setLoadError] = useState('')
  const load = useCallback(() => {
    setLoadError('')
    get<FinanceDashboard>(
      `finance/dashboard?from=${from}&to=${to}&product=${encodeURIComponent(product)}`,
    ).then(setData, (e: Error) => setLoadError(e.message))
  }, [from, to, product])
  useEffect(load, [load])
  const fees = useAction(load)
  return (
    <section aria-label="Payment figures">
      <h3>Figures</h3>
      <form className="filters" onSubmit={(e) => e.preventDefault()}>
        <label>
          From
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          To
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        <label>
          Product
          <select value={product} onChange={(e) => setProduct(e.target.value)}>
            <option value="all">All products</option>
            {commercialOffers.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </label>
      </form>
      {loadError && <p role="alert">{loadError}</p>}
      {!data ? (
        !loadError && <p role="status">Loading figures…</p>
      ) : (
        <>
          <p className="note">
            {data.mode === 'sandbox' ? 'Sandbox (test) payments' : 'Live payments'} recorded from{' '}
            {isoDay(new Date(data.from))} to {isoDay(new Date(Date.parse(data.to) - 1))} (UTC).
          </p>
          <div className="tiles">
            <Tile label="Successful payments" value={data.payments.count} />
            <Tile label="Gross revenue" value={total(data.payments.gross)} />
            <Tile
              label="Refunds"
              value={total(data.refunds.amount)}
              note={`${data.refunds.succeeded} succeeded · ${data.refunds.pending} pending · ${data.refunds.failed} failed`}
            />
            <Tile
              label="Disputes"
              value={data.disputes.open + data.disputes.won + data.disputes.lost}
              note={`${data.disputes.open} open · ${data.disputes.won} won · ${data.disputes.lost} lost (${total(data.disputes.lostAmount)})`}
            />
            <Tile
              label="Processing fees"
              value={data.fees.verifiedPayments ? total(data.fees.amount) : '—'}
              note={
                data.fees.unverifiedPayments
                  ? `${data.fees.unverifiedPayments} of ${data.payments.count} payments not verified`
                  : 'Verified with Stripe'
              }
            />
            <Tile
              label="Net proceeds"
              value={total(data.net.amount)}
              note={
                data.net.feesComplete
                  ? 'After refunds, lost disputes and fees'
                  : 'Incomplete: unverified fees are not subtracted'
              }
            />
            <Tile label="Pending orders" value={data.orders.pending} />
            <Tile label="Failed or expired orders" value={data.orders.failed} />
            <Tile label="Fulfilled purchases" value={data.orders.fulfilled} />
            <Tile
              label="Unfulfilled purchases"
              value={data.orders.unfulfilled}
              note="Paid one-time orders not delivered"
            />
          </div>
          {data.fees.unverifiedPayments > 0 && (
            <div className="row-actions">
              <button
                disabled={fees.busy}
                onClick={() => void fees.run(() => post('finance/fees', {}))}
              >
                Verify fees with Stripe
              </button>
            </div>
          )}
          {fees.error && <p role="alert">{fees.error}</p>}
          <h3>Product sales</h3>
          {data.products.length ? (
            <table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Sales</th>
                  <th>Gross</th>
                  <th>Refunded</th>
                </tr>
              </thead>
              <tbody>
                {data.products.map((p) => (
                  <tr key={p.product}>
                    <td>{productName(p.product)}</td>
                    <td>{p.sales}</td>
                    <td>{total(p.gross)}</td>
                    <td>{total(p.refunded)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="empty">No payments in this range.</p>
          )}
        </>
      )}
    </section>
  )
}

function Overview() {
  const [status, setStatus] = useState<AdminPaymentsStatus | null>(null)
  const load = useCallback(() => {
    get<AdminPaymentsStatus>('payments').then(setStatus, () => setStatus(null))
  }, [])
  useEffect(load, [load])
  const action = useAction(load)
  return (
    <>
      {action.error && <p role="alert">{action.error}</p>}
      {status && (
        <div className="tiles">
          <Tile
            label="Payments"
            value={status.enabled ? 'On · ' + status.mode : 'Off'}
            {...(!status.enabled ? { note: 'Set PAYMENTS_ENABLED on the server to turn on.' } : {})}
          />
          <div className="tile">
            <span>New purchases</span>
            <strong>
              {status.checkoutEnabled === null ? '—' : status.checkoutEnabled ? 'Open' : 'Paused'}
            </strong>
            {status.enabled && (
              <button
                disabled={action.busy}
                onClick={() => {
                  const next = !status.checkoutEnabled
                  if (
                    window.confirm(
                      next
                        ? 'Open new purchases?'
                        : 'Pause new purchases? Paid orders, refunds and recovery keep working.',
                    )
                  )
                    void action.run(() => post('payments/checkout', { enabled: next }))
                }}
              >
                {status.checkoutEnabled ? 'Pause purchases' : 'Open purchases'}
              </button>
            )}
          </div>
          <Tile label="Stripe events waiting" value={status.pendingEvents} />
          <Tile label="Orders needing review" value={status.review} />
          <Tile
            label="Last reconciliation"
            value={status.lastReconciliation ? when(status.lastReconciliation.finishedAt) : 'Never'}
            {...(status.lastReconciliation ? { note: status.lastReconciliation.trigger } : {})}
          />
        </div>
      )}
      {status?.enabled && (
        <div className="row-actions">
          <button
            disabled={action.busy}
            onClick={() => void action.run(() => post('payments/reconcile', { apply: false }))}
          >
            Check open orders with Stripe (dry run)
          </button>
          <button
            disabled={action.busy}
            onClick={() => {
              if (window.confirm('Compare open orders with Stripe and apply what Stripe reports?'))
                void action.run(() => post('payments/reconcile', { apply: true }))
            }}
          >
            Reconcile open orders
          </button>
        </div>
      )}
      {action.result !== null && (
        <pre className="result">{JSON.stringify(action.result, null, 2)}</pre>
      )}
      <Summary />
    </>
  )
}

function Orders() {
  const [term, setTerm] = useState('')
  // The search term applies when submitted; the filters apply at once.
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('all')
  const [product, setProduct] = useState('all')
  const [orders, setOrders] = useState<AdminOrderRow[] | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    setOrders(null)
    setError('')
    get<AdminOrderRow[]>(
      `finance/search?q=${encodeURIComponent(query)}&status=${status}&product=${encodeURIComponent(product)}`,
    ).then(setOrders, (x: Error) => setError(x.message))
  }, [query, status, product])
  const search = (e: FormEvent) => {
    e.preventDefault()
    setQuery(term.trim())
  }
  return (
    <section aria-label="Orders">
      <form className="filters" onSubmit={search}>
        <label>
          Search
          <input
            value={term}
            placeholder="Order, account, email or Stripe ID"
            onChange={(e) => setTerm(e.target.value)}
          />
        </label>
        <label>
          Status
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            {statuses.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <label>
          Product
          <select value={product} onChange={(e) => setProduct(e.target.value)}>
            <option value="all">All products</option>
            {commercialOffers.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </label>
        <button>Search</button>
      </form>
      <p className="note">
        Stripe IDs: payment (pi_), Checkout (cs_), customer (cus_), subscription (sub_), invoice
        (in_), refund (re_) and dispute (dp_).
      </p>
      {error && <p role="alert">{error}</p>}
      {!orders ? (
        !error && <p role="status">Loading orders…</p>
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
                <td>{productName(o.product)}</td>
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
        <p className="empty">No orders match.</p>
      )}
    </section>
  )
}

function CaseRow({ c, reload }: { c: FinanceCase; reload: () => void }) {
  const [resolution, setResolution] = useState(
    c.kind === 'spent-crystals' ? 'recovered' : 'no-action',
  )
  const [note, setNote] = useState('')
  const [days, setDays] = useState(30)
  const action = useAction(reload)
  return (
    <li className="action">
      <strong>
        {c.kind === 'spent-crystals'
          ? `${c.amount.toLocaleString()} purchased crystals already spent`
          : c.kind === 'dispute'
            ? `Dispute for ${money(c.amount, 'usd')}`
            : 'Fulfillment problem'}
      </strong>
      <span className="note">
        Opened {when(c.openedAt)} · player{' '}
        <a href={'#players/' + c.account}>{c.account.slice(0, 8)}</a>
        {c.order && (
          <>
            {' '}
            · <a href={'#payments/' + c.order}>order</a>
          </>
        )}
      </span>
      {c.status === 'resolved' ? (
        <span>
          Resolved {when(c.resolvedAt)}: {c.resolution}. {c.note}
        </span>
      ) : (
        <form
          className="block"
          onSubmit={(e) => {
            e.preventDefault()
            void action.run(() =>
              post('finance/case/resolve', {
                case: c.id,
                resolution,
                note,
                ...(resolution === 'restricted' ? { days } : {}),
              }),
            )
          }}
        >
          <label>
            Resolution
            <select value={resolution} onChange={(e) => setResolution(e.target.value)}>
              {c.kind === 'spent-crystals' && (
                <option value="recovered">Recover: refund cosmetics bought with them</option>
              )}
              <option value="accepted-loss">Accept the loss</option>
              <option value="restricted">Restrict purchases temporarily</option>
              <option value="no-action">No action</option>
            </select>
          </label>
          {resolution === 'restricted' && (
            <label>
              Days (1–90)
              <input
                type="number"
                min={1}
                max={90}
                value={days}
                onChange={(e) => setDays(Number(e.target.value))}
              />
            </label>
          )}
          <label>
            Note
            <input
              value={note}
              maxLength={300}
              required
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <button disabled={action.busy}>Resolve</button>
          {action.error && <p role="alert">{action.error}</p>}
        </form>
      )}
    </li>
  )
}

function Cases() {
  const [filter, setFilter] = useState('open')
  const [cases, setCases] = useState<FinanceCase[] | null>(null)
  const load = useCallback(() => {
    get<FinanceCase[]>('finance/cases?status=' + filter).then(setCases, () => setCases([]))
  }, [filter])
  useEffect(load, [load])
  return (
    <section aria-label="Support cases">
      <p className="note">
        Cases open automatically for every dispute, and for purchased crystals that were already
        spent when their payment was refunded. A dispute never restricts or bans a player by itself.{' '}
        {reauth}
      </p>
      <div className="filters">
        <label>
          Show
          <select value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="open">Open</option>
            <option value="resolved">Resolved</option>
            <option value="all">All</option>
          </select>
        </label>
      </div>
      {!cases ? (
        <p role="status">Loading cases…</p>
      ) : cases.length ? (
        <ul className="plain actions">
          {cases.map((c) => (
            <CaseRow key={c.id} c={c} reload={load} />
          ))}
        </ul>
      ) : (
        <p className="empty">No cases.</p>
      )}
    </section>
  )
}

function Restrictions() {
  const [rows, setRows] = useState<FinanceRestriction[] | null>(null)
  const [accountId, setAccountId] = useState('')
  const [days, setDays] = useState(14)
  const [reason, setReason] = useState('')
  const load = useCallback(() => {
    get<FinanceRestriction[]>('finance/restrictions').then(setRows, () => setRows([]))
  }, [])
  useEffect(load, [load])
  const action = useAction(load)
  return (
    <section aria-label="Purchase restrictions">
      <p className="note">
        A restriction blocks new purchases only, for 1 to 90 days. Play, owned items and existing
        memberships are not affected. {reauth}
      </p>
      <form
        className="filters"
        onSubmit={(e) => {
          e.preventDefault()
          void action.run(() =>
            post('finance/restrict', { account: accountId.trim(), days, reason }),
          )
        }}
      >
        <label>
          Account ID
          <input value={accountId} required onChange={(e) => setAccountId(e.target.value)} />
        </label>
        <label>
          Days
          <input
            type="number"
            min={1}
            max={90}
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
          />
        </label>
        <label>
          Reason
          <input
            value={reason}
            maxLength={100}
            required
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <button disabled={action.busy}>Restrict purchases</button>
      </form>
      {action.error && <p role="alert">{action.error}</p>}
      {!rows ? (
        <p role="status">Loading restrictions…</p>
      ) : rows.length ? (
        <table>
          <thead>
            <tr>
              <th>Player</th>
              <th>Reason</th>
              <th>Ends</th>
              <th>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  <a href={'#players/' + r.account}>{r.account.slice(0, 8)}</a>
                </td>
                <td>{r.reason}</td>
                <td>{when(r.endsAt)}</td>
                <td>
                  <button
                    disabled={action.busy}
                    onClick={() =>
                      void action.run(() => post('finance/lift', { restriction: r.id }))
                    }
                  >
                    Lift
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="empty">No active restrictions.</p>
      )}
    </section>
  )
}

/** Two steps: the server previews the refund and its effect, then the owner types its phrase. */
function RefundPanel({ o, reload }: { o: FinanceOrderEvidence; reload: () => void }) {
  const refundable = o.refundable.filter((p) => p.remainingMinor > 0)
  const [payment, setPayment] = useState(refundable[0]?.paymentIntent ?? '')
  const [amount, setAmount] = useState('')
  const [policy, setPolicy] = useState<string>(policies[0][0])
  const [reason, setReason] = useState('')
  const [preview, setPreview] = useState<FinanceRefundPreview | null>(null)
  const [typed, setTyped] = useState('')
  // A preview changes nothing the page shows; only a confirmed refund reloads the order.
  const previewing = useAction(() => {})
  const action = useAction(reload)
  if (!refundable.length) return <p className="empty">Nothing remains refundable on this order.</p>
  const chosen = refundable.find((p) => p.paymentIntent === payment) ?? refundable[0]!
  if (preview)
    return (
      <div className="action" role="group" aria-label="Confirm refund">
        <strong>
          {preview.fullRefund ? 'Full refund' : 'Partial refund'} of{' '}
          {money(preview.amountMinor, preview.currency)}
        </strong>
        {preview.fullRefund ? (
          <ul className="plain">
            {preview.impact.map((i) => (
              <li key={i.product}>
                Ends {productName(i.product)}
                {i.crystalsOwed > 0 &&
                  ` · takes back ${i.crystalsAvailable.toLocaleString()} of ${i.crystalsOwed.toLocaleString()} purchased crystals`}
                {i.crystalsAvailable < i.crystalsOwed &&
                  ' (the rest was spent, so a review case opens)'}
                {i.coinsOwed > 0 && ` · up to ${i.coinsOwed.toLocaleString()} purchased coins`}
                {i.items.length > 0 && ` · removes ${i.items.join(', ')}`}
              </li>
            ))}
            <li>Earned rewards and other purchases are not touched.</li>
          </ul>
        ) : (
          <p className="note">A partial refund takes nothing back from the player.</p>
        )}
        <label>
          <span>
            Type <code>{preview.confirmation}</code> to send this refund to Stripe
          </span>
          <input value={typed} autoComplete="off" onChange={(e) => setTyped(e.target.value)} />
        </label>
        <div className="row-actions">
          <button
            className="danger"
            disabled={action.busy || typed.trim() !== preview.confirmation}
            onClick={() =>
              void action.run(async () => {
                await post('finance/refund/confirm', {
                  request: preview.request,
                  confirmation: typed,
                })
                setPreview(null)
              })
            }
          >
            Issue refund
          </button>
          <button className="link" onClick={() => setPreview(null)}>
            Cancel
          </button>
        </div>
        <small className="note">This preview expires at {when(preview.expiresAt)}.</small>
        {action.error && <p role="alert">{action.error}</p>}
      </div>
    )
  return (
    <form
      className="action"
      aria-label="Refund"
      onSubmit={(e) => {
        e.preventDefault()
        setTyped('')
        void previewing.run(async () => {
          const cents = amount.trim() ? Math.round(Number(amount) * 100) : null
          setPreview(
            await post<FinanceRefundPreview>('finance/refund/preview', {
              order: o.id,
              paymentIntent: chosen.paymentIntent,
              amountMinor: cents,
              policy,
              reason,
            }),
          )
        })
      }}
    >
      {refundable.length > 1 && (
        <label>
          Payment
          <select value={chosen.paymentIntent} onChange={(e) => setPayment(e.target.value)}>
            {refundable.map((p) => (
              <option key={p.paymentIntent} value={p.paymentIntent}>
                {p.invoice ? 'Invoice ' + p.invoice : p.paymentIntent} ·{' '}
                {money(p.remainingMinor, o.currency)} left
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Amount in {o.currency.toUpperCase()} (empty for all{' '}
        {money(chosen.remainingMinor, o.currency)})
        <input
          inputMode="decimal"
          value={amount}
          placeholder={(chosen.remainingMinor / 100).toFixed(2)}
          onChange={(e) => setAmount(e.target.value)}
        />
      </label>
      <label>
        Policy reason
        <select value={policy} onChange={(e) => setPolicy(e.target.value)}>
          {policies.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Note for the audit log
        <input
          value={reason}
          maxLength={200}
          required
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <button disabled={previewing.busy}>Preview refund</button>
      {previewing.error && <p role="alert">{previewing.error}</p>}
    </form>
  )
}

function OrderEvidence({ id }: { id: string }) {
  const [o, setOrder] = useState<FinanceOrderEvidence | null>(null)
  const [error, setError] = useState('')
  const load = useCallback(() => {
    get<FinanceOrderEvidence>('finance/order?id=' + id).then(setOrder, (e: Error) =>
      setError(e.message),
    )
  }, [id])
  useEffect(load, [load])
  const recovery = useAction(load)
  if (error) return <p role="alert">{error}</p>
  if (!o) return <p role="status">Loading order…</p>
  const a = o.accountActivity
  const stripeIds = [o.paymentIntent, o.customer, o.subscription].filter((x): x is string => !!x)
  return (
    <section aria-label="Order detail">
      <a href="#payments">← Payments</a>
      <header className="detail-head">
        <h2>
          {productName(o.product)} · {money(o.amountMinor, o.currency)}
        </h2>
        <span
          className={'badge' + (['review', 'disputed', 'paid'].includes(o.status) ? ' warn' : '')}
        >
          {o.status}
        </span>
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
        <dt>Stripe</dt>
        <dd>
          {stripeIds.length
            ? stripeIds.map((x) => (
                <code key={x} className="id">
                  {x}
                </code>
              ))
            : '—'}
        </dd>
        <dt>Processing fee</dt>
        <dd>
          {o.fee
            ? `${money(o.fee.feeMinor, o.fee.currency)} (net ${money(o.fee.netMinor, o.fee.currency)})`
            : 'Not verified yet'}
        </dd>
      </dl>

      <h3>Refund</h3>
      <p className="note">{reauth}</p>
      <RefundPanel key={o.id} o={o} reload={load} />
      {o.refundRequests.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>Requested</th>
              <th>Amount</th>
              <th>Policy</th>
              <th>Status</th>
              <th>By</th>
              <th>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {o.refundRequests.map((r) => (
              <tr key={r.id}>
                <td>{when(r.requestedAt)}</td>
                <td>
                  {money(r.amountMinor, r.currency)} {r.fullRefund ? '(full)' : '(partial)'}
                </td>
                <td>
                  {r.policy}: {r.reason}
                </td>
                <td>
                  {r.status}
                  {r.error && <small> · {r.error}</small>}
                </td>
                <td>{r.requestedBy}</td>
                <td>
                  {r.status === 'failed' && !r.providerRefund && (
                    <button
                      disabled={recovery.busy}
                      onClick={() =>
                        void recovery.run(() => post('finance/refund/retry', { request: r.id }))
                      }
                    >
                      Retry
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3>Recovery</h3>
      <div className="row-actions">
        <button
          disabled={recovery.busy}
          onClick={() => void recovery.run(() => post('finance/sync', { order: o.id }))}
        >
          Sync this order with Stripe
        </button>
        {(o.status === 'paid' || o.status === 'review') && !o.subscription && (
          <button
            disabled={recovery.busy}
            onClick={() => {
              if (window.confirm('Deliver this paid order now?'))
                void recovery.run(() => post('finance/retry-fulfillment', { order: o.id }))
            }}
          >
            Retry delivery
          </button>
        )}
      </div>
      {recovery.error && <p role="alert">{recovery.error}</p>}
      {recovery.result !== null && (
        <pre className="result">{JSON.stringify(recovery.result, null, 2)}</pre>
      )}

      <h3>Delivery</h3>
      {o.grants.length ? (
        <ul className="plain">
          {o.grants.map((g) => (
            <li key={g.entitlement}>
              {productName(g.product)} granted {when(g.grantedAt)}
              {g.crystals > 0 && ` · ${g.crystals.toLocaleString()} crystals`}
              {g.coins > 0 && ` · ${g.coins.toLocaleString()} coins`}
              {g.items.length > 0 && ` · ${g.items.join(', ')}`}
              {g.revokedAt && ` · access ended ${when(g.revokedAt)} (${g.revokedReason})`}
              {g.reversal &&
                ` · reversed after ${g.reversal.cause}: ${g.reversal.crystalsReversed} of ${g.reversal.crystalsOwed} crystals, ${g.reversal.coinsReversed} of ${g.reversal.coinsOwed} coins` +
                  (g.reversal.items.length ? `, removed ${g.reversal.items.join(', ')}` : '')}
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty">Nothing delivered.</p>
      )}

      <h3>Account evidence</h3>
      <dl className="facts">
        <dt>Account created</dt>
        <dd>{when(a.createdAt)}</dd>
        <dt>Sign-in</dt>
        <dd>
          {a.verified ? 'Verified email' : 'Guest'}
          {a.google ? ' · Google' : ''}
        </dd>
        <dt>Played after purchase</dt>
        <dd>
          {a.livesAfterPurchase} lives{a.lastLifeAt ? ', last ' + when(a.lastLifeAt) : ''}
        </dd>
        <dt>Balance now</dt>
        <dd>
          {a.balance.coins.toLocaleString()} coins · {a.balance.crystals.toLocaleString()} crystals
        </dd>
        <dt>Other paid orders</dt>
        <dd>{a.otherOrders}</dd>
        <dt>Earlier disputes</dt>
        <dd>{a.priorDisputes}</dd>
        <dt>Earlier refunded orders</dt>
        <dd>{a.priorRefunds}</dd>
        <dt>Stripe receipt</dt>
        <dd>{o.receipt ? 'Issued by Stripe' : '—'}</dd>
      </dl>
      {o.restrictions.some((r) => r.active) && (
        <p className="note">This player cannot make new purchases until a restriction ends.</p>
      )}
      {o.cases.length > 0 && (
        <>
          <h3>Cases</h3>
          <ul className="plain actions">
            {o.cases.map((c) => (
              <CaseRow key={c.id} c={c} reload={load} />
            ))}
          </ul>
        </>
      )}

      <h3>Checkout attempts</h3>
      <ul className="plain">
        {o.attempts.map((x) => (
          <li key={x.id}>
            {when(x.createdAt)} · {x.status} {x.session && <code>{x.session}</code>}
          </li>
        ))}
      </ul>
      <h3>Stripe events</h3>
      {o.events.length ? (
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
      ) : (
        <p className="empty">No events yet.</p>
      )}
      {(o.refunds.length > 0 || o.disputes.length > 0) && (
        <>
          <h3>Refunds and disputes at Stripe</h3>
          <ul className="plain">
            {o.refunds.map((r) => (
              <li key={r.refund}>
                Refund <code>{r.refund}</code> {money(r.amountMinor, o.currency)} · {r.status} ·{' '}
                {when(r.createdAt)}
              </li>
            ))}
            {o.disputes.map((d) => (
              <li key={d.dispute}>
                Dispute <code>{d.dispute}</code> {money(d.amountMinor, o.currency)} · {d.status} ·{' '}
                {when(d.createdAt)}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}

const sections = [
  ['overview', 'Overview'],
  ['orders', 'Orders'],
  ['cases', 'Cases'],
  ['restrictions', 'Restrictions'],
] as const
type Section = (typeof sections)[number][0]

/** Payment owners only: the server answers 404 to everyone else. */
export function Payments({ open }: { open?: string | undefined }) {
  const [section, setSection] = useState<Section>('overview')
  if (open) return <OrderEvidence id={open} />
  return (
    <>
      <nav className="sub-nav" aria-label="Payment sections">
        {sections.map(([s, label]) => (
          <button
            key={s}
            aria-current={s === section ? 'page' : undefined}
            onClick={() => setSection(s)}
          >
            {label}
          </button>
        ))}
      </nav>
      {section === 'overview' && <Overview />}
      {section === 'orders' && <Orders />}
      {section === 'cases' && <Cases />}
      {section === 'restrictions' && <Restrictions />}
    </>
  )
}
