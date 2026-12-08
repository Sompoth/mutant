# Payment architecture (Stage 11.1, checkout 11.2, fulfillment 11.3)

Status: **implemented and tested against isolated development databases. Not deployed. Payments are disabled by default, and no real charge has been made.** No Stripe account, key or price exists in this repository or in production.

MUTANT.IO sells cosmetics, crystals, the premium Battle Pass and a membership through Stripe's hosted Checkout. Card details are entered on Stripe's page and never reach our servers. The server decides every price and every reward. Stripe tells us only that money arrived, and paid access is granted through the same economy code the game already uses.

## 1. What already existed, and what is reused

| Existing piece                                                     | Where                                                | Reused for                                                                                                                                  |
| ------------------------------------------------------------------ | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Coin and crystal balances on `profiles`, nonnegative by constraint | migration 1                                          | Crystal packs credit them. No new balance exists.                                                                                           |
| Append-only `currency_ledger` with idempotency keys                | `progression/ledger.ts`                              | Every crystal credit from a purchase (`product-fulfillment`, `product-duplicate`). `pnpm db:reconcile` covers it.                           |
| `inventory` and `equipment`                                        | migration 1                                          | Bundle designs.                                                                                                                             |
| Product registry with stable IDs and entitlement types             | `game-config/src/products.ts`                        | What each offer grants.                                                                                                                     |
| `entitlement_grants` and `entitlement_revocations` (append-only)   | migrations 6 and 13                                  | Every paid grant. These are the commercial entitlements. A view, `commercial_entitlements`, joins them to orders. No parallel table exists. |
| `fulfillProduct` and `grantPremiumPass`                            | `progression/shop.ts`, `progression/entitlements.ts` | The only way an order grants anything. They now also run inside a caller's transaction (`fulfillProductIn`, `grantPremiumPassIn`).          |
| Premium Battle Pass reads grants for `battle-pass.<season>`        | `progression/battle-pass.ts`                         | A paid pass is an ordinary grant. The pass interface needs no change.                                                                       |
| Verified identities (`identities`) and signed-in sessions          | Stage 8 social schema                                | Only a signed-in, verified account can buy.                                                                                                 |
| Rate limiter, same-origin JSON request guard                       | `social/auth.ts`, `progression/service.ts`           | Checkout requests.                                                                                                                          |
| Development purchase simulation (`BATTLE_PASS_DEV_GRANTS`)         | `progression/service.ts`                             | Unchanged. Still refused in production.                                                                                                     |

Migration 18 adds tables only. It changes no existing row: a test migrates a version-17 database with balances, inventory, ledger rows, grants and a duel rating, and checks that their fingerprint is identical afterwards and that reconciliation is clean.

## 2. Product definitions

All prices are **proposed** and configurable. Amounts are stored as integer cents (`amount_minor`), never as floating-point numbers. Each offer ID is stable: once sold, an ID never changes meaning. A changed grant gets a new ID.

| Offer ID              | Name                       | Price (USD) | `amount_minor` | Billing    | Limit                       | Enabled at seeding | Grants                                                            |
| --------------------- | -------------------------- | ----------: | -------------: | ---------- | --------------------------- | ------------------ | ----------------------------------------------------------------- |
| `bundle.starter`      | Starter Bundle             |        1.99 |            199 | one-time   | once per account            | yes                | Reef Lattice, Ember Core, Bubble Wake and 60 crystals             |
| `crystals.pack-500`   | 500 Crystals               |        4.99 |            499 | one-time   | none                        | yes                | 500 crystals                                                      |
| `crystals.pack-1200`  | 1,200 Crystals             |        9.99 |            999 | one-time   | none                        | yes                | 1,200 crystals                                                    |
| `crystals.pack-2600`  | 2,600 Crystals             |       19.99 |           1999 | one-time   | none                        | yes                | 2,600 crystals                                                    |
| `crystals.pack-7000`  | 7,000 Crystals             |       49.99 |           4999 | one-time   | none                        | **no**             | 7,000 crystals                                                    |
| `battle-pass.premium` | Premium Battle Pass        |        9.99 |            999 | per season | once per account per season | yes                | Entitlement `battle-pass.<season>`                                |
| `bundle.legendary`    | Legendary Cosmetic Bundle  |       14.99 |           1499 | one-time   | once per account            | yes                | Quasar Heart, Void Collapse and Founder Helix (proposed contents) |
| `room.customization`  | Private Room Customization |        2.99 |            299 | one-time   | once per account            | yes                | Entitlement `room.customization`                                  |
| `membership.vip`      | VIP Membership             |  4.99/month |            499 | monthly    | one active per account      | **no**             | Entitlement `membership.vip` for each paid month                  |

