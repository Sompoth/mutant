import {
  cosmeticsById,
  premiumPassOffer,
  productsById,
  type Cosmetic,
} from '@mutant-io/game-config'
import type { CommercialOfferView } from '../network/payments'

/**
 * How the premium store groups server offers. Prices and availability always come from the server
 * catalog; this module only decides where an offer is shown and lists what its product grants, from
 * the same product registry the server fulfils from.
 */
export type PremiumSection = 'crystals' | 'starter' | 'bundles' | 'pass' | 'rooms' | 'vip'
export const premiumSections: { id: PremiumSection; title: string; note: string }[] = [
  {
    id: 'crystals',
    title: 'Crystal packs',
    note: 'Purchased crystals buy designs in this shop. Coins are earned by playing and cannot be bought.',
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
    note: 'The premium reward track of the current season. Rewards are claimed by playing.',
  },
  {
    id: 'rooms',
    title: 'Private room customization',
    note: 'Looks for the private rooms you host. Every guest plays by the same rules.',
  },
  {
    id: 'vip',
    title: 'VIP membership',
    note: 'A future monthly membership with profile flair. Cosmetic only.',
  },
]

export function sectionOf(offer: string): PremiumSection {
  if (offer.startsWith('crystals.')) return 'crystals'
  if (offer === 'bundle.starter') return 'starter'
  if (offer.startsWith('bundle.')) return 'bundles'
  if (offer === premiumPassOffer) return 'pass'
  if (offer.startsWith('room.')) return 'rooms'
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
        'Tier rewards, including crystals and designs, are claimed as you level up.',
      ],
    }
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

export const billingNote: Record<CommercialOfferView['billing'], string> = {
  'one-time': 'One-time purchase',
  'per-season': 'Current season only',
  monthly: 'Billed monthly',
}
