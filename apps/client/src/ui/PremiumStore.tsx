import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { ShopView } from '@mutant-io/shared'
import {
  formatMoney,
  readPaymentCatalog,
  startCheckout,
  type CommercialOfferView,
  type PaymentCatalog,
} from '../network/payments'
import { simulateDevelopmentPurchase } from '../network/account'
import { trackView } from '../network/analytics'
import {
  billingNote,
  deliveryTerms,
  listedOffers,
  offerPolicies,
  offerContents,
  offerRarity,
  premiumSections,
  purchaseTerms,
  sectionOf,
  type PremiumSection,
} from '../game/premium-catalog'
import { CosmeticPreview } from './CosmeticPreview'
import { PolicyLinks } from './PolicyLinks'
import { Icon } from './Icons'

/** The server's catalog, loaded once per shop visit. */
export function usePaymentCatalog() {
  const [catalog, setCatalog] = useState<PaymentCatalog | null>(null)
  const [unreachable, setUnreachable] = useState(false)
  useEffect(() => {
    let alive = true
    readPaymentCatalog()
      .then((c) => alive && setCatalog(c))
      .catch(() => alive && setUnreachable(true))
    return () => {
      alive = false
    }
  }, [])
  return { catalog, unreachable }
}

export type CheckoutPlace = 'card' | 'hero' | 'featured' | 'pass'
/**
 * One checkout at a time for the whole shop. A confirmation carries its own request key, so a
 * repeated click or a retried request returns the same checkout instead of a second one, and the
 * buttons stay disabled from the moment the order is requested until the page leaves for Stripe.
 */
export function useCheckout() {
  const [confirming, setConfirming] = useState<{
    offer: string
    request: string
    place: CheckoutPlace
    /** The Battle Pass season a premium purchase is for. The order keeps it. */
    season?: string | undefined
  } | null>(null)
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState('')
  const inFlight = useRef(false)
  const choose = useCallback((offer: string, place: CheckoutPlace, season?: string) => {
    if (inFlight.current) return
    setError('')
    setConfirming({ offer, request: crypto.randomUUID(), place, season })
  }, [])
  const cancel = useCallback(() => {
    if (!inFlight.current) setConfirming(null)
  }, [])
  const proceed = useCallback(async () => {
    if (inFlight.current || !confirming) return
    inFlight.current = true
    setOpening(true)
    setError('')
    try {
      const { url } = await startCheckout(confirming.offer, confirming.request, confirming.season)
      location.assign(url)
    } catch (e) {
      inFlight.current = false
      setOpening(false)
      // The refused request is finished. Trying again is a new confirmation with a new key.
      setConfirming(null)
      setError(e instanceof Error ? e.message : 'Checkout is unavailable. No payment was taken.')
    }
  }, [confirming])
  return { confirming, opening, error, choose, cancel, proceed }
}
export type Checkout = ReturnType<typeof useCheckout>

/** A real-money price, never styled like coins or crystals. */
export function MoneyPrice({ offer }: { offer: CommercialOfferView }) {
  return (
    <span className="shop-money">
      <span className="money-tag">Real money</span>
      {formatMoney(offer.amountMinor, offer.currency)}
      <small> {offer.currency.toUpperCase()}</small>
      <small className="money-billing">{billingNote[offer.billing]}</small>
    </span>
  )
}