- Offers and proposed prices: [commerce.ts](packages/game-config/src/commerce.ts). What each offer grants: [products.ts](packages/game-config/src/products.ts).
- Migration 18 seeds them into `commercial_products`. Later price or availability changes go through a new migration and append a `commercial_product_changes` row. The client never supplies a price.
- The earlier, never-sold IDs `crystals.pack-80`, `-420`, `-1000`, `membership.cosmetic-30` and `room.aurora-lighting` are marked `retired`. They are no longer listed, but they still resolve so any development grant stays valid.
- A design already owned through a bundle is credited at its listed price, as before.
- The Battle Pass offer is one price reused every season. The order records the season, and the entitlement is `battle-pass.<season>`. It can be bought from the season's announcement until its end.

## 3. Database schema (migration 18)

| Table                        | Purpose                                                        | Integrity                                                                                                                                                                                   |
| ---------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `commercial_products`        | Offer, price, currency, billing, limit, enabled                | Amount is an integer from 50 to 100000. Currency is three lowercase letters.                                                                                                                |
| `commercial_product_changes` | History of every price or availability value                   | Append-only (trigger).                                                                                                                                                                      |
| `commercial_price_mappings`  | Offer → Stripe Price ID per mode, with last verification       | Primary key (product, mode, provider). A Price ID maps to one offer per mode.                                                                                                               |
| `payment_customers`          | Account → Stripe customer per mode                             | One customer per account, provider and mode, and the reverse.                                                                                                                               |
| `payment_orders`             | One purchase: account, offer, season, amount, currency, status | Amount snapshot at creation. Unique partial index on `exclusive_key` allows one live order per limited offer and account (and season). Payment intent and subscription are unique per mode. |
| `payment_attempts`           | Each Checkout session opened for an order                      | One open attempt per order. A session belongs to one attempt.                                                                                                                               |
| `payment_events`             | Every verified webhook event applied                           | Primary key (provider, mode, event ID): an event is applied once.                                                                                                                           |
| `purchase_fulfillments`      | Which order produced which entitlement grant                   | One fulfillment per one-time order. One per subscription invoice. Append-only.                                                                                                              |
| `payment_refunds`            | Refunds reported by Stripe                                     | Primary key per refund. Linked to the order through its payment intent.                                                                                                                     |
| `payment_disputes`           | Disputes and their status                                      | Primary key per dispute.                                                                                                                                                                    |
| `payment_subscriptions`      | Subscription status and current period                         | Primary key per subscription. Older updates never overwrite newer ones.                                                                                                                     |
| `commercial_entitlements`    | View: paid grants with their order and any revocation          | Reads `entitlement_grants`, `entitlement_revocations`, `purchase_fulfillments` and `payment_orders`.                                                                                        |

Every table carries `mode` (`sandbox` or `live`), so sandbox and live records never mix even in one database. Schema source: [payments/schema.ts](apps/server/src/payments/schema.ts).

## 4. Order lifecycle

```
                 checkout request (verified account, offer ID only)
                                  │
                                  ▼
   ┌──────── open ◄── reused while its Checkout page is still valid
   │          │
   │          ├─ checkout.session.expired ─────────────► expired
   │          ├─ checkout.session.async_payment_failed ► failed
   │          ├─ Checkout could not be created ─────────► failed (no payment taken)
   │          │
   │          ▼ checkout.session.completed (payment_status=paid)
   │        paid ── amount or currency differs ────────► review
   │          │
   │          ▼ fulfillProductIn, in the same transaction
   │      fulfilled ── grant refused (already owned, season ended) ► review
   │          │
   │          ├─ refunds reach the full amount ────────► refunded     (grants revoked)
   │          ├─ charge.dispute.created ───────────────► disputed
   │          │        ├─ dispute won ─────────────────► fulfilled
   │          │        └─ dispute lost ────────────────► charged-back (grants revoked)
   │          └─ partial refund: recorded, status unchanged
   └─ a payment that completes after expiry is still recorded as paid, then fulfilled or held for review
```

