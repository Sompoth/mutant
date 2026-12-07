/**
 * Stable product identifiers for Stage 11 payments. Stage 10 records no real-money price and offers
 * no checkout. A payment provider's fulfillment event names one of these IDs, and the server's
 * fulfillment adapter applies its entitlement exactly once.
 */
export type EntitlementType =
  | 'currency'
  | 'cosmetic'
  | 'bundle'
  | 'season-pass'
  | 'membership'
  | 'room-customization'
export interface ProductGrant {
  crystals?: number
  coins?: number
  items?: readonly string[]
  /** Days of access for time-bound entitlements. */
  days?: number
}
export interface ProductDefinition {
  id: string
  name: string
  type: EntitlementType
  description: string
  grant: ProductGrant
  /** One grant per account, such as a starter bundle. */
  oncePerAccount?: boolean
}

export const productRegistry: readonly ProductDefinition[] = [
  {
    id: 'crystals.pack-80',
    name: 'Crystal Pouch',
    type: 'currency',
    description: '80 crystals for cosmetic purchases.',
    grant: { crystals: 80 },
  },
  {
    id: 'crystals.pack-420',
    name: 'Crystal Cache',
    type: 'currency',
    description: '420 crystals for cosmetic purchases.',
    grant: { crystals: 420 },
  },
  {
    id: 'crystals.pack-1000',
    name: 'Crystal Vault',
    type: 'currency',
    description: '1,000 crystals for cosmetic purchases.',
    grant: { crystals: 1000 },
  },
  {
    id: 'bundle.starter',
    name: 'Starter Bundle',
    type: 'bundle',
    description: 'Reef Lattice, Ember Core, Bubble Wake and 60 crystals.',
    grant: { crystals: 60, items: ['reef-lattice', 'ember-core', 'bubble-wake'] },
    oncePerAccount: true,
  },
  {
    id: 'cosmetic.abyssal-bloom',
    name: 'Abyssal Bloom',
    type: 'cosmetic',
    description: 'The Mythic Abyssal Bloom skin.',
    grant: { items: ['abyssal-bloom'] },
  },
  {
    id: 'cosmetic.aurora-film',
    name: 'Aurora Film',
    type: 'cosmetic',
    description: 'The Mythic Aurora Film membrane.',
    grant: { items: ['aurora-film'] },
  },
  {
    id: 'membership.cosmetic-30',
    name: 'Field Patron · 30 days',
    type: 'membership',
    description: 'A patron badge frame and profile flair for 30 days. Cosmetic only.',
    grant: { days: 30 },
  },
  {
    id: 'room.aurora-lighting',
    name: 'Private room aurora lighting',
    type: 'room-customization',
    description: 'Aurora lighting for private rooms you host.',
    grant: {},
  },
]
/** Battle Pass premium uses `battle-pass.<season>`. See `premiumPassProduct`. */
export const productPrefixes = ['battle-pass.'] as const
export const productsById = new Map(productRegistry.map((p) => [p.id, p]))
