/**
 * Stable product identifiers and what each one grants. A product ID never changes meaning: a
 * changed grant gets a new ID, and the old one is marked `retired` so recorded grants still
 * resolve. Real-money prices live in `commercialOffers` (commerce.ts), not here. The server's
 * fulfillment adapter applies a product's entitlement exactly once per order.
 */
export type EntitlementType =
  | 'currency'
  | 'cosmetic'
  | 'bundle'
  | 'season-pass'
  | 'membership'
  | 'room-customization'
  | 'clan-logo'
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
  /** Superseded by another ID. Never offered again; kept so recorded grants still resolve. */
  retired?: true
}

export const productRegistry: readonly ProductDefinition[] = [
  {
    id: 'crystals.pack-80',
    name: 'Crystal Pouch',
    type: 'currency',
    description: '80 crystals for cosmetic purchases.',
    grant: { crystals: 80 },
    retired: true,
  },
  {
    id: 'crystals.pack-420',
    name: 'Crystal Cache',
    type: 'currency',
    description: '420 crystals for cosmetic purchases.',
    grant: { crystals: 420 },
    retired: true,
  },
  {
    id: 'crystals.pack-1000',
    name: 'Crystal Vault',
    type: 'currency',
    description: '1,000 crystals for cosmetic purchases.',
    grant: { crystals: 1000 },
    retired: true,
  },
  {
    id: 'crystals.pack-500',
    name: '500 Crystals',
    type: 'currency',
    description: '500 crystals for cosmetic purchases.',
    grant: { crystals: 500 },
  },
  {
    id: 'crystals.pack-1200',
    name: '1,200 Crystals',
    type: 'currency',
    description: '1,200 crystals for cosmetic purchases.',
    grant: { crystals: 1200 },
  },
  {
    id: 'crystals.pack-2600',
    name: '2,600 Crystals',
    type: 'currency',
    description: '2,600 crystals for cosmetic purchases.',
    grant: { crystals: 2600 },
  },
  {
    id: 'crystals.pack-7000',
    name: '7,000 Crystals',
    type: 'currency',
    description: '7,000 crystals for cosmetic purchases.',
    grant: { crystals: 7000 },
  },
  {
    id: 'bundle.legendary',
    name: 'Legendary Cosmetic Bundle',
    type: 'bundle',
    description: 'Quasar Heart, Void Collapse and Founder Helix.',
    grant: { items: ['quasar-heart', 'void-collapse', 'founder-helix'] },
    oncePerAccount: true,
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
    retired: true,
  },
  {
    id: 'membership.vip',
    name: 'VIP Membership',
    type: 'membership',
    description: 'VIP profile flair while the subscription is active. Cosmetic only.',
    // Each paid billing period grants access until that period ends.
    grant: {},
  },
  {
    id: 'room.aurora-lighting',
    name: 'Private room aurora lighting',
    type: 'room-customization',
    description: 'Aurora lighting for private rooms you host.',
    grant: {},
    retired: true,
  },
  {
    id: 'room.customization',
    name: 'Private Room Customization',
    type: 'room-customization',
    description: 'Lighting and arena themes for private rooms you host. Cosmetic only.',
    grant: {},
    oncePerAccount: true,
  },
  {
    id: 'clan.custom-logo',
    name: 'Custom Clan Logo',
    type: 'clan-logo',
    description: 'One custom logo upload for a clan you lead. Moderators remove offensive logos.',
    // Each grant is one upload credit. See `clanRules.customLogoProduct`.
    grant: {},
  },
]
/** Battle Pass premium uses `battle-pass.<season>`. See `premiumPassProduct`. */
export const productPrefixes = ['battle-pass.'] as const
export const productsById = new Map(productRegistry.map((p) => [p.id, p]))
