import Stripe from 'stripe'
import { commercialOffers } from '@mutant-io/game-config'

/**
 * `pnpm payments:sandbox-setup`: creates, or finds again, one Stripe sandbox Product and Price per
 * released offer at the catalog amount, and prints the `STRIPE_SANDBOX_PRICE_IDS` JSON for them.
 * Sandbox only: it refuses anything but a test-mode key and never prints the key. Re-running it
 * reuses the Prices it made, found by their lookup key, so it is safe to repeat.
 *
 * Live Prices are never made by this script. The owner creates them in the live Dashboard.
 */
const key = process.env.STRIPE_SANDBOX_SECRET_KEY ?? ''
if (!/^(sk|rk)_test_/.test(key)) {
  console.error('STRIPE_SANDBOX_SECRET_KEY must be a test-mode key. Nothing was created.')
  process.exit(1)
}
const stripe = new Stripe(key)
const lookup = (offer: string) => 'mutant_' + offer.replace(/[^a-z0-9]+/g, '_')

async function main() {
  const offers = commercialOffers.filter((o) => o.released)
  // Stripe accepts at most 10 lookup keys per list request.
  const existing: Stripe.Price[] = []
  for (let i = 0; i < offers.length; i += 10) {
    const page = await stripe.prices.list({
      lookup_keys: offers.slice(i, i + 10).map((o) => lookup(o.id)),
      limit: 100,
      active: true,
    })
    existing.push(...page.data)
  }
  const ids: Record<string, string> = {}
  for (const offer of offers) {
    const found = existing.find(
      (p) =>
        p.lookup_key === lookup(offer.id) &&
        p.unit_amount === offer.amountMinor &&
        p.currency === offer.currency &&
        (p.recurring?.interval ?? null) === (offer.billing === 'monthly' ? 'month' : null),
    )
    if (found) {
      ids[offer.id] = found.id
      console.error(`${offer.id}: reusing ${found.id}`)
      continue
    }
    const product = await stripe.products.create({
      name: 'MUTANT.IO ' + offer.name,
      metadata: { offer: offer.id },
    })
    const price = await stripe.prices.create({
      product: product.id,
      unit_amount: offer.amountMinor,
      currency: offer.currency,
      tax_behavior: 'exclusive',
      lookup_key: lookup(offer.id),
      transfer_lookup_key: true,
      ...(offer.billing === 'monthly' ? { recurring: { interval: 'month' as const } } : {}),
      metadata: { offer: offer.id },
    })
    ids[offer.id] = price.id
    console.error(`${offer.id}: created ${price.id}`)
  }
  // Price IDs are not secret. This line is what STRIPE_SANDBOX_PRICE_IDS should hold.
  console.log(JSON.stringify(ids))
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Sandbox setup failed.'
  console.error(message.replace(/\b(sk|rk|pk)_(test|live)_\S+|whsec_\S+/g, '[redacted]'))
  process.exitCode = 1
})
