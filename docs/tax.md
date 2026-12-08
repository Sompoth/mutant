# Tax preparation

MUTANT.IO sells digital items: crystal packs, cosmetic bundles, a season's premium Battle Pass and, when approved, a monthly VIP membership. This page lists what has to be decided and configured before tax is collected. It is preparation, not tax advice. Whether and where tax is owed depends on the operator's business and its customers, and has to be confirmed with a tax adviser.

**Current state:** tax collection is **off** (`STRIPE_TAX_ENABLED=false`). Prices are shown and charged as listed, with no tax added. Stripe Tax is a paid Stripe service and must not be turned on without the owner's approval.

Do not assume digital goods are tax-exempt. Many US states, the EU, the UK and other jurisdictions tax digital goods, in-game currency or subscriptions, often from the first sale to a resident consumer.

## What the code supports

- `STRIPE_TAX_ENABLED=true` (server-only, default `false`) adds `automatic_tax: { enabled: true }` to every Checkout Session. Checkout then requires a billing address, and saves it to an existing Stripe customer, so Stripe can calculate tax.
- The setup check refuses any mapped Price whose `tax_behavior` is not `inclusive` or `exclusive` while tax is enabled. That offer is unavailable until the Price is fixed, because Stripe Tax cannot calculate tax for it.
- Revenue is recorded before tax. `payment_orders.amount_minor` is the catalog price; `amount_total_minor` is what the customer was charged, tax included. Refunds are limited by the charged total. Analytics revenue excludes tax (see [analytics.md](analytics.md#commerce)).
- The checkout confirmation says that tax, if any, is calculated from the billing address and shown on Stripe's page before payment. The catalog response reports `tax: "calculated-at-checkout"` or `"none"`.
- Membership invoices are created by Stripe Billing. With Stripe Tax enabled on the subscription's Checkout, later invoices are taxed the same way. Existing subscriptions created before tax was enabled are not changed automatically.

## Decisions for the owner

1. **Business information.** The legal seller (person or company), its registered address (Stripe Tax uses it as the origin address), and any tax registration or VAT numbers. These go into the Stripe Dashboard (Settings → Tax) and onto the policy pages. None is recorded in this repository.
2. **Where to register.** Which jurisdictions require registration, from where the business is based and where buyers are. Stripe's tax monitoring shows sales per jurisdiction against thresholds, but registration itself is filed with each tax authority. Add each registration in the Stripe Dashboard; Stripe Tax collects only where a registration exists.
3. **Product tax codes.** Choose a tax code for each Stripe Product from Stripe's published list of product tax codes, with the tax adviser. Crystal packs (in-game currency), cosmetic bundles, the season pass and the membership may need different codes. Do not pick a code because it is untaxed. The repository does not set codes; they are set on the Products in the Dashboard, or as the account's default code.
4. **Price display.** Set `tax_behavior` on every Price:
   - `exclusive`: the shop price is before tax and Checkout adds tax. This is usual in the US.
   - `inclusive`: the shop price already includes tax and the seller's net varies by jurisdiction. This is usual for EU and UK consumers.

   A Price's tax behavior cannot be changed after it is used. Create new Prices and update `STRIPE_*_PRICE_IDS` if needed. The shop shows catalog prices in US dollars, so with `exclusive` prices the player sees tax first on Stripe's page.

5. **Refunds and tax.** A refund returns money up to the charged total, tax included. Confirm with the adviser, and in Stripe's tax reports, how refunded sales are reported and whether tax already remitted must be reclaimed.
6. **Records.** Keep Stripe's tax reports for each filing period. Purchase records are kept after account deletion for this reason (see the privacy page's retention section).

## Turning it on (after approval)

1. Complete Settings → Tax in the Stripe Dashboard for the mode in use: origin address, registrations and default tax code. Do this in the sandbox first.
2. Set a tax code on each Product and a tax behavior on each mapped Price.
3. Set `STRIPE_TAX_ENABLED=true` and restart. `pnpm payments:sandbox-check` and the server log list any offer the setup check refused.
4. Buy each offer in the sandbox with addresses in a few registered jurisdictions and check the tax line on Checkout and on the invoice.
5. Update the Terms of Service "Prices, payment and delivery" section to say how tax is shown.
