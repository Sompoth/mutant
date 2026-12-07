import { describe, expect, it } from 'vitest'
import { commercialOffers, productsById } from '@mutant-io/game-config'
import type { CommercialOfferView } from '../network/payments'
import { featuredOffers, offerContents, premiumSections, sectionOf } from './premium-catalog'

const view = (id: string, extra: Partial<CommercialOfferView> = {}): CommercialOfferView => {
  const o = commercialOffers.find((c) => c.id === id)!
  return {
    id,
    name: o.name,
    amountMinor: o.amountMinor,
    currency: o.currency,
    billing: o.billing,
    limit: o.limit,
    purchasable: true,
    owned: false,
    ...extra,
  }
}

describe('premium catalog presentation', () => {
  it('places every commercial offer in exactly one listed section', () => {
    const sections = new Set(premiumSections.map((s) => s.id))
    for (const offer of commercialOffers) expect(sections.has(sectionOf(offer.id))).toBe(true)
    // Every required storefront section has at least one offer.
    for (const s of premiumSections)
      expect(
        commercialOffers.some((o) => sectionOf(o.id) === s.id),
        s.id,
      ).toBe(true)
  })

  it('lists exactly what the fulfilled product grants', () => {
    for (const offer of commercialOffers) {
      const contents = offerContents(offer.id)
      const product = productsById.get(offer.id)
      if (!product) continue
      expect(contents.crystals).toBe(product.grant.crystals ?? 0)
      expect(contents.items.map((i) => i.id)).toEqual(product.grant.items ?? [])
    }
    expect(offerContents('bundle.starter').items).toHaveLength(3)
  })

  it('features only purchasable offers the player does not own, without urgency', () => {
    const offers = commercialOffers.map((o) => view(o.id))
    expect(featuredOffers(offers).map((o) => o.id)).toEqual([
      'bundle.starter',
      'bundle.legendary',
      'battle-pass.premium',
    ])
    const owned = offers.map((o) =>
      o.id === 'bundle.starter'
        ? { ...o, owned: true }
        : o.id === 'bundle.legendary'
          ? { ...o, purchasable: false }
          : o,
    )
    expect(featuredOffers(owned).map((o) => o.id)).toEqual([
      'battle-pass.premium',
      'crystals.pack-1200',
    ])
  })
})
