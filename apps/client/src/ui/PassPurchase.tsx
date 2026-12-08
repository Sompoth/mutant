import type { BattlePassView } from '@mutant-io/shared'
import { battlePassDefaults, premiumPassOffer } from '@mutant-io/game-config'
import { formatMoney } from '../network/payments'
import { listedOffers } from '../game/premium-catalog'
import { OfferAction, useCheckout, usePaymentCatalog } from './PremiumStore'
import './shop.css'

const when = (ms: number) =>
  new Date(ms).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  })

/**
 * Premium purchase for the season on screen. Shown only when the server lists the offer for sale;
 * otherwise the Battle Pass shows the premium status alone. The purchase is for this season only,
 * and its order keeps the season even if a new one starts before payment completes.
 */
export function PassPurchase({ view, signIn }: { view: BattlePassView; signIn: () => void }) {
  const { catalog } = usePaymentCatalog()
  const checkout = useCheckout()
  const offer = listedOffers(catalog).find((o) => o.id === premiumPassOffer)
  if (!catalog || !offer || view.premium || !view.premiumOffered || !offer.purchasable) return null
  const season = view.season
  const reached = view.tiers.filter((t) => t.premium.state === 'premium-required').length
  const cutoff = Date.parse(season.endsAt) - battlePassDefaults.purchaseCutoffMinutes * 60_000
  const price = formatMoney(offer.amountMinor, offer.currency)
  const terms =
    `${price} once, for ${season.name} only. It does not renew and does not carry over to later seasons. ` +
    (reached
      ? `${reached} premium ${reached === 1 ? 'tier you have' : 'tiers you have'} already reached unlock at once. `
      : 'Premium tiers you have already reached unlock at once. ') +
    `Claim premium rewards until ${when(Date.parse(season.claimUntil))}.`
  return (
    <section className="pass-purchase" aria-label="Buy premium">
      <p>
        <strong>Premium for {season.name}</strong> · one-time purchase, does not renew. On sale
        until {when(cutoff)}.{catalog.mode === 'sandbox' && ' Test mode: no real money is charged.'}
      </p>
      {checkout.error && <p role="alert">{checkout.error}</p>}
      <OfferAction
        // Ownership is this view's season, not the catalog's current one.
        offer={{ ...offer, owned: false }}
        catalog={catalog}
        checkout={checkout}
        place="pass"
        signIn={signIn}
        season={season.id}
        terms={terms}
      />
    </section>
  )
}
