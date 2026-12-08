import { useCallback, useEffect, useRef, useState } from 'react'
import { GuestError } from '../network/account'
import {
  formatMoney,
  orderReference,
  readPurchaseHistory,
  readReceipt,
  type PurchaseHistoryPage,
  type PurchaseRecord,
} from '../network/payments'
import { PolicyLinks } from './PolicyLinks'
import './shop.css'

const paymentLabel: Record<PurchaseRecord['status'], string> = {
  open: 'Awaiting payment',
  paid: 'Paid',
  fulfilled: 'Paid',
  failed: 'Not completed',
  expired: 'Checkout closed',
  refunded: 'Refunded',
  disputed: 'Disputed',
  'charged-back': 'Charged back',
  review: 'Under review',
}
const deliveryLabel: Record<PurchaseRecord['fulfillment'], string> = {
  delivered: 'Delivered',
  pending: 'Delivering',
  revoked: 'Access ended after refund',
  none: 'Nothing delivered',
}
const refundLabel: Record<PurchaseRecord['refund'], string> = {
  none: 'None',
  pending: 'In progress',
  partial: 'Partly refunded',
  full: 'Refunded',
}
const when = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
function payment(order: PurchaseRecord) {
  if (order.status === 'expired' && order.cancelled) return 'Cancelled'
  return paymentLabel[order.status]
}
const tone = (order: PurchaseRecord) =>
  order.fulfillment === 'delivered'
    ? 'done'
    : order.fulfillment === 'pending' || order.status === 'open'
      ? 'pending'
      : ['disputed', 'charged-back', 'review', 'failed'].includes(order.status)
        ? 'problem'
        : 'neutral'

export function supportLink(email: string, order?: string) {
  const subject = 'MUTANT.IO purchase' + (order ? ' ' + orderReference(order) : '')
  const body = order
    ? 'Order reference: ' + order + '\n\nDescribe the problem here. Never send card details.'
    : ''
  return (
    'mailto:' +
    email +
    '?subject=' +
    encodeURIComponent(subject) +
    '&body=' +
    encodeURIComponent(body)
  )
}

function Row({ order, supportEmail }: { order: PurchaseRecord; supportEmail: string | null }) {
  const [receipt, setReceipt] = useState<'idle' | 'opening' | 'none' | 'error'>('idle')
  async function openReceipt() {
    if (receipt === 'opening') return
    // Opened synchronously so the browser treats it as the click's own window.
    const tab = window.open('', '_blank')
    setReceipt('opening')
    try {
      const url = await readReceipt(order.id)
      if (!url) {
        tab?.close()
        setReceipt('none')
        return
      }
      if (tab) {
        tab.opener = null
        tab.location.href = url
      } else location.assign(url)
      setReceipt('idle')
    } catch {
      tab?.close()
      setReceipt('error')
    }
  }
  return (
    <li className={'purchase-record purchase-state-' + tone(order)}>
      <div className="purchase-record-head">
        <strong>{order.name}</strong>
        <span className="shop-money">{formatMoney(order.amountMinor, order.currency)}</span>
      </div>
      <dl>
        <dt>Date</dt>
        <dd>{when(order.createdAt)}</dd>
        <dt>Order</dt>
        <dd>
          <code title={order.id}>{orderReference(order.id)}</code>
        </dd>
        <dt>Payment</dt>
        <dd>{payment(order)}</dd>
        <dt>Delivery</dt>
        <dd>{deliveryLabel[order.fulfillment]}</dd>
        <dt>Refund</dt>
        <dd>
          {refundLabel[order.refund]}
          {order.refund === 'partial' && ' · ' + formatMoney(order.refundedMinor, order.currency)}
        </dd>
      </dl>
      <div className="purchase-actions">
        {order.receipt && (
          <button
            className="shop-action"
            disabled={receipt === 'opening'}
            onClick={() => void openReceipt()}
          >
            {receipt === 'opening' ? 'Opening receipt…' : 'Receipt'}
          </button>
        )}
        {supportEmail && (
          <a className="shop-action" href={supportLink(supportEmail, order.id)}>
            Get help
          </a>
        )}
      </div>
      {receipt === 'none' && <p role="status">Stripe has no receipt for this order yet.</p>}
      {receipt === 'error' && <p role="alert">The receipt is unavailable. Try again shortly.</p>}
    </li>
  )
}