/** Buy, confirm, sign in, owned or unavailable, for one offer at one place on the page. */
export function OfferAction({
  offer,
  catalog,
  checkout,
  place,
  signIn,
  simulate,
  season,
  terms,
}: {
  offer: CommercialOfferView
  catalog: PaymentCatalog
  checkout: Checkout
  place: CheckoutPlace
  signIn: () => void
  simulate?: (() => void) | undefined
  /** For a premium pass bought from a season's own page. */
  season?: string | undefined
  /** Replaces the standard terms in the confirmation. */
  terms?: string | undefined
}) {
  const confirmButton = useRef<HTMLButtonElement>(null)
  const here = checkout.confirming?.offer === offer.id && checkout.confirming.place === place
  useEffect(() => {
    if (here) confirmButton.current?.focus()
  }, [here])
  const price = formatMoney(offer.amountMinor, offer.currency)
  if (catalog.enabled && offer.owned)
    return <span className="shop-owned">{offer.billing === 'monthly' ? 'Member' : 'Owned'}</span>
  if (!catalog.enabled || !offer.purchasable)
    return simulate ? (
      <button className="shop-action" onClick={simulate}>
        Simulate purchase (development)
      </button>
    ) : (
      <span className="shop-unavailable">Not yet available</span>
    )
  if (!here)
    return (
      <button
        className="shop-action shop-buy-money"
        disabled={checkout.opening}
        onClick={() => checkout.choose(offer.id, place, season)}
      >
        {offer.billing === 'monthly' ? `Subscribe ${price}/month` : `Buy ${price}`}
      </button>
    )
  if (!catalog.signedIn)
    return (
      <div className="shop-confirm" role="group" aria-label="Sign in to purchase">
        <p>
          Purchases belong to a signed-in account, so they are never lost with a browser. Sign in or
          register, then return to the shop to buy {offer.name}.
        </p>
        <button ref={confirmButton} className="lobby-primary" onClick={signIn}>
          Sign in to buy
        </button>
        <button className="shop-action" onClick={checkout.cancel}>
          Cancel
        </button>
      </div>
    )
  return (
    <div className="shop-confirm" role="group" aria-label="Confirm purchase">
      <p>
        {offer.billing === 'monthly' ? 'Subscribe to ' : 'Buy '}
        {offer.name}? {terms ?? purchaseTerms(offer, price)} {deliveryTerms(catalog.tax)} You will
        continue to Stripe&apos;s secure checkout to pay. Nothing is added until the payment is
        confirmed.
      </p>
      <PolicyLinks pages={offerPolicies(offer)} label="Purchase terms" />
      <button
        ref={confirmButton}
        className="lobby-primary"
        disabled={checkout.opening}
        aria-busy={checkout.opening}
        onClick={() => void checkout.proceed()}
      >
        {checkout.opening
          ? 'Opening checkout…'
          : offer.billing === 'monthly'
            ? 'Subscribe on secure checkout'
            : 'Continue to secure checkout'}
      </button>
      <button className="shop-action" disabled={checkout.opening} onClick={checkout.cancel}>
        Cancel
      </button>
    </div>
  )
}

/** Artwork for an offer: crystal clusters, the bundle's designs, or a section mark. */
export function OfferArt({ offer, large = false }: { offer: string; large?: boolean }) {
  const contents = offerContents(offer)
  const section = sectionOf(offer)
  if (contents.items.length)
    return (
      <span className={'premium-art premium-art-designs' + (large ? ' large' : '')} aria-hidden>
        {contents.items.map((item) => (
          <CosmeticPreview key={item.id} item={item} animated />
        ))}
      </span>
    )
  if (section === 'crystals') {
    // More crystals, more facets: 1 to 4 by pack size.
    const facets = Math.min(4, Math.max(1, Math.round(Math.log2(contents.crystals / 250)) + 1))
    return (
      <span className={'premium-art premium-art-crystals facets-' + facets} aria-hidden>
        {Array.from({ length: facets }, (_, i) => (
          <Icon key={i} name="crystal" size={30 + i * 4} />
        ))}
      </span>
    )
  }
  const mark = section === 'pass' ? 'pass' : section === 'rooms' ? 'map' : 'rank'
  return (
    <span className={'premium-art premium-art-' + section} aria-hidden>
      <Icon name={mark} size={34} />
    </span>
  )
}

export function OfferContentsList({ offer }: { offer: string }) {
  const contents = offerContents(offer)
  return (
    <div className="premium-contents">
      {contents.crystals > 0 && (
        <span className="currency-crystals">
          <Icon name="crystal" size={14} /> {contents.crystals.toLocaleString('en-US')} crystals
        </span>
      )}
      {contents.items.map((item) => (
        <span key={item.id} className={'rarity-' + item.rarity.toLowerCase()}>
          <i className="premium-dot" aria-hidden />
          {item.name} <small>· {item.rarity}</small>
        </span>
      ))}
      {contents.lines.map((line) => (
        <span key={line}>{line}</span>
      ))}
    </div>
  )
}

