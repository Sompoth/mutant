import {
  cosmeticsById,
  membershipBenefits,
  premiumPassOffer,
  vipOffer,
  productsById,
  type Cosmetic,
} from '@mutant-io/game-config'
import type { PolicyPage } from '@mutant-io/shared'
import type { CommercialOfferView } from '../network/payments'

/**
 * How the premium store groups server offers. Prices and availability always come from the server
 * catalog; this module only decides where an offer is shown and lists what its product grants, from
 * the same product registry the server fulfils from.
 */
export type PremiumSection =
  | 'crystals'
  | 'starter'
  | 'bundles'
  | 'pass'
  | 'scout'
  | 'boosts'
  | 'rooms'
  | 'clans'
  | 'vip'
export const premiumSections: { id: PremiumSection; title: string; note: string }[] = [
  {
    id: 'crystals',
    title: 'Crystal packs',
    note: 'Purchased crystals buy designs, clan logos and Endless ability and counter-tool packs. Coins are earned by playing and cannot be bought.',
  },
  {
    id: 'starter',
    title: 'Starter bundle',
    note: 'Three designs and a few crystals. Once per account.',
  },
  {
    id: 'bundles',
    title: 'Legendary cosmetic bundles',
    note: 'Legendary designs together in one purchase. Once per account.',
  },
  {
    id: 'pass',
    title: 'Premium Battle Pass',
    note: 'A one-time purchase for the current season. It does not renew and does not carry over to later seasons.',
  },
  {
    id: 'scout',
    title: 'Scout passes',
    note: 'See the mass and cell mass limit of other players in Endless. Passes stack and do not renew. Without one, opponents show no mass.',
  },
  {
    id: 'boosts',
    title: 'Life boosts',
    note: 'Single-use advantages for one Endless life: a bigger starting mass or faster growth from food. Arm them in your Collection; one use is spent when an Endless life begins.',
  },
  {
    id: 'rooms',
    title: 'Private room customization',
    note: 'Looks for the private rooms you host. Every guest plays by the same rules.',
  },
  {
    id: 'clans',
    title: 'Clan logos',
    note: 'One custom logo upload for a clan you lead. Catalog logos are bought with crystals in the clan panel.',
  },
  {
    id: 'vip',
    title: 'VIP membership',
    note: 'An optional monthly subscription. It renews each month until you cancel. Designs are cosmetic; payments count toward your Endless priority level.',
  },
]

export function sectionOf(offer: string): PremiumSection {
  if (offer.startsWith('crystals.')) return 'crystals'
  if (offer === 'bundle.starter') return 'starter'
  if (offer.startsWith('bundle.')) return 'bundles'
  if (offer === premiumPassOffer) return 'pass'
  if (offer.startsWith('scout.')) return 'scout'
  if (offer.startsWith('boost.')) return 'boosts'
  if (offer.startsWith('room.')) return 'rooms'
  if (offer.startsWith('clan.')) return 'clans'
  return 'vip'
}

export interface OfferContents {
  crystals: number
  items: Cosmetic[]
  /** Plain statements of what the purchase gives, for products without items. */
  lines: string[]
}
export function offerContents(offer: string): OfferContents {
  if (offer === premiumPassOffer)
    return {
      crystals: 0,
      items: [],
      lines: [
        'Unlocks the premium track of the current Battle Pass season.',
        'Premium tiers you have already reached unlock at once; claim them as you play.',
        'One-time purchase for this season. It does not renew.',
      ],
    }
  if (offer === vipOffer)
    return { crystals: 0, items: [], lines: membershipBenefits.map((b) => b.title) }
  const product = productsById.get(offer)
  const items = (product?.grant.items ?? [])
    .map((id) => cosmeticsById.get(id))
    .filter((c): c is Cosmetic => !!c)
  const lines =
    product && !product.grant.items?.length && !product.grant.crystals ? [product.description] : []
  return { crystals: product?.grant.crystals ?? 0, items, lines }
}

/** Highest rarity among an offer's designs, for its accent. */
const rarityRank = ['Common', 'Rare', 'Epic', 'Legendary', 'Mythic'] as const
export function offerRarity(contents: OfferContents) {
  let best = -1
  for (const item of contents.items) best = Math.max(best, rarityRank.indexOf(item.rarity))
  return best < 0 ? null : rarityRank[best]!
}

/**
 * Featured offers: purchasable and not yet owned, in a fixed order of usefulness. Nothing is
 * featured by urgency, discount or scarcity.
 */
const featuredOrder = ['bundle.starter', 'bundle.legendary', premiumPassOffer, 'crystals.pack-1200']
export function featuredOffers(offers: readonly CommercialOfferView[]) {
  return featuredOrder
    .map((id) => offers.find((o) => o.id === id))
    .filter((o): o is CommercialOfferView => !!o && o.purchasable && !o.owned)
    .slice(0, 3)
}

/**
 * The offers the shop lists: ones that can be bought now or are already owned. Unavailable options
 * are not shown, apart from development simulations.
 */
export function listedOffers(
  catalog: { enabled: boolean; offers: readonly CommercialOfferView[] } | null,
  simulated: ReadonlySet<string> = new Set(),
) {
  if (!catalog) return []
  return catalog.offers.filter(
    (o) => (catalog.enabled && (o.purchasable || o.owned)) || simulated.has(o.id),
  )
}

/** What a purchase commits to, said before the player continues to checkout. */
export function purchaseTerms(offer: CommercialOfferView, price: string) {
  if (offer.billing === 'monthly')
    return `${price} per month, charged now and then automatically each month until you cancel. Cancel any time from the membership page; benefits stay until the end of the month you paid for. Payments count toward your Endless priority level.`
  if (offer.id === premiumPassOffer)
    return `${price} once, for the current season only. It does not renew and does not carry over to later seasons.`
  if (offer.id.startsWith('scout.'))
    return `${price} once. The pass starts now, or when your current pass ends, and does not renew.`
  if (offer.id.startsWith('boost.'))
    return `${price} once, for one use in an Endless life. Unused boosts stay in your Collection.`
  const crystals = offerContents(offer.id).crystals
  return crystals > 0
    ? `${price} once. Crystals are in-game credits for cosmetics, clan logos and Endless arena packs: they cannot be transferred to another account or exchanged for cash.`
    : `${price} once.`
}

/** Said with every purchase: what arrives, when, and what the checkout page adds. */
export function deliveryTerms(tax: 'calculated-at-checkout' | 'none' | undefined) {
  return (
    'A digital item, added to your account as soon as the payment is confirmed.' +
    (tax === 'calculated-at-checkout'
      ? ' Any sales tax or VAT is calculated from your billing address and shown on the checkout page before you pay.'
      : '')
  )
}

/** The policies that apply to an offer, linked from its confirmation. */
export function offerPolicies(offer: CommercialOfferView): PolicyPage[] {
  const pages: PolicyPage[] = ['terms', 'refunds']
  if (offerContents(offer.id).crystals > 0) pages.push('virtual-currency')
  if (offer.billing === 'monthly') pages.push('subscriptions')
  return pages
}

export const billingNote: Record<CommercialOfferView['billing'], string> = {
  'one-time': 'One-time purchase',
  'per-season': 'Current season only',
  monthly: 'Billed monthly',
}
