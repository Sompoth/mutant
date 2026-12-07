# Stripe Checkout integration (Stage 11.2)

**Status: implemented and tested locally. Not deployed. Payments remain disabled (`PAYMENTS_ENABLED=false`) everywhere, including production.**

No Stripe account, sandbox key or Stripe CLI exists on the development machine. Every check below ran against a local stand-in for the Stripe API, driven by the real `stripe` SDK. **No request has reached Stripe**, so the sandbox steps in section 9 are still to be done by the account owner.

This stage builds on [PAYMENT_ARCHITECTURE.md](PAYMENT_ARCHITECTURE.md) (Stage 11.1): orders, attempts, webhooks and fulfillment are unchanged. Stage 11.2 adds:

- the hardened checkout endpoint;
- server-side status retrieval and cancellation;
- start-up verification of the Stripe account;
- the shop's purchase flow and a purchase status screen.

## 1. SDK, API version and documentation

- **SDK:** the official `stripe` package **23.2.0** (already in [apps/server/package.json](apps/server/package.json) since 11.1). It pins API version **`2026-11-18.endive`** (`Stripe.API_VERSION`) and needs Node 20 or later. Production runs Node 22.
- **Changes driven by the docs** (read 2026-12-07):
  - **Payment-method restriction.** From API `2026-09-30.endive`, Checkout Sessions no longer accept `payment_method_types`. The [integration options](https://docs.stripe.com/payments/payment-methods/integration-options) page says to use `allowed_payment_method_types`, which "acts as a filter on the dynamically computed set of eligible payment methods". The SDK 23.2.0 types agree.
  - **Fulfillment.** "You can't rely on triggering fulfillment only from your checkout landing page" ([fulfillment](https://docs.stripe.com/checkout/fulfillment)). The webhook stays the primary path. The landing page may additionally trigger fulfillment after retrieving the session server-side, and the fulfillment function must be idempotent because it "might be called multiple times, possibly concurrently". Both are implemented.
  - **Expire.** [`POST /v1/checkout/sessions/:id/expire`](https://docs.stripe.com/api/checkout/sessions/expire) works only on `open` sessions and errors otherwise. The adapter then reads the session instead.
  - **Session expiry.** `expires_at` must be 30 minutes to 24 hours after creation. Ours is 60 minutes.
  - **Idempotency keys** ([idempotent requests](https://docs.stripe.com/api/idempotent_requests)): up to 255 characters; may be pruned after 24 hours; reuse with different parameters is an error.
  - **Customer creation.** `customer_creation` is allowed only in `payment` mode. Subscription mode creates a Customer by default.
- **Pages read:**
  - [sessions create](https://docs.stripe.com/api/checkout/sessions/create)
  - [session object](https://docs.stripe.com/api/checkout/sessions/object)
  - [quickstart](https://docs.stripe.com/checkout/quickstart)
  - [custom success page](https://docs.stripe.com/payments/checkout/custom-success-page)
  - [Apple Pay](https://docs.stripe.com/apple-pay)
  - [Google Pay](https://docs.stripe.com/google-pay)
  - [Link](https://docs.stripe.com/payments/link)
  - [testing](https://docs.stripe.com/testing)
  - [sandboxes](https://docs.stripe.com/sandboxes)
  - [upgrades](https://docs.stripe.com/upgrades)
- **Not available:** the payment-method-configurations page returned 404.

## 2. Checkout flow

```
Shop ─ Buy $4.99 ─► confirmation ("Buy 500 Crystals for $4.99?") ─► Continue to secure checkout
   │                                                   requestId = new UUID per confirmation
   ▼
POST /arena-net/payments/checkout {offer, quantity: 1, requestId}
   │  verified account · offer on sale · Stripe price verified · eligibility · limits
   │  order + attempt written (status open / creating)
   ▼
stripe.checkout.sessions.create(..., idempotencyKey "checkout-<attempt>")
   │  session checked: livemode, amount, currency, checkout.stripe.com URL
   ▼
browser → https://checkout.stripe.com/c/pay/cs_…   (card details are entered only here)
   │
   ├─ paid ─► Stripe webhook checkout.session.completed ─► fulfilled (once)
   │          and/or return to /?purchase=<order>&result=success
   │                └─ status screen polls GET /payments/orders/<order>
   │                   └─ server retrieves the session from Stripe ─► fulfilled (once)
   └─ back ─► /?purchase=<order>&result=cancel
                    └─ POST /payments/orders/<order>/cancel ─► Stripe session expired ─► "Checkout cancelled"
```

The browser's return address changes nothing. An order changes only when Stripe says so: either a signed webhook, or a session the server itself retrieved with its secret key.

## 3. Checkout endpoint validation

`POST /payments/checkout` ([http.ts](apps/server/src/payments/http.ts), [orders.ts](apps/server/src/payments/orders.ts)):

| Requirement                | Enforcement                                                                                                                                                                                                                                    |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Account identity           | Signed-in session (`authenticated_at` set, unexpired), an open profile and a verified identity row. Otherwise 401. Same-origin JSON guard (`X-Mutant-Request`, no cross-site fetch); 10 checkouts per 10 minutes per account.                  |
| Product availability       | Known offer (404), enabled in `commercial_products`, mapped to a Price ID in this mode and not flagged by setup verification (409). Retired products are not commercial offers (404).                                                          |
| Server-controlled price    | The client cannot send a price, currency or reward: any unknown field is 400. The amount comes from `commercial_products`. The Stripe Price is re-checked (10-minute cache) for amount, currency, interval, `active` and `livemode`.           |
| Currency                   | From the catalog (`usd`). The Stripe Price and the created session must report the same currency.                                                                                                                                              |
| Purchase quantity          | `quantity` may only be the number `1`. Larger amounts are separate offers. The session line item is always `quantity: 1`.                                                                                                                      |
| Existing ownership         | Under the profile row lock: an existing grant of the offer's entitlement refuses with 409 "You already own this." For VIP only an active, unrevoked period counts. The signed-in catalog marks owned offers, and the shop shows them as Owned. |
| Starter bundle eligibility | Once per account (`limit: account`): ownership check plus the exclusive-order index. Re-checked again at fulfillment, where a second paid order is held for review instead of granted.                                                         |
| Battle Pass season         | The season comes from the server calendar (current, or a named season that is announced or running), otherwise 409. The entitlement is `battle-pass.<season>`, once per season.                                                                |
| Payment mode               | Orders carry `mode`. Stripe Prices, created sessions, retrieved sessions and webhook events must all match the deployment's `livemode`. Keys are mode-checked at start-up.                                                                     |

**Before Checkout.** The order (`open`) and its attempt (`creating`) are committed **before** Stripe is called. A failed call marks both `failed` and frees the product; the player sees "Checkout is unavailable. No payment was taken."

**Stripe metadata** holds internal identifiers only: `order`, `offer` and `account` (random UUIDs), plus `client_reference_id = order`. No name, email, address or IP is sent. Stripe's hosted page collects the payer's email itself.

## 4. Repeated clicks, concurrency and nonrepeatable products

- **Client.** Each confirmation gets a fresh `requestId`. While the request is in flight the button is disabled and a ref guard drops further clicks. A failed request closes the confirmation, so a retry is a new request.
- **Same request again**, sequential or concurrent: `payment_orders(account, request_key)` is unique, so every copy returns the same order and Checkout URL. Copies that arrive while the first is still talking to Stripe wait for it, up to 15 s.
- **Nonrepeatable products from several tabs at once** (starter bundle, legendary bundle, room customization, premium pass per season, VIP):
  - requests serialize on the profile row lock;
  - the first creates the order;
  - the others find it, with its attempt still `creating`, wait, and receive the same page.

  Five simultaneous requests with different `requestId`s produced **one** Stripe session and one open order. This fixes a race found while planning: in 11.1, a second request could expire the first order while its session was still being created.

- **Stripe idempotency.** The create request carries `Idempotency-Key: checkout-<attempt UUID>`, which is one key per attempt and 44 characters long. A network retry by the SDK therefore cannot create a second session.
- **Unlimited offers** (crystal packs) allow at most three unpaid checkouts per account. Five simultaneous requests gave `200, 200, 200, 429, 429`.

## 5. Payment methods

- Sessions are created with `allowed_payment_method_types: ["card", "link"]`.
- **Cards and card wallets.** Apple Pay and Google Pay are card wallets enabled in the Dashboard. Stripe states that Apple Pay on hosted Checkout "works with no additional configuration". Google Pay "requires no additional code implementation". Domain registration applies to embedded forms, not hosted Checkout.
- **Link** is Stripe's wallet and "confirms all transactions immediately".
- **Delayed methods** (ACH and other bank debits, transfers, vouchers) are excluded by the filter even if they are switched on in the Dashboard. The 11.1 async-event handling stays in place for when they are supported.
- MUTANT.IO never collects card data. Purchases are a full-page redirect to `https://checkout.stripe.com/`. The client refuses any other address the server might return, and so does the server.
- **To be confirmed in the sandbox:** the docs do not say explicitly that Apple Pay and Google Pay appear under the `card` filter. Section 9 includes this check.

## 6. Return URLs and the purchase status screen

- `success_url`: `https://playmutant.io/?purchase=<order>&result=success`
- `cancel_url`: `https://playmutant.io/?purchase=<order>&result=cancel`

Both use the configured `PUBLIC_ORIGIN`. The production example is `https://playmutant.io`, and live mode requires HTTPS. The site has no SPA fallback in Caddy, so the screen is addressed by query parameters on `/`. The lobby opens a **Purchase status** dialog when these parameters are present, and removes them when it closes.

- **Status.** The screen polls `GET /payments/orders/<order>`: every 2 s for 20 s, then every 5 s, for up to 2 minutes.
  - Only the owner's signed-in session can read an order. Any other account gets 404, the same as for a missing order.
  - While the order is open, the server retrieves the session from Stripe, at most once every 4 s per attempt. If it is `complete` and `paid`, the order is fulfilled through the same transaction as the webhook.
  - Reloading the return page shows the result and cannot grant twice.
- **Cancel.** `result=cancel` calls `POST /payments/orders/<order>/cancel`. This expires the Stripe session, so a forgotten tab cannot pay later, and records the order as cancelled. If Stripe reports the session already paid, the order is fulfilled instead.
- **Expired sessions.** When Stripe expires an abandoned session, the webhook and the status read both mark the order `expired` and free nonrepeatable products for a new checkout.

## 7. Configuration and fail-safe behaviour

| Variable                                                       | Notes                                                                                                                                              |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PAYMENTS_ENABLED`                                             | `false` by default. With `false` no Stripe client exists, checkout, status, cancel and webhook return 404, and the shop shows "Not yet available". |
| `PAYMENT_MODE`                                                 | `sandbox` or `live`. Selects one variable set; the other is never read.                                                                            |
| `STRIPE_SANDBOX_SECRET_KEY` / `STRIPE_LIVE_SECRET_KEY`         | `sk_test_`/`rk_test_` or `sk_live_`/`rk_live_` only. The wrong prefix stops start-up.                                                              |
| `STRIPE_SANDBOX_WEBHOOK_SECRET` / `STRIPE_LIVE_WEBHOOK_SECRET` | The endpoint's `whsec_` signing secret.                                                                                                            |
| `STRIPE_SANDBOX_PRICE_IDS` / `STRIPE_LIVE_PRICE_IDS`           | JSON object, offer ID → Price ID (section 8). Unknown offers and reused Price IDs stop start-up.                                                   |
| `PUBLIC_ORIGIN`                                                | `https://playmutant.io`: return URLs and the expected webhook URL.                                                                                 |

All of these are server-only. The client bundle was scanned after the build: it contains no key, no `STRIPE_` name, no Stripe SDK and no Stripe API host, only the `checkout.stripe.com` origin check. Hosted Checkout needs no publishable key.

**Start-up verification** ([setup.ts](apps/server/src/payments/setup.ts)) runs after migrations, and again on the next checkout a minute after a failure.

- **Prices.** Every mapped Price must exist with `livemode` matching the mode, be active, and charge the catalog amount, currency and interval. A failing Price closes only its offer (409, "Not yet available").
- **Webhook endpoint.** An enabled endpoint at exactly `PUBLIC_ORIGIN/arena-net/payments/stripe/webhook` must subscribe to all 12 events and use API version `2026-11-18.endive`. If it is missing, or the endpoints cannot be read, all checkout is refused with 503 and nothing is listed as purchasable.

The outcome is logged as `payments_enabled`, or as `payments_setup_incomplete` with the problems listed (offer IDs and the URL only, never secrets).

## 8. Stripe Dashboard setup (sandbox first)

Do this in a **new sandbox** (Stripe now recommends general sandboxes over the legacy test-mode sandbox). Repeat it separately for live mode only after the owner decisions in [PAYMENT_ARCHITECTURE.md §11](PAYMENT_ARCHITECTURE.md). Sandbox and live objects have different IDs and never mix.

1. **Business details.** Settings → Business:
   - public name `MUTANT.IO`;
   - website `https://playmutant.io`;
   - support email;
   - statement descriptor (at most 22 characters, for example `PLAYMUTANT.IO`).
2. **Products and Prices.** Product catalog → Add product. Create one product per row, each with exactly one Price in **USD**, **standard pricing**, with no tiers, quantity adjustment or tax behaviour changes:

   | Offer ID (JSON key)   | Product name               | Price                   | Initially sold                           |
   | --------------------- | -------------------------- | ----------------------- | ---------------------------------------- |
   | `bundle.starter`      | Starter Bundle             | 1.99 one-time           | yes                                      |
   | `crystals.pack-500`   | 500 Crystals               | 4.99 one-time           | yes                                      |
   | `crystals.pack-1200`  | 1,200 Crystals             | 9.99 one-time           | yes                                      |
   | `crystals.pack-2600`  | 2,600 Crystals             | 19.99 one-time          | yes                                      |
   | `crystals.pack-7000`  | 7,000 Crystals             | 49.99 one-time          | no (disabled in the catalog)             |
   | `battle-pass.premium` | Premium Battle Pass        | 9.99 one-time           | yes (the season is chosen by the server) |
   | `bundle.legendary`    | Legendary Cosmetic Bundle  | 14.99 one-time          | yes                                      |
   | `room.customization`  | Private Room Customization | 2.99 one-time           | yes, but see §11 of the architecture     |
   | `membership.vip`      | VIP Membership             | 4.99 recurring, monthly | no (disabled in the catalog)             |
   - Optional: add metadata `offer=<offer ID>` to each Product for support searches.
   - Do not create coupons or promotion codes; Checkout opens with `allow_promotion_codes: false`.

3. **Price IDs.** Copy each Price ID (`price_…`) into one JSON value. **No Price IDs exist yet**; these are placeholders.

   ```
   STRIPE_SANDBOX_PRICE_IDS={"bundle.starter":"price_…","crystals.pack-500":"price_…","crystals.pack-1200":"price_…","crystals.pack-2600":"price_…","battle-pass.premium":"price_…","bundle.legendary":"price_…"}
   ```

   - Leave out offers that should not be sold yet. An unmapped offer shows "Not yet available".
   - Add `room.customization` only once its benefit exists.
   - Add `crystals.pack-7000` and `membership.vip` only after enabling them in the catalog.

4. **Payment methods.** Settings → Payments → Payment methods. Turn on **Cards**, **Apple Pay**, **Google Pay** and **Link**. Other methods may stay off; they cannot appear anyway (section 5).
5. **Checkout settings.** Settings → Checkout and Payment Links: branding (icon, colours) and the public links to terms, refund policy and privacy policy (still to be written; see the architecture document §11). Settings → Emails: successful-payment and refund receipts on.
6. **Webhook endpoint.** Developers → Webhooks → Add destination → Your account:
   - **URL:** `https://playmutant.io/arena-net/payments/stripe/webhook`
   - **API version:** `2026-11-18.endive`. It must match, or checkout stays closed.
   - **Events:**
     - `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`
     - `refund.created`, `refund.updated`
     - `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`
     - `invoice.paid`
     - `customer.subscription.updated`, `customer.subscription.deleted`
   - Reveal the **signing secret** → `STRIPE_SANDBOX_WEBHOOK_SECRET`.
7. **Restricted API key.** Developers → API keys → Create restricted key, named `mutant-io-server`:
   - **Checkout Sessions: Write** (create, retrieve, expire)
   - **Prices: Read**
   - **Webhook Endpoints: Read** (setup verification)
   - Everything else: None.

   Put it in `STRIPE_SANDBOX_SECRET_KEY`. If Stripe reports a missing permission during the sandbox test, add only that one. Never use the unrestricted secret key in the deployment. **Do not put any key in the repository, a commit, a chat or a log.**

8. **Server environment.** On the server, append the variables to the existing `production.env` by hand, after a backup. Never copy the example file over it.

   ```
   PAYMENTS_ENABLED=false            # stays false until the owner approves enabling
   PAYMENT_MODE=sandbox
   STRIPE_SANDBOX_SECRET_KEY=rk_test_…
   STRIPE_SANDBOX_WEBHOOK_SECRET=whsec_…
   STRIPE_SANDBOX_PRICE_IDS={…}
   ```

**Credentials summary.** The server needs exactly three Stripe values per mode: the restricted key, the webhook signing secret and the Price ID map. The publishable key is not used. Live values go in the `STRIPE_LIVE_*` variables, never in the sandbox ones; the server refuses a key from the other mode.

## 9. Sandbox verification (to be done)

These steps need the sandbox from section 8. They use test card numbers only, and no money moves.

1. **Account check.** With the sandbox variables exported in a shell (not committed), run:

   ```
   pnpm payments:sandbox-check
   pnpm payments:sandbox-check --session
   ```

   - The first command must print "Prices and webhook endpoint match this deployment."
   - The second also creates one real sandbox Checkout Session, prints its hosted URL and payment methods, then expires it.
   - The script refuses live mode and live keys, and redacts anything key-shaped from errors.

2. **Wallets.** Open a `--keep` session URL on desktop Chrome (Google Pay) and Safari (Apple Pay) to confirm that the wallets and Link appear under the `card`/`link` filter.
3. **Staging deployment.** On a staging deployment with `PAYMENTS_ENABLED=true` and `PAYMENT_MODE=sandbox`, buy each enabled offer with:
   - `4242 4242 4242 4242`: success;
   - `4000 0025 0000 3155`: 3-D Secure;
   - `4000 0000 0000 0002`: declined;
   - `4000 0000 0000 9995`: insufficient funds.

   Also cancel from the Checkout page, and leave a session to expire.

   Then confirm:
   - the dashboard webhook log shows 200 responses;
   - `payment_orders`, `payment_events` and `purchase_fulfillments` agree;
   - `pnpm db:reconcile` is clean.

## 10. Player experience

Captured at 1440×900 and 390×844 (2× scale, touch) by [checkout.spec.ts](tests/browser/checkout.spec.ts) against the Vite dev server with the WebGL renderer. Screenshots are in [docs/screenshots/stage-11-2-checkout/](docs/screenshots/stage-11-2-checkout/).

| State                | Behaviour                                                                                                                                                                              | Screenshot                 |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| Offers               | Price, billing (one-time, current season, per month), a Test mode badge in the sandbox, a note that card details are entered only on Stripe's page, and Owned for held limited offers. | (in confirm)               |
| Product confirmation | "Buy 500 Crystals for $4.99? You will continue to Stripe's secure checkout to pay." Focus moves to the confirm button. Cancel returns without contacting Stripe.                       | `checkout-confirm-*.png`   |
| Loading              | Button reads "Opening checkout…" and is disabled. A status line reads "Opening secure checkout…".                                                                                      | `checkout-loading-*.png`   |
| Secure redirect      | Full-page navigation to `https://checkout.stripe.com/…` only.                                                                                                                          | n/a (Stripe's page)        |
| Cancellation         | "Checkout cancelled. No payment was taken." The Stripe session is expired.                                                                                                             | `checkout-cancelled-*.png` |
| Failure              | "Checkout is unavailable. No payment was taken." The player stays in the shop. A guest sees "Sign in to a verified account to purchase."                                               | `checkout-failed-*.png`    |
| Pending confirmation | "Confirming your payment…" with item, price and short order reference. Updates by itself. After 2 minutes: "Still waiting for confirmation", with Check again.                         | `checkout-pending-*.png`   |
| Success              | "Purchase complete. Starter Bundle is on your account." The wallet updates on close.                                                                                                   | `checkout-complete-*.png`  |
| Return to shop       | Button on every state. Clears the return parameters and opens the shop.                                                                                                                | —                          |

Other states have their own copy: review ("needs a manual check… will be refunded"), refunded, disputed, an expired session, and someone else's order ("not found on the signed-in account").

The dialog closes with Escape, and the narrow viewport has no horizontal overflow.

## 11. Tests

All of the following use isolated PostgreSQL schemas in the local Docker database and the stand-in Stripe API ([fake-stripe.ts](apps/server/test/fake-stripe.ts)). The stand-in accepts `sk_test_` keys only. It reproduces the behaviour checkout relies on:

- idempotency-key replay, and the error when a key is reused with different parameters;
- rejection of `payment_method_types`;
- expiry only from `open`;
- `livemode` on every object;
- the webhook endpoint list.

Webhooks are signed with the SDK's own test helper and verified by production code.

**[stripe-checkout.test.ts](apps/server/test/stripe-checkout.test.ts)** has 15 tests over real HTTP and the real SDK:

| Requested case        | Covered by                                                                                                                                                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Valid checkout        | Exact Stripe parameters: mode, price, quantity 1, `allowed_payment_method_types` card and link, no legacy or price parameters, metadata only `order`/`offer`/`account`, return URLs, idempotency key, expiry. Order row. |
| Grant only on proof   | The success URL alone grants nothing. Server retrieval fulfils once. Two webhook redeliveries change nothing. The ledger reconciles. Webhook-only fulfilment also works.                                                 |
| Invalid products      | Unknown, retired, disabled and malformed offers; no Stripe call made.                                                                                                                                                    |
| Unauthorized accounts | No cookie, guest, signed in but unverified, verified but not signed in, closed account, forged cookie. Another account's order status and cancel give 404.                                                               |
| Manipulated prices    | Client `amountMinor`, `price`, `currency`, `quantity` (10, 0, "1") and `crystals` are refused. A Dashboard price change gives 409. A session for the wrong amount is expired, and the order is marked failed.            |
| Repeated clicks       | The same `requestId` sequentially and six times concurrently gives one order, one URL and one Stripe create.                                                                                                             |
| Concurrent requests   | Five tabs buying the starter bundle get one session. Crystal packs give 3 × 200 and 2 × 429. Once owned, the item is refused and the catalog marks it owned.                                                             |
| Season eligibility    | An unknown season is refused. The pass is sold for the current season, then refused for the same season.                                                                                                                 |
| Cancellation          | The Stripe session is expired and cannot be paid. A repeat cancel is harmless. The product is freed. Payment before cancel fulfils.                                                                                      |
| Expired sessions      | The status read reports expired, not cancelled. The expiry webhook is then ignored, and a new checkout works.                                                                                                            |
| Stripe outage         | 503 "No payment was taken", and the order is failed.                                                                                                                                                                     |
| Configuration         | Missing webhook endpoint, missing events, wrong API version or a live-mode price all keep checkout closed. Live keys are refused.                                                                                        |

**[payments.test.ts](apps/server/test/payments.test.ts)** has the 14 Stage 11.1 tests, updated for the new provider contract, the return URLs and migration 19.

**[checkout.spec.ts](tests/browser/checkout.spec.ts)** has 2 tests, each run on desktop and mobile. Playwright intercepts `checkout.stripe.com` and sends the browser back to the real `success_url` or `cancel_url`, as Stripe would. The tests cover:

- guest refusal;
- confirmation, keyboard focus and cancel;
- the loading state and impatient clicks (one Stripe create);
- cancellation on Stripe;
- pending, then complete;
- reload without a second grant;
- Owned in the shop;
- Stripe outage;
- a paid crystal pack reaching the wallet;
- another account's order, and closing with Escape.

**Migration 19** is additive:

- `payment_orders.request_key` (uuid), with a unique index per account;
- `payment_attempts.checked_at`.

A version-17 database with data migrates to 19 with identical balances, inventory, ledger, grants and ratings.

## 12. Verification run

Run on the Windows 11 workstation, Node 20.18, PostgreSQL in Docker:

| Command             | Result                                                                                                                  |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `pnpm format:check` | pass                                                                                                                    |
| `pnpm lint`         | pass                                                                                                                    |
| `pnpm typecheck`    | pass                                                                                                                    |
| `pnpm test`         | 63 files, **630 / 630** pass (615 before this stage)                                                                    |
| `pnpm build`        | pass. The client bundle was scanned and contains no Stripe secret, SDK or API host.                                     |
| `pnpm test:e2e`     | **126 passed**, 2 skipped (desktop-only cases skipped on mobile, unchanged), 34 min. Includes the 4 new checkout cases. |

Not run:

- **Real Stripe sandbox:** no account or keys exist (section 9).
- **`pnpm profile:latency`:** no prediction, interpolation or wire change.
- **Load harness:** no room throughput change. The status endpoint is rate-limited to 240 reads per 10 minutes per account, and its Stripe reads are throttled to one per 4 s per attempt.

## 13. Limitations and follow-ups

- **Stripe sandbox and wallets.** Nothing has been verified against Stripe itself (section 9). This includes whether Apple Pay and Google Pay are offered under the `card` filter.
- **Stand-in fidelity.** The stand-in reproduces only the documented behaviours listed in section 11. Stripe's real error texts and rate limits were not exercised.
- **Webhook secret rotation** still means a restart, because the server reads one secret.
- **Owner decisions** from [PAYMENT_ARCHITECTURE.md §11](PAYMENT_ARCHITECTURE.md) (refund rules for currency, crystal sinks, legal pages, tax) remain open, and block live payments.
- **No receipt history or subscription management** (customer portal) yet.
- **Deployment.** Not deployed. Production is unchanged. Enabling sandbox payments on a public deployment needs owner approval, and live payments need the items above.

## 14. Files

- **Server:**
  - [payments/provider.ts](apps/server/src/payments/provider.ts)
  - [stripe-provider.ts](apps/server/src/payments/stripe-provider.ts)
  - [orders.ts](apps/server/src/payments/orders.ts)
  - [http.ts](apps/server/src/payments/http.ts)
  - [setup.ts](apps/server/src/payments/setup.ts) (new)
  - [sandbox-check.ts](apps/server/src/payments/sandbox-check.ts) (new)
  - [schema.ts](apps/server/src/payments/schema.ts) (migration 19)
  - [progression/schema.ts](apps/server/src/progression/schema.ts)
  - [index.ts](apps/server/src/index.ts)
- **Client:**
  - [network/payments.ts](apps/client/src/network/payments.ts) (new)
  - [PremiumOffers.tsx](apps/client/src/ui/PremiumOffers.tsx) (new)
  - [PurchaseStatus.tsx](apps/client/src/ui/PurchaseStatus.tsx) (new)
  - [Shop.tsx](apps/client/src/ui/Shop.tsx)
  - [Lobby.tsx](apps/client/src/ui/Lobby.tsx)
  - [shop.css](apps/client/src/ui/shop.css)
- **Tests:**
  - [fake-stripe.ts](apps/server/test/fake-stripe.ts) (new)
  - [stripe-checkout.test.ts](apps/server/test/stripe-checkout.test.ts) (new)
  - [payments.test.ts](apps/server/test/payments.test.ts)
  - [database.ts](apps/server/test/database.ts)
  - [checkout.spec.ts](tests/browser/checkout.spec.ts) (new)
- **Docs and configuration:**
  - [PAYMENT_ARCHITECTURE.md](PAYMENT_ARCHITECTURE.md)
  - [.env.example](.env.example)
  - [production.env.example](deploy/production.env.example)
  - [package.json](package.json) (`payments:sandbox-check`)