- **Checkout.** `POST /payments/checkout` accepts `{ "offer": "<id>" }`, an optional `"season"` for the pass, an optional `"quantity": 1` and an optional `"requestId"` (a UUID per confirmation). Any other field or value (price, currency, a quantity other than 1, reward) is refused with 400. The server checks:
  - the offer is enabled and mapped to a Stripe Price in this mode;
  - the Stripe Price is active, recurring or one-time as expected, and charges exactly the catalog amount and currency;
  - the account is verified and the session is signed in;
  - the purchase limit allows it.

  It then writes the order and an attempt, and only after that asks Stripe for a Checkout session. The created session must report this mode's `livemode`, the order's amount and currency, and a `https://checkout.stripe.com/` URL; otherwise it is expired at once and the order fails.

- **Setup verification (11.2).** At start-up, and again a minute after a failed check, the server confirms that every mapped Price exists in this mode at the catalog amount, and that one enabled webhook endpoint for `PUBLIC_ORIGIN` receives every subscribed event in API version `2026-11-18.endive`. Until the webhook check passes, checkout answers 503 and the catalog lists nothing as purchasable. A wrong price closes only that offer.

- **Idempotency.** The Checkout session request carries the attempt UUID as its Stripe idempotency key. The client's `requestId` is stored on the order (unique per account), so a repeated click or retried request returns the same order and page. A limited offer with an open, unexpired page returns that page instead of creating a second payment. A concurrent request for a limited offer whose page is still being created waits for it (up to 15 s) and shares it.
- **Unlimited offers.** Crystal packs allow at most three unpaid checkouts per account at a time, and checkout requests are rate-limited to 10 per 10 minutes per account.
- **Return.** Stripe returns the player to `https://playmutant.io/?purchase=<order>&result=success` or `&result=cancel`, which opens the purchase status screen. The return itself grants nothing.
  - `GET /payments/orders/<id>` is readable only by the order's owner. While the order is open, it retrieves the Checkout Session from Stripe server-side (at most every 4 s per attempt) and applies a completed or expired session through the same transition as the webhook, recorded as event `retrieved:<session>:<status>:<paid>`. A later webhook for the same change is then a no-op.
  - `POST /payments/orders/<id>/cancel` expires the open Stripe session, so a stale tab cannot pay later, and marks the order expired with reason `cancelled`. If Stripe reports the session already paid, the order is fulfilled instead.
- **Subscriptions.** VIP access is granted per paid invoice (`invoice.paid`), until that billing period ends. Cancelling stops renewal. Access already paid for runs to the end of its period.

## 5. Payment provider interface

[provider.ts](apps/server/src/payments/provider.ts) is the boundary between payment processing and gameplay or economy logic.

```ts
interface PaymentProvider {
  readonly name: 'stripe'
  readonly mode: 'sandbox' | 'live'
  readonly apiVersion: string
  createCheckout(request: CheckoutRequest): Promise<CheckoutSession> // hosted page URL
  retrieveCheckout(session: string): Promise<CheckoutSnapshot> // status screen (11.2)
  expireCheckout(session: string): Promise<CheckoutSnapshot> // cancellation (11.2)
  retrievePrice(id: string): Promise<ProviderPrice> // amount and mode verification
  webhookEndpoints(): Promise<WebhookEndpointView[]> // setup verification (11.2)
  parseWebhook(rawBody: Buffer, signature: string | undefined): Promise<PaymentEvent>
}
```

`PaymentEvent` is a plain, provider-neutral record:

- `checkout-completed`, `checkout-async-succeeded`, `checkout-async-failed`, `checkout-expired`
- `refund`, `dispute`
- `invoice-paid`, `subscription-changed`
- `ignored`

Only [stripe-provider.ts](apps/server/src/payments/stripe-provider.ts) imports the Stripe SDK. Rooms, the simulation, the client and the economy never see Stripe objects.

- **SDK:** the official `stripe` package 23.2.0. It needs Node 20 or later (production runs Node 22), has no runtime dependencies, and pins Stripe API version `2026-11-18.endive`.
- **Release notes:** 23.0.0 removed `payment_method_types` from Checkout parameters and made webhook verification always apply the default timestamp tolerance. Stripe's docs state that from API `2026-09-30.endive` Checkout Sessions take `allowed_payment_method_types` instead; Stage 11.2 sends `["card", "link"]`.

## 6. Fulfillment architecture

Stage 11.3 turns `payment_events` into a durable inbox ([PURCHASE_FULFILLMENT_REPORT.md](PURCHASE_FULFILLMENT_REPORT.md)):

