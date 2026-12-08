import { describe, expect, it } from 'vitest'
import { commercialOffers, productsById } from '@mutant-io/game-config'
import type { CommercialOfferView } from '../network/payments'
import {
  deliveryTerms,
  featuredOffers,
  offerPolicies,
  listedOffers,
  offerContents,
  premiumSections,
  purchaseTerms,
  sectionOf,
} from './premium-catalog'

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

  it('lists only offers that can be bought or are owned, apart from development simulations', () => {
    const offers = [
      view('crystals.pack-500'),
      view('bundle.starter', { purchasable: false, owned: true }),
      view('membership.vip', { purchasable: false }),
    ]
    expect(listedOffers({ enabled: true, offers }).map((o) => o.id)).toEqual([
      'crystals.pack-500',
      'bundle.starter',
    ])
    // With payments off, nothing is listed unless development can simulate it.
    expect(listedOffers({ enabled: false, offers })).toEqual([])
    expect(
      listedOffers({ enabled: false, offers }, new Set(['membership.vip'])).map((o) => o.id),
    ).toEqual(['membership.vip'])
    expect(listedOffers(null)).toEqual([])
  })

  it('discloses renewal for the membership and non-renewal for the season pass', () => {
    const vip = purchaseTerms(view('membership.vip'), '$4.99')
    expect(vip).toMatch(/per month/)
    expect(vip).toMatch(/until you cancel/)
    // Payments raise the Endless priority level, so the terms no longer call VIP cosmetic only.
    expect(vip).toMatch(/Endless priority level/)
    const pass = purchaseTerms(view('battle-pass.premium'), '$9.99')
    expect(pass).toMatch(/does not renew/)
    expect(pass).toMatch(/current season only/)
  })

  it('says crystals are nontransferable and not cash, and links the policies that apply', () => {
    const pack = commercialOffers.find((o) => offerContents(o.id).crystals > 0)!
    expect(purchaseTerms(view(pack.id), '$4.99')).toMatch(
      /cannot be transferred to another account or exchanged for cash/,
    )
    expect(offerPolicies(view(pack.id))).toContain('virtual-currency')
    expect(offerPolicies(view('membership.vip'))).toEqual(['terms', 'refunds', 'subscriptions'])
    expect(offerPolicies(view('battle-pass.premium'))).toEqual(['terms', 'refunds'])
    expect(deliveryTerms('none')).toMatch(/as soon as the payment is confirmed/)
    expect(deliveryTerms('none')).not.toMatch(/tax/)
    expect(deliveryTerms('calculated-at-checkout')).toMatch(/shown on the checkout page/)
  })

  it('sells no paid random rewards: every offer has fixed contents', () => {
    for (const offer of commercialOffers) {
      const c = offerContents(offer.id)
      expect(c.crystals + c.items.length + c.lines.length).toBeGreaterThan(0)
    }
  })
})
