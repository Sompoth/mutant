import { battlePassDefaults } from './battle-pass.js'
import { productsById } from './products.js'

/**
 * Real-money offers (Stage 11). These are proposed, configurable values: migration 18 seeds them
 * into `commercial_products`, and later changes go through a versioned migration or the operator
 * command, never through a client request. Amounts are integer minor units (cents for USD).
 */
export type Billing = 'one-time' | 'per-season' | 'monthly'
/** `account`: once per account. `season`: once per account per season. `none`: unlimited. */
export type PurchaseLimit = 'none' | 'account' | 'season'
export interface CommercialOffer {
  /** Stable offer ID. Orders, provider price mappings and analytics use it. */
  id: string
  name: string
  /** Price in minor units of `currency`. */
  amountMinor: number
  /** ISO 4217, lowercase as payment providers report it. */
  currency: 'usd'
  billing: Billing
  limit: PurchaseLimit
  /** Offered when the catalog is first seeded. Operators can change it later. */
  enabledByDefault: boolean
  /**
   * False while the game cannot deliver what the offer promises. An unreleased offer is never listed
   * in the shop and never sold, even with a provider price mapped. Its records stay for history.
   */
  released: boolean
}

/** The offer that sells the premium Battle Pass. Its entitlement is `battle-pass.<season>`. */
export const premiumPassOffer = 'battle-pass.premium'

export const commercialOffers: readonly CommercialOffer[] = [
  offer('bundle.starter', 'Starter Bundle', 199, 'one-time', 'account', true),
  offer('crystals.pack-500', '500 Crystals', 499, 'one-time', 'none', true),
  offer('crystals.pack-1200', '1,200 Crystals', 999, 'one-time', 'none', true),
  offer('crystals.pack-2600', '2,600 Crystals', 1999, 'one-time', 'none', true),
  offer('crystals.pack-7000', '7,000 Crystals', 4999, 'one-time', 'none', false),
  offer(premiumPassOffer, 'Premium Battle Pass', 999, 'per-season', 'season', true),
  offer('bundle.legendary', 'Legendary Cosmetic Bundle', 1499, 'one-time', 'account', true),
  // Hidden until private rooms apply the entitlement (see PREMIUM_SHOP_UI_REPORT.md).
  offer(
    'room.customization',
    'Private Room Customization',
    299,
    'one-time',
    'account',
    false,
    false,
  ),
  offer('membership.vip', 'VIP Membership', 499, 'monthly', 'account', false),
  offer('clan.custom-logo', 'Custom Clan Logo', 299, 'one-time', 'none', true),
  // Endless advantages bought with money. The shop and terms say so.
  offer('scout.1d', 'Scout Pass · 1 day', 99, 'one-time', 'none', true),
  offer('scout.7d', 'Scout Pass · 1 week', 299, 'one-time', 'none', true),
  offer('scout.30d', 'Scout Pass · 1 month', 799, 'one-time', 'none', true),
  offer('scout.90d', 'Scout Pass · 3 months', 1999, 'one-time', 'none', true),
  offer('boost.start-500', 'Head Start · 500 mass', 99, 'one-time', 'none', true),
  offer('boost.start-1000', 'Head Start · 1,000 mass', 199, 'one-time', 'none', true),
  offer('boost.start-2000', 'Head Start · 2,000 mass', 399, 'one-time', 'none', true),
  offer('boost.growth-2x', 'Growth Surge · 2×', 99, 'one-time', 'none', true),
  offer('boost.growth-3x', 'Growth Surge · 3×', 199, 'one-time', 'none', true),
  offer('boost.growth-5x', 'Growth Surge · 5×', 399, 'one-time', 'none', true),
]
/** Offers added after the first catalog seed. Their migrations insert them once. */
export const lateOffers = commercialOffers.filter(
  (o) => o.id.startsWith('scout.') || o.id.startsWith('boost.'),
)
function offer(
  id: string,
  name: string,
  amountMinor: number,
  billing: Billing,
  limit: PurchaseLimit,
  enabledByDefault: boolean,
  released = true,
): CommercialOffer {
  return { id, name, amountMinor, currency: 'usd', billing, limit, enabledByDefault, released }
}
/** Offers the shop may list. Prices and availability still come from the server catalog. */
export const releasedOffer = (id: string) => commercialOffersById.get(id)?.released === true
export const commercialOffersById = new Map(commercialOffers.map((o) => [o.id, o]))

/** The product whose grant an order fulfils. Only the Battle Pass depends on the season. */
export function entitlementProduct(offerId: string, season: string | null) {
  if (offerId === premiumPassOffer) {
    if (!season) throw Error('A premium Battle Pass order names its season.')
    return battlePassDefaults.productPrefix + season
  }
  return offerId
}

/** Catalog integrity, checked by tests and before seeding. Returns problems, empty when valid. */
export function commercialCatalogProblems(offers: readonly CommercialOffer[] = commercialOffers) {
  const problems: string[] = []
  const seen = new Set<string>()
  for (const o of offers) {
    if (seen.has(o.id)) problems.push(o.id + ' is listed twice')
    seen.add(o.id)
    if (!/^[a-z0-9][a-z0-9.-]{1,59}$/.test(o.id)) problems.push(o.id + ' has an invalid ID')
    if (!Number.isSafeInteger(o.amountMinor) || o.amountMinor < 50 || o.amountMinor > 100_000)
      problems.push(o.id + ' needs a whole minor-unit amount between 50 and 100000')
    if ((o.billing === 'per-season') !== (o.id === premiumPassOffer))
      problems.push(o.id + ' billing does not match its entitlement')
    if (!o.released && o.enabledByDefault) problems.push(o.id + ' is unreleased but enabled')
    if (o.billing === 'per-season' && o.limit !== 'season')
      problems.push(o.id + ' must be limited to once per season')
    if (o.id === premiumPassOffer) continue
    const product = productsById.get(o.id)
    if (!product) problems.push(o.id + ' has no product definition')
    else if (product.retired) problems.push(o.id + ' is retired')
    else if (product.oncePerAccount && o.limit !== 'account')
      problems.push(o.id + ' is once per account in the product registry')
  }
  return problems
}