/**
 * The signed-in account's real-money orders, newest first. The server lists only the caller's own
 * orders, in this deployment's payment mode.
 */
export function PurchaseHistory({ signIn, shop }: { signIn: () => void; shop: () => void }) {
  const [page, setPage] = useState<PurchaseHistoryPage | null>(null)
  const [orders, setOrders] = useState<PurchaseRecord[]>([])
  const [state, setState] = useState<'loading' | 'ready' | 'guest' | 'closed' | 'error'>('loading')
  const [more, setMore] = useState(false)
  const alive = useRef(true)
  const load = useCallback(async (before?: string) => {
    if (before) setMore(true)
    else setState('loading')
    try {
      const next = await readPurchaseHistory(before)
      if (!alive.current) return
      setPage(next)
      setOrders((o) => (before ? [...o, ...next.orders] : next.orders))
      setState('ready')
    } catch (e) {
      if (!alive.current) return
      if (e instanceof GuestError && e.status === 401) setState('guest')
      else if (e instanceof GuestError && e.status === 404) setState('closed')
      else setState('error')
    } finally {
      if (alive.current) setMore(false)
    }
  }, [])
  useEffect(() => {
    alive.current = true
    void load()
    return () => {
      alive.current = false
    }
  }, [load])
  return (
    <section className="purchase-history" aria-label="Purchase history">
      <p>
        Real-money purchases on this account.
        {page?.mode === 'sandbox' && <span className="shop-sandbox">Test mode</span>}
      </p>
      {state === 'loading' && <p role="status">Loading purchases…</p>}
      {state === 'guest' && (
        <div className="shop-confirm">
          <p>Sign in to see the purchases on your account.</p>
          <button className="lobby-primary" onClick={signIn}>
            Sign in
          </button>
        </div>
      )}
      {state === 'closed' && <p>Purchases are not available on this server.</p>}
      {state === 'error' && (
        <>
          <p role="alert">Purchase history is unavailable right now.</p>
          <button className="shop-action" onClick={() => void load()}>
            Retry
          </button>
        </>
      )}
      {state === 'ready' && !orders.length && (
        <div className="purchase-empty">
          <p>No purchases yet.</p>
          <button className="shop-action" onClick={shop}>
            Open shop
          </button>
        </div>
      )}
      {orders.length > 0 && (
        <ul className="purchase-list">
          {orders.map((o) => (
            <Row key={o.id} order={o} supportEmail={page?.supportEmail ?? null} />
          ))}
        </ul>
      )}
      {page?.more && (
        <button className="shop-action" disabled={more} onClick={() => void load(page.more!)}>
          {more ? 'Loading…' : 'Show older purchases'}
        </button>
      )}
      {state === 'ready' && (
        <p className="purchase-support">
          {page?.supportEmail ? (
            <>
              Questions about a purchase? Email{' '}
              <a href={supportLink(page.supportEmail)}>{page.supportEmail}</a> with the order
              reference.
            </>
          ) : (
            'Questions about a purchase? Contact support with the order reference shown above.'
          )}{' '}
          Refunds are returned to the original payment method. A full refund or chargeback ends the
          access that payment bought, such as a season&apos;s premium track or a membership month,
          and takes back the crystals and designs it delivered that are still unspent. Rewards
          earned in play are never removed.
        </p>
      )}
      {state === 'ready' && (
        <PolicyLinks pages={['refunds', 'terms', 'support']} label="Purchase policies" />
      )}
    </section>
  )
}
