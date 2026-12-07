import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { GuestError } from '../network/account'
import {
  cancelOrder,
  formatMoney,
  orderReference,
  readOrder,
  readPaymentCatalog,
  type OrderStatus,
} from '../network/payments'
import { offerContents } from '../game/premium-catalog'
import { CosmeticPreview } from './CosmeticPreview'
import { Icon } from './Icons'
import { supportLink } from './PurchaseHistory'
import './shop.css'

/** Polling stops after this long. The purchase still completes when the server confirms it. */
const patienceMs = 120_000

type Phase =
  | { kind: 'loading' }
  | { kind: 'order'; order: OrderStatus; gaveUp: boolean }
  | { kind: 'error'; message: string }

function describe(order: OrderStatus, returnedFromCancel: boolean, gaveUp: boolean) {
  switch (order.status) {
    case 'fulfilled':
      return {
        tone: 'done',
        title: 'Purchase complete',
        text: order.name + ' is on your account.',
      }
    case 'paid':
      return {
        tone: 'pending',
        title: 'Payment received',
        text: 'Delivering ' + order.name + ' to your account. This usually takes a few seconds.',
      }
    case 'open':
      if (returnedFromCancel)
        return {
          tone: 'pending',
          title: 'Closing checkout…',
          text: 'No payment has been taken.',
        }
      return {
        tone: 'pending',
        title: gaveUp ? 'Still waiting for confirmation' : 'Confirming your payment…',
        text: gaveUp
          ? 'Stripe has not confirmed this payment yet. You can close this screen: the purchase is delivered automatically once it is confirmed.'
          : 'Waiting for Stripe to confirm the payment. This screen updates by itself.',
      }
    case 'expired':
      return order.cancelled
        ? { tone: 'neutral', title: 'Checkout cancelled', text: 'No payment was taken.' }
        : {
            tone: 'neutral',
            title: 'Checkout expired',
            text: 'The checkout closed before payment. No payment was taken.',
          }
    case 'failed':
      return {
        tone: 'problem',
        title: 'Payment not completed',
        text: 'The payment did not go through. No payment was taken. You can try again from the shop.',
      }
    case 'review':
      return {
        tone: 'problem',
        title: 'Payment under review',
        text: 'Your payment was received but needs a manual check before delivery. If it cannot be delivered, it will be refunded.',
      }
    case 'refunded':
      return { tone: 'neutral', title: 'Refunded', text: 'This purchase was refunded.' }
    case 'disputed':
    case 'charged-back':
      return {
        tone: 'problem',
        title: 'Payment disputed',
        text: 'This payment is disputed with the card issuer.',
      }
  }
}

/**
 * Shown after Stripe returns the player to the game. The return address proves nothing; the status
 * comes from the server, which confirms the payment with Stripe before delivering anything.
 */
/** What a delivered order added, shown once the server confirms it. */
function Delivered({ order }: { order: OrderStatus }) {
  const contents = offerContents(order.offer)
  return (
    <div className="purchase-celebration" aria-label="Added to your account">
      <span className="purchase-burst" aria-hidden>
        {Array.from({ length: 10 }, (_, i) => (
          <i key={i} style={{ '--i': i } as CSSProperties} />
        ))}
      </span>
      {contents.crystals > 0 && (
        <strong className="currency-crystals purchase-gain">
          <Icon name="crystal" size={22} />+{contents.crystals.toLocaleString('en-US')} crystals
        </strong>
      )}
      {contents.items.length > 0 && (
        <span className="purchase-items">
          {contents.items.map((item) => (
            <span key={item.id} className={'rarity-' + item.rarity.toLowerCase()}>
              <CosmeticPreview item={item} animated />
              {item.name}
            </span>
          ))}
        </span>
      )}
      {contents.lines.map((line) => (
        <span key={line}>{line}</span>
      ))}
    </div>
  )
}