1. **Receive.** After signature verification, the normalized event is committed as `pending`, with its payload, before any processing. If the event is already there, the answer is `duplicate`.
2. **Confirm with Stripe.** A paid checkout event is replaced by Stripe's own current record of the session, retrieved with its line items, outside any transaction.
3. **Apply, in one transaction.**
   - Claim the inbox row (`FOR UPDATE SKIP LOCKED`).
   - Lock the order. The Checkout session must belong to one of the order's attempts.
   - Check mode, amount, currency, exactly one line item of the order's own Price, quantity 1, and the metadata order.
   - Grant through `fulfillProductIn`.
   - Record `purchase_fulfillments`, and mark the order `fulfilled` and the event `applied`.
4. **On any failure** the transaction rolls back, the attempt is counted, and a retry is scheduled (15 s doubling to 1 h, without limit). The webhook still answers 200 (`queued`), because the event is safe in the inbox. A background job in the server process retries due events, and recovers events left behind by a crash at start-up.

Unique constraints are the last gate: the event key, one fulfillment per order, one per invoice, and the grant's own UUID.

The simulation tick never waits on payments. Fulfillment uses the shared database pool like other account requests, and a connected player sees the new balance on their next account read.

## 7. Configuration

Server-only environment variables. None is ever sent to the browser. Hosted Checkout needs no publishable key.

| Variable                                                       | Default   | Meaning                                                                                                                     |
| -------------------------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------- |
| `PAYMENTS_ENABLED`                                             | `false`   | Anything but `true` or `false` stops start-up. When false, no provider object exists and only the catalog route answers.    |
| `PAYMENT_MODE`                                                 | `sandbox` | `sandbox` or `live`. Selects which variable set below is read. The other set is ignored.                                    |
| `STRIPE_SANDBOX_SECRET_KEY` / `STRIPE_LIVE_SECRET_KEY`         | empty     | Must start `sk_test_`/`rk_test_` or `sk_live_`/`rk_live_` respectively. A key from the wrong mode stops start-up.           |
| `STRIPE_SANDBOX_WEBHOOK_SECRET` / `STRIPE_LIVE_WEBHOOK_SECRET` | empty     | The endpoint's `whsec_` signing secret.                                                                                     |
| `STRIPE_SANDBOX_PRICE_IDS` / `STRIPE_LIVE_PRICE_IDS`           | empty     | JSON object, offer ID → `price_…`. An unknown offer or a Price ID used twice stops start-up. An unmapped offer is not sold. |
| `PAYMENT_CHECKOUT_ENABLED`                                     | `true`    | `false` pauses new purchases only. Webhooks, fulfillment, refunds and reconciliation keep running (11.3).                   |
| `PUBLIC_ORIGIN`                                                | existing  | Return URLs. Live mode requires HTTPS and `NODE_ENV=production`.                                                            |

The variables are listed in [.env.example](.env.example) and [production.env.example](deploy/production.env.example), and passed through [compose.production.yaml](compose.production.yaml) with safe defaults. **Production's `production.env` has not been changed.** To prepare it later, append these lines to the existing file by hand. Never copy the example file over it.

## 8. Stripe account configuration required

Do these in a **Stripe sandbox** first. Nothing here has been done yet, and none of it should be done in live mode before the decisions in section 11 are made.

1. **Account.** Create the Stripe account and a sandbox. Under business settings, set:
   - public business name: MUTANT.IO
   - support email
   - statement descriptor: for example `PLAYMUTANT.IO`, at most 22 characters
   - the public website `https://playmutant.io`
2. **Products and prices** (Product catalog). Create one Product per offer in section 2, each with one Price:
   - Currency USD.
   - One-time prices for every offer except VIP, with unit amounts exactly as in the `amount_minor` column (199, 499, 999, 1999, 4999, 999, 1499, 299).
   - VIP: a recurring price, monthly, 499.
   - Leave quantity adjustment off.
   - Do not create coupons or promotion codes: Checkout is opened with promotion codes disabled.
   - Optional: put the offer ID in each Product's metadata (`offer=crystals.pack-500`) for support searches.
3. **Price mapping.** Copy each Price ID into `STRIPE_SANDBOX_PRICE_IDS`, for example `{"bundle.starter":"price_…","crystals.pack-500":"price_…",…}`. On every checkout the server verifies that the Stripe Price is active and charges exactly the catalog amount. A price edited in the dashboard therefore makes that offer unavailable, not mispriced.
4. **API key.** Create a **restricted key** for the server. The code calls only:
   - `checkout.sessions.create`, `.retrieve` and `.expire` (Checkout Sessions: write);
   - `prices.retrieve` (Prices: read);
   - `webhookEndpoints.list` (Webhook Endpoints: read), for setup verification.

   Checkout creates customers and subscriptions on Stripe's side. If Stripe reports a missing permission during the sandbox test, add only that one. Put the key in `STRIPE_SANDBOX_SECRET_KEY`.

