import type { EntitlementType } from '@mutant-io/game-config'

export interface StoreCollectionView {
  id: string
  name: string
  description: string
  startsAt: string
  /** Null for a permanent listing. A listed end date is the real end of availability. */
  endsAt: string | null
  items: string[]
  featured: string[]
  /** `season` marks the active season's own catalog. */
  source: 'season' | 'scheduled'
}
export interface ShopItemView {
  id: string
  price: number
  currency: 'coins' | 'crystals'
  owned: boolean
  equipped: boolean
  /** Collections currently listing this design. Owned designs stay usable when this is empty. */
  listedIn: string[]
}
export interface ProductView {
  id: string
  name: string
  type: EntitlementType
  description: string
  /** Stage 10 never offers real-money checkout. */
  checkout: 'unavailable'
}
export interface ShopView {
  serverTime: string
  coins: number
  crystals: number
  collections: StoreCollectionView[]
  items: ShopItemView[]
  products: ProductView[]
  /** True only on a development server with simulated purchases enabled. */
  developmentPurchases: boolean
}
