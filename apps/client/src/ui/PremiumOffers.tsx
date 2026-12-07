import { useEffect, useRef, useState } from 'react'
import type { ShopView } from '@mutant-io/shared'
import {
  formatMoney,
  readPaymentCatalog,
  startCheckout,
  type CommercialOfferView,
  type PaymentCatalog,
} from '../network/payments'
import { simulateDevelopmentPurchase } from '../network/account'

const billingNote: Record<CommercialOfferView['billing'], string> = {
  'one-time': 'One-time purchase',
  'per-season': 'Current season',
  monthly: 'Per month',
}
const passDescription = 'Unlocks the premium track of the current Battle Pass season.'

/**
 * Real-money offers. Buying confirms the item and price, then leaves for Stripe's hosted Checkout.
 * The game never handles payment details and never grants anything from this page.
 */
export function PremiumOffers({
  view,
  onSimulated,
}: {
  view: ShopView
  onSimulated: (operation: () => Promise<ShopView>, name: string) => void
}) {
  const [catalog, setCatalog] = useState<PaymentCatalog | null>(null)
  const [unreachable, setUnreachable] = useState(false)
  const [confirming, setConfirming] = useState<{ offer: string; request: string } | null>(null)
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState('')
  const confirmButton = useRef<HTMLButtonElement>(null)
  const inFlight = useRef(false)
  useEffect(() => {
    let alive = true
    readPaymentCatalog()
      .then((c) => alive && setCatalog(c))
      .catch(() => alive && setUnreachable(true))
    return () => {
      alive = false
    }
  }, [])
  useEffect(() => {
    if (confirming) confirmButton.current?.focus()
  }, [confirming])
  const described = new Map(view.products.map((p) => [p.id, p.description]))
  const offers = catalog?.offers ?? []
  const open = !!catalog?.enabled
  async function proceed(offer: CommercialOfferView, request: string) {
    // A second click, or a click while the page is leaving, sends nothing new.
    if (inFlight.current) return
    inFlight.current = true
    setOpening(true)
    setError('')
    try {
      const { url } = await startCheckout(offer.id, request)
      location.assign(url)
    } catch (e) {
      inFlight.current = false
      setOpening(false)
      // The refused request is finished. Trying again is a new confirmation with a new key.
      setConfirming(null)
      setError(e instanceof Error ? e.message : 'Checkout is unavailable. No payment was taken.')
    }
  }
  return (
    <section className="shop-products" aria-label="Premium offers">
      <h3>
        Premium offers
        {catalog?.mode === 'sandbox' && <span className="shop-sandbox">Test mode</span>}
      </h3>
      {open ? (
        <p>
          Payment is taken on Stripe&apos;s secure checkout page. MUTANT.IO never sees your card
          details. Purchases need a signed-in account.
          {catalog?.mode === 'sandbox' && ' Test mode: no real money is charged.'}
        </p>
      ) : (
        <p>
          Crystal packs, bundles and memberships will open with payment processing in a later
          update. No real-money purchase is available yet.
        </p>
      )}
      {unreachable && <p role="alert">Premium offers could not be loaded.</p>}
      {error && <p role="alert">{error}</p>}
      {opening && (
        <p role="status" className="shop-status">
          Opening secure checkout…
        </p>
      )}
      <ul>
        {offers.map((offer) => {
          const confirmingThis = confirming?.offer === offer.id
          const price = formatMoney(offer.amountMinor, offer.currency)
          return (
            <li key={offer.id}>
              <strong>{offer.name}</strong>
              <small>
                {offer.id === 'battle-pass.premium' ? passDescription : described.get(offer.id)}
              </small>
              <span className="shop-money">
                {price}
                <small> · {billingNote[offer.billing]}</small>
              </span>
              {open && offer.owned ? (
                <span className="shop-owned">Owned</span>
              ) : open && offer.purchasable ? (
                confirmingThis ? (
                  <div className="shop-confirm" role="group" aria-label="Confirm purchase">
                    <p>
                      Buy {offer.name} for {price}
                      {offer.billing === 'monthly' ? ' per month' : ''}? You will continue to
                      Stripe&apos;s secure checkout to pay.
                    </p>
                    <button
                      ref={confirmButton}
                      className="lobby-primary"
                      disabled={opening}
                      aria-busy={opening}
                      onClick={() => void proceed(offer, confirming.request)}
                    >
                      {opening ? 'Opening checkout…' : 'Continue to secure checkout'}
                    </button>
                    <button
                      className="shop-action"
                      disabled={opening}
                      onClick={() => setConfirming(null)}
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    className="shop-action"
                    disabled={opening}
                    onClick={() => {
                      setError('')
                      // One key per confirmation: retries of this purchase reuse its checkout.
                      setConfirming({ offer: offer.id, request: crypto.randomUUID() })
                    }}
                  >
                    Buy {price}
                  </button>
                )
              ) : view.developmentPurchases && described.has(offer.id) ? (
                <button
                  className="shop-action"
                  onClick={() =>
                    onSimulated(() => simulateDevelopmentPurchase(offer.id), offer.name)
                  }
                >
                  Simulate purchase (development)
                </button>
              ) : (
                <span className="shop-unavailable">Not yet available</span>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