5. **Webhook endpoint** (Developers → Webhooks → Add destination):
   - URL: **`https://playmutant.io/arena-net/payments/stripe/webhook`**
   - API version: `2026-11-18.endive`, the version the SDK pins.
   - Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `refund.created`, `refund.updated`, `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`, `invoice.paid`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`.
   - Copy the signing secret into `STRIPE_SANDBOX_WEBHOOK_SECRET`.
6. **Checkout settings.**
   - Payment methods (11.2): sessions are created with `allowed_payment_method_types: ["card", "link"]`, which filters whatever the Dashboard enables. Turn on Cards, Apple Pay, Google Pay and Link. Delayed methods (bank debits, transfers, vouchers) cannot appear even if enabled.
   - Branding: name, icon and colours.
   - Public details: the links to the terms of service, refund policy and privacy policy. The terms and refund policy do not exist yet (section 11).
   - Emails: turn on successful-payment receipts and refund emails.
7. **Disputes and Radar.** Keep Radar's default rules. Turn on email notifications for disputes and failed payouts.
8. **Tax.** Decide whether to register for and enable Stripe Tax (section 11). The code does not request automatic tax today. Enabling it later changes the Checkout request, not the order model, because amounts are compared before tax.
9. **Live mode, later.** Activate the account: business verification, bank account and 2FA for every user. Then:
   - recreate the products and prices in live mode;
   - add a **separate** live webhook endpoint with its own signing secret;
   - create a live restricted key;
   - fill the `STRIPE_LIVE_*` variables.

   Sandbox and live keys, prices and secrets never mix: the server refuses a key from the other mode.

## 9. Proposed public webhook endpoint

`https://playmutant.io/arena-net/payments/stripe/webhook`

- **Caddy.** The [Caddyfile](deploy/Caddyfile) gives this one path a 64 KB body limit. Every other `/arena-net/*` path stays at 4 KB, because Stripe events often exceed 4 KB. The route is checked with `caddy adapt`: it is ordered before the general game route.
- **Server.** It reads at most 64 KB and verifies the `Stripe-Signature` header against the exact raw bytes before parsing anything. Answers:
  - 200: event applied, or a duplicate;
  - 400: bad signature, or the event's live/test mode does not match the deployment;
  - 503: retry later;
  - 500: retry.
- **Payments disabled.** The endpoint answers 404, as do checkout, order status and cancel. `GET /payments/catalog` lists the proposed prices with `purchasable: false`.

## 10. Security requirements

Implemented and tested:

- **No card data.** Hosted Checkout only. The server never receives card numbers and stores no payment-method details, only Stripe object IDs and amounts.
- **The server owns prices and rewards.** Checkout accepts an offer ID (and a season) and refuses any other field. Amount, currency, Price ID, season and entitlement come from server records. The Stripe Price itself is verified against the catalog amount.
- **Verified webhooks only.** Signature check with the endpoint secret over the raw body, including Stripe's timestamp tolerance. A forged, unsigned, re-signed-with-another-secret or altered body is rejected, and nothing is recorded. The event's `livemode` must match the deployment mode.
- **Exactly-once fulfillment.**
  - The event primary key is the first gate.
  - The order row lock serializes deliveries.
  - One fulfillment per order, and one per invoice, are enforced by unique indexes.
  - Once-per-account products are re-checked under the profile lock.
  - All of this is one transaction.
- **Only verified accounts can buy.** A signed-in session of an account with a verified identity is required, so a guest who clears their cookie cannot lose a purchase. Checkout requests use the existing same-origin JSON guard and a per-account rate limit.
- **Secrets.** Secrets are server-only environment values, absent from the repository, the client bundle and logs. Payment log lines carry the event type, outcome and mode only.
- **Sandbox and live are separated** by variable names, key prefixes, the `livemode` check and a `mode` column on every record.
- **Disabled by default.** A bad value stops the server from starting rather than running half-configured.

Required before live payments:

- Owner approval and the legal items in section 11.
- A Content-Security-Policy header is still recommended for the site. Hosted Checkout is a full-page redirect, so it needs no CSP exception.
- 2FA on the Stripe account, restricted keys, and a rotation procedure for the secret key and webhook secret. Stripe allows two webhook secrets during rotation, but the server reads one, so rotation means a short restart.
- A monitoring alert on `payment_error` log lines and on orders in `review`.
- A support procedure for `review` orders: refund in the Stripe dashboard. The refund event then revokes access automatically.

## 11. Decisions needed from the owner

- **Refund and chargeback policy for currency.**
  - What happens now: a full refund or a lost dispute revokes the order's entitlements, which covers premium pass access, VIP periods and room customization. Crystals already credited and designs already granted are **not** taken back.
  - Options: debit unspent crystals up to the amount granted and record any shortfall; remove granted designs; or restrict the account.
  - Terms of sale must state the chosen rule.
- **Crystal sinks versus pack sizes.** Crystals currently buy only three Mythic designs, 370 crystals in total. The premium pass adds 40 crystals.
  - The smallest pack (500) already buys everything crystals can buy.
  - Packs of 1,200–7,000 need more crystal-priced items, or different sizes, before they are fair to sell.
- **Legendary bundle contents.** The proposed contents are the three Legendary designs. Today these can also be bought with 410 earned coins.
- **VIP and room customization.** The entitlements are recorded, but neither has an in-game effect yet. Their benefits must exist before they are sold. VIP is disabled at seeding for this reason, and room customization should stay unmapped until then.
- **Legal and tax.**
  - Purchase terms and a refund policy, including consumer withdrawal rights for digital content in the EU and UK.
  - The privacy page needs payment processing added. It also still has a placeholder contact address.
  - Age requirements, and whether to register for VAT or sales tax and use Stripe Tax.
- **Regional availability**, if any countries should be excluded.

## 12. Not in Stage 11.1

- Done in Stage 11.2: the shop's purchase flow, the purchase status screen and server-side status retrieval. See [STRIPE_CHECKOUT_REPORT.md](STRIPE_CHECKOUT_REPORT.md).
- A receipt history view.
- Subscription management (cancel or update card) would use Stripe's customer portal, which is not configured.
- Operator commands for price changes, enabling offers and listing `review` orders.
- An alert integration.

## 13. Verification

Run on the Windows workstation against PostgreSQL in Docker. Each suite used its own new schema, so no shared or production database was touched. No request reached Stripe: the tests sign real Stripe-format events with the SDK's own test helper and verify them with the production code path. Checkout creation and price lookup use a recording test provider.

[payments.test.ts](apps/server/test/payments.test.ts), 14 tests:

- **Catalog:** every offer, price and default; whole-cent amounts; floating-point amounts refused.
- **Configuration:** off by default; wrong-mode keys, missing webhook secrets, unknown offers and duplicate Price IDs refused; live mode requires production and HTTPS.
- **Who can buy:** guests refused; client-supplied price, quantity and rewards refused; non-JSON refused; disabled and unknown offers refused.
- **Price verification:** a changed amount, currency or inactive price refuses checkout.
- **Checkout failure:** recorded, takes no payment and doesn't block a retry.
- **Webhook rejection:** forged, unsigned, tampered and wrong-mode webhooks are rejected and leave no record.
- **Exactly once:** six concurrent deliveries give one fulfillment; a second event type for the same session grants nothing.
- **Holds:** an amount mismatch is held for review; a session from another order is refused.
- **Delayed and expired:** delayed payment, async failure, expiry, and reuse of an open page.
- **Purchase limits:**
  - Legendary bundle once per account.
  - Premium pass for the current season. The Battle Pass then reports premium, and a second purchase is refused.
- **Refunds and disputes:** partial and full refunds; dispute opened, then lost, with access revoked.
- **Subscriptions:** VIP subscription with an invoice arriving before checkout completion (503, then applied); period grant; duplicate; cancellation.
- **Disabled:** routes return 404 and the catalog is listed as unavailable.
- **Migration:** a version-17 database with data migrates to 19 with identical balances, inventory, ledger, grants and ratings; reconciliation is clean.

Stage 11.2 adds [stripe-checkout.test.ts](apps/server/test/stripe-checkout.test.ts) and [checkout.spec.ts](tests/browser/checkout.spec.ts). They drive the real `stripe` SDK against a local stand-in for the Stripe API; see [STRIPE_CHECKOUT_REPORT.md](STRIPE_CHECKOUT_REPORT.md).

Workspace checks: see the stage summary for the exact commands and results.