function OfferCard({
  offer,
  catalog,
  checkout,
  signIn,
  preview,
  previewing,
  simulate,
  details,
}: {
  offer: CommercialOfferView
  catalog: PaymentCatalog
  checkout: Checkout
  signIn: () => void
  preview: ((offer: CommercialOfferView) => void) | undefined
  previewing: boolean
  simulate: (() => void) | undefined
  /** Opens the page that explains this offer in full (the membership page). */
  details?: (() => void) | undefined
}) {
  const contents = offerContents(offer.id)
  const rarity = offerRarity(contents)
  return (
    <li
      className={
        'premium-card' +
        (rarity ? ' rarity-' + rarity.toLowerCase() : '') +
        (previewing ? ' premium-previewing' : '')
      }
    >
      <OfferArt offer={offer.id} />
      <strong>{offer.name}</strong>
      {rarity && <span className={'shop-rarity rarity-' + rarity.toLowerCase()}>{rarity}</span>}
      <OfferContentsList offer={offer.id} />
      <MoneyPrice offer={offer} />
      <div className="premium-actions">
        <OfferAction
          offer={offer}
          catalog={catalog}
          checkout={checkout}
          place="card"
          signIn={signIn}
          simulate={simulate}
        />
        {preview && contents.items.length > 0 && (
          <button
            className="shop-action premium-preview-button"
            aria-pressed={previewing}
            onClick={() => preview(offer)}
          >
            {previewing ? 'Previewing' : 'Preview on organism'}
          </button>
        )}
        {details && (
          <button className="shop-action" onClick={details}>
            {offer.owned ? 'Manage membership' : 'Membership details'}
          </button>
        )}
      </div>
    </li>
  )
}

/**
 * Real-money offers by section. Buying confirms the item and price, then leaves for Stripe's hosted
 * Checkout. The game never handles payment details and never grants anything from this page.
 */
export function PremiumStore({
  view,
  catalog,
  unreachable,
  checkout,
  signIn,
  preview,
  previewing,
  onSimulated,
  anchors,
  openMembership,
}: {
  view: ShopView
  catalog: PaymentCatalog | null
  unreachable: boolean
  checkout: Checkout
  signIn: () => void
  preview: (offer: CommercialOfferView) => void
  previewing: string | null
  onSimulated: (operation: () => Promise<ShopView>, name: string) => void
  anchors: (section: PremiumSection) => (node: HTMLElement | null) => void
  openMembership?: (() => void) | undefined
}) {
  const open = !!catalog?.enabled
  // A premium shop visit: the Shop opened while real-money offers were on sale. Once per page load.
  useEffect(() => {
    if (open) trackView('premium_shop_viewed')
  }, [open])
  const simulated = new Set(view.developmentPurchases ? view.products.map((p) => p.id) : [])
  const offers = listedOffers(catalog, simulated)
  let body: ReactNode
  if (!catalog) body = unreachable ? null : <p role="status">Loading premium offers…</p>
  else
    body = premiumSections.map((section) => {
      const listed = offers.filter((o) => sectionOf(o.id) === section.id)
      if (!listed.length) return null
      return (
        <section
          key={section.id}
          ref={anchors(section.id)}
          className={'premium-section premium-' + section.id}
          aria-label={section.title}
        >
          <h4>{section.title}</h4>
          <p>{section.note}</p>
          <ul>
            {listed.map((offer) => (
              <OfferCard
                key={offer.id}
                offer={offer}
                catalog={catalog}
                checkout={checkout}
                signIn={signIn}
                preview={preview}
                previewing={previewing === offer.id}
                simulate={
                  !open && simulated.has(offer.id)
                    ? () => onSimulated(() => simulateDevelopmentPurchase(offer.id), offer.name)
                    : undefined
                }
                details={section.id === 'vip' && open ? openMembership : undefined}
              />
            ))}
          </ul>
        </section>
      )
    })
  return (
    <section className="premium-store" aria-label="Premium offers">
      <h3>
        Premium offers
        {catalog?.mode === 'sandbox' && <span className="shop-sandbox">Test mode</span>}
      </h3>
      {open ? (
        <p>
          Real-money prices are in US dollars and set by the server. Payment is taken on
          Stripe&apos;s secure checkout page; MUTANT.IO never sees your card details. Purchases need
          a signed-in account. Everything sold is cosmetic and shows its exact contents; there are
          no random paid rewards.
          {catalog?.mode === 'sandbox' && ' Test mode: no real money is charged.'}
        </p>
      ) : (
        <p>
          Real-money offers will open with payment processing in a later update. No real-money
          purchase is available yet.
        </p>
      )}
      {unreachable && <p role="alert">Premium offers could not be loaded.</p>}
      {checkout.error && <p role="alert">{checkout.error}</p>}
      {checkout.opening && (
        <p role="status" className="shop-status">
          Opening secure checkout…
        </p>
      )}
      {body}
      {open && <PolicyLinks label="Shop policies" />}
    </section>
  )
}