export function PurchaseStatus({
  order: id,
  result,
  shop,
  close,
  history,
  onFulfilled,
}: {
  order: string
  result: 'success' | 'cancel'
  shop: () => void
  close: () => void
  /** Opens the account's purchase history. */
  history?: () => void
  /** Called once when the server reports the order delivered, to refresh balances. */
  onFulfilled?: () => void
}) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' })
  const [supportEmail, setSupportEmail] = useState<string | null>(null)
  const announced = useRef(false)
  const fulfilled = useRef(onFulfilled)
  fulfilled.current = onFulfilled
  useEffect(() => {
    let alive = true
    readPaymentCatalog()
      .then((c) => alive && setSupportEmail(c.supportEmail))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])
  const [attempt, retry] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const started = Date.now()
    async function poll(first: boolean) {
      try {
        const order = first && result === 'cancel' ? await cancelOrder(id) : await readOrder(id)
        if (!alive) return
        const waiting = order.status === 'open' || order.status === 'paid'
        const gaveUp = waiting && Date.now() - started > patienceMs
        setPhase({ kind: 'order', order, gaveUp })
        // Balances refresh only after the server has delivered the purchase.
        if (order.status === 'fulfilled' && !announced.current) {
          announced.current = true
          fulfilled.current?.()
        }
        if (waiting && !gaveUp) {
          const elapsed = Date.now() - started
          timer = setTimeout(() => void poll(false), elapsed < 20_000 ? 2000 : 5000)
        }
      } catch (e) {
        if (!alive) return
        setPhase({
          kind: 'error',
          message:
            e instanceof GuestError && e.status === 404
              ? 'This purchase was not found on the signed-in account.'
              : e instanceof Error
                ? e.message
                : 'The purchase status is unavailable.',
        })
      }
    }
    void poll(true)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [id, result, attempt])
  const shown =
    phase.kind === 'order' ? describe(phase.order, result === 'cancel', phase.gaveUp) : null
  useEffect(() => {
    heading.current?.focus()
  }, [shown?.title])
  return (
    <section
      className={'purchase-status purchase-state-' + (shown?.tone ?? 'pending')}
      aria-label="Purchase status"
    >
      {phase.kind === 'loading' && (
        <p role="status">{result === 'cancel' ? 'Closing checkout…' : 'Checking your purchase…'}</p>
      )}
      {phase.kind === 'error' && <p role="alert">{phase.message}</p>}
      {phase.kind === 'order' && shown && (
        <>
          <h3 ref={heading} tabIndex={-1}>
            {shown.title}
          </h3>
          <p role="status">{shown.text}</p>
          {phase.order.status === 'fulfilled' && <Delivered order={phase.order} />}
          <dl>
            <dt>Item</dt>
            <dd>{phase.order.name}</dd>
            <dt>Price</dt>
            <dd>{formatMoney(phase.order.amountMinor, phase.order.currency)}</dd>
            <dt>Order</dt>
            <dd>
              <code title={phase.order.id}>{orderReference(phase.order.id)}</code>
            </dd>
          </dl>
        </>
      )}
      {(phase.kind === 'error' || (shown && shown.tone !== 'done')) && (
        <p className="purchase-support">
          {phase.kind === 'order' &&
            ['failed', 'expired'].includes(phase.order.status) &&
            'You can try again from the shop. '}
          {supportEmail ? (
            <>
              Need help? <a href={supportLink(supportEmail, id)}>Contact support</a> with order
              reference <code>{orderReference(id)}</code>.
            </>
          ) : (
            <>
              Need help? Contact support with order reference <code>{orderReference(id)}</code>.
            </>
          )}
        </p>
      )}
      <div className="purchase-actions">
        <button className="lobby-primary" onClick={shop}>
          {phase.kind === 'order' && ['failed', 'expired'].includes(phase.order.status)
            ? 'Try again in the shop'
            : 'Return to shop'}
        </button>
        {history && (
          <button className="shop-action" onClick={history}>
            Purchase history
          </button>
        )}
        {(phase.kind === 'error' || (phase.kind === 'order' && phase.gaveUp)) && (
          <button className="shop-action" onClick={() => retry((n) => n + 1)}>
            Check again
          </button>
        )}
        <button className="shop-action" onClick={close}>
          Close
        </button>
      </div>
    </section>
  )
}
