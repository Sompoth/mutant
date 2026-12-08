# Stage 11 release: real-money monetization

Stage 11 adds real-money purchases to MUTANT.IO: a server-owned commercial catalog, Stripe hosted Checkout, verified webhooks with durable fulfillment, premium entitlements and the VIP membership, refunds and disputes, policy pages and commerce analytics. This report records what was verified with real Stripe sandbox payments, what was deployed and what still blocks live sales.

**Status:** deployed to https://playmutant.io with real-money payments **disabled**. No live Stripe configuration exists and no real charge has been made. Live activation is a separate, owner-approved procedure ([docs/payments-activation.md](docs/payments-activation.md)).

Stage documents: [11.1 architecture](PAYMENT_ARCHITECTURE.md) · [11.3 fulfillment](PURCHASE_FULFILLMENT_REPORT.md) · [11.5 entitlements](PREMIUM_ENTITLEMENTS_REPORT.md) · [11.6 operations](PAYMENT_OPERATIONS_REPORT.md) · [11.7 security and compliance](PAYMENT_SECURITY_AND_COMPLIANCE_REPORT.md) · [payments](docs/payments.md) · [refunds](docs/refund-policy.md) · [tax](docs/tax.md)

## 1. Products

Amounts are USD cents in `packages/game-config/src/commerce.ts`. Migration 18 seeds them into `commercial_products`; the server reads prices only from its own records.

| Offer                 | Name                       | Price       | Billing    | Limit            | Default                             |
| --------------------- | -------------------------- | ----------- | ---------- | ---------------- | ----------------------------------- |
| `bundle.starter`      | Starter Bundle             | $1.99       | one-time   | once per account | on                                  |
| `crystals.pack-500`   | 500 Crystals               | $4.99       | one-time   | none             | on                                  |
| `crystals.pack-1200`  | 1,200 Crystals             | $9.99       | one-time   | none             | on                                  |
| `crystals.pack-2600`  | 2,600 Crystals             | $19.99      | one-time   | none             | on                                  |
| `crystals.pack-7000`  | 7,000 Crystals             | $49.99      | one-time   | none             | off                                 |
| `battle-pass.premium` | Premium Battle Pass        | $9.99       | per season | once per season  | on                                  |
| `bundle.legendary`    | Legendary Cosmetic Bundle  | $14.99      | one-time   | once per account | on                                  |
| `membership.vip`      | VIP Membership             | $4.99/month | monthly    | one active       | off; also gated by `VIP_MEMBERSHIP` |
| `room.customization`  | Private Room Customization | $2.99       | one-time   | once per account | unreleased: never listed or sold    |

An offer is sold only when it is enabled in the database, released, and mapped to a Stripe Price whose amount, currency and interval match the catalog.

## 2. Architecture and data flow

- **Checkout.** The client sends an offer ID, season and a request ID. The server checks the account (signed in, verified email or Google identity, not restricted), creates a `payment_orders` row and a Stripe hosted Checkout Session with an idempotency key. Stripe metadata holds internal IDs only. The browser never sees a Stripe key.
- **Webhook.** `POST /arena-net/payments/stripe/webhook` (Caddy strips `/arena-net`; 64 KB limit). The raw body is signature-verified before parsing, written to a durable inbox keyed by event ID and acknowledged. A worker drains the inbox every 15 s; events that arrive out of order are retried.
- **Fulfillment.** One transaction per order or invoice: verified payment record, a single `purchase_fulfillments` row, the entitlement grants and the currency ledger entries. Redelivery and replay change nothing.
- **Reconciliation.** Every 10 minutes open orders are compared with Stripe. Paid sessions are fulfilled once and abandoned ones expired. `payments/reconcile.js` runs the same comparison by hand.
- **Operations.** Refunds (typed confirmation, payment owners only), disputes, economy reversals and support cases, all in the append-only audit log. The checkout pause in the admin portal is the kill switch.
- **Isolation.** One mode (sandbox or live) per deployment. `mode` is stored on every order, refund, dispute and period. Events from the other mode are refused. Analytics never count sandbox payments as revenue.

Code: `apps/server/src/payments/` (config, provider, Stripe provider, orders, jobs, reconcile, operations, reversal, membership, setup, HTTP). Client: `apps/client/src/ui/PremiumStore.tsx`, `PurchaseHistory.tsx`, `Membership.tsx`, `PassPurchase.tsx`, `apps/client/src/admin/Payments.tsx`.

## 3. Stripe configuration

Exact live settings, including the restricted key permissions, are in [docs/payments-activation.md §1](docs/payments-activation.md#1-what-the-stripe-live-account-needs).

- **API version:** `2026-11-18.endive`, pinned by the server's Stripe SDK. The webhook endpoint must use the same version.
- **Webhook URL:** `https://playmutant.io/arena-net/payments/stripe/webhook`
- **Events (13):** `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `refund.created`, `refund.updated`, `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`, `invoice.paid`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`.
- **Prices:** one Price per approved offer at the catalog amount, in `STRIPE_LIVE_PRICE_IDS`. The VIP Price is recurring monthly.
- **Start-up check:** in live mode the server verifies every mapped Price and the single enabled endpoint (URL, events, API version) before it opens checkout. Until they match, the log shows `payments_setup_incomplete`.
- **Sandbox Prices:** `pnpm payments:sandbox-setup` creates or reuses one test-mode Product and Price per released offer (lookup key `mutant_<offer>`) and prints the `STRIPE_SANDBOX_PRICE_IDS` JSON. It refuses a live key.

## 4. Migrations

Production moves from schema 17 to 25. Every step is additive: new tables, new nullable or defaulted columns, and indexes. Nothing existing is dropped or rewritten.

| Version | Stage | Change                                                                                           |
| ------- | ----- | ------------------------------------------------------------------------------------------------ |
| 18      | 11.1  | `commercial_products`, `payment_orders`, `payment_events`, `purchase_fulfillments`; seeds offers |
| 19      | 11.2  | Checkout request keys (one order per confirmation)                                               |
| 20      | 11.3  | Durable webhook inbox and reconciliation state                                                   |
| 21      | admin | Admin portal: admins, append-only audit log, settings (checkout pause), reports                  |
| 22      | 11.4  | Disables unreleased offers                                                                       |
| 23      | 11.5  | Membership: `payment_subscriptions`, `subscription_periods`                                      |
| 24      | 11.6  | `payment_refunds`, `payment_disputes`, `economy_reversals`, support cases                        |
| 25      | 11.7  | `amount_total_minor` (charged total including tax) and commerce indexes                          |

**Production rehearsal (December 8, 2026 00:56 UTC).**

- The pre-activation checkpoint was restored into a separate `mutant_rehearsal` database on the VPS and migrated with the new image.
- Schema went 17 → 25 in under a second, including container start.
- Afterwards the 179 open profiles, 2,196 coins held, 0 crystals and 183 inventory rows were the same as before, and the ledger had no mismatches.
- The rehearsal database was then dropped.

## 5. Real Stripe sandbox verification

`pnpm sandbox:stripe` ([tests/sandbox/stripe-sandbox.ts](tests/sandbox/stripe-sandbox.ts)) runs every scenario against **real Stripe test mode**:

- the game server and client run locally on an isolated throwaway PostgreSQL schema, so no real player inventory is involved;
- Checkout is Stripe's real hosted page, driven by Playwright;
- webhooks are real Stripe events forwarded by the Stripe CLI (`stripe listen`) and verified with the CLI's signing secret;
- payments use only Stripe's official test cards: `4242 4242 4242 4242` (success), `4000 0000 0000 0002` (decline) and `4000 0027 6000 3184` (3D Secure).

`STRIPE_SANDBOX_WEBHOOK_FORWARDING=true` tells the server's endpoint check that the CLI, not a Dashboard endpoint, delivers events. The setting refuses live mode and `NODE_ENV=production`.

**Run of December 8, 2026 00:10 UTC, Stripe API `2026-11-18.endive`: 15 of 15 scenarios passed.** 20 webhook events were recorded and all 16 CLI forwards were answered 200.

| Scenario                                 | Result                                                                                                                                    |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Product selection and Checkout creation  | Pass. Chosen in the shop UI; Stripe test-mode session for $4.99                                                                           |
| Successful payment, webhook, fulfillment | Pass. `checkout.session.completed` fulfilled the order; crystals 0 → 500                                                                  |
| Duplicate webhook delivery               | Pass. The same signed event was resent; balance stayed 500, with one credit entry                                                         |
| Declined card                            | Pass. Stripe showed the decline; order stayed open and unpaid; nothing granted                                                            |
| 3D Secure challenge                      | Pass. Challenge completed in Stripe's frame; 1,200 crystals delivered                                                                     |
| Cancelled checkout                       | Pass. The order and the Stripe session expired; the product could be bought again                                                         |
| Expired checkout                         | Pass. A Stripe-side `checkout.session.expired` expired the order                                                                          |
| Browser closed after payment             | Pass. The webhook alone fulfilled the Starter Bundle (4 designs); a second purchase was refused with 409                                  |
| Delayed webhook and server restart       | Pass. With the webhook withheld across a restart, reconciliation fulfilled the order; the late event changed nothing                      |
| Battle Pass premium                      | Pass. `battle-pass.season-1` entitlement granted                                                                                          |
| Purchase history                         | Pass. Orders listed with their status                                                                                                     |
| Partial refund (300 of 999 cents)        | Pass. Recorded; crystals kept                                                                                                             |
| Full refund (remaining 699 cents)        | Pass. Order refunded; the 1,200 unspent crystals reversed                                                                                 |
| VIP membership lifecycle                 | Pass. Subscribed (paid to January 8, 2027), set to cancel at period end, then cancelled                                                   |
| Financial integrity                      | Pass. 7 paid orders, each with one verified payment and one fulfillment; the ledger reconciles; Stripe comparison found nothing to repair |

Screenshots: [docs/screenshots/stage-11-sandbox/](docs/screenshots/stage-11-sandbox/) (confirmation, hosted Checkout, card entry, completion, decline, 3D Secure challenge).

**Bugs found by the real sandbox and fixed in this release.** Both were invisible to the fake Stripe used by the unit tests:

1. **Membership never recorded.** Stripe does not send `customer.subscription.updated` when Checkout creates a subscription. The server only listened for updates, so `payment_subscriptions` stayed empty: cancelling returned 409 and the account-deletion guard could not see the membership. The server now handles `customer.subscription.created` (added to the required event list) and records the subscription from the first paid invoice.
2. **Cancellation overridden.** An update stamped in the same second as the deletion, or delivered late, could set a cancelled membership back to active. Terminal states (`canceled`, `incomplete_expired`) now always win and are final. The regression test reproduces both orders.

**Not verified with real Stripe:**

- **Google sign-in in the purchase run.** The sandbox run uses a verified email account; Google's consent screen needs a human. Google sign-in is covered by the e2e suite with a stub provider. Its production redirect was checked after deployment (section 9).
- **Subscription renewal and failed renewal.** These need Stripe test clocks and were covered only by the fake Stripe in unit tests.
- **Disputes.** Covered by unit and browser tests with signed fake events, not by a real test dispute.
- **Stripe Tax.** Off pending approval.

## 6. Financial integrity

| Requirement                                                          | How it holds                                                                                                | Evidence                                                  |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Every purchase has an order, payment, fulfillment and ledger entries | Fulfillment is one transaction that writes the verified payment, one fulfillment row and the ledger entries | Sandbox integrity scenario; `payments.test.ts`            |
| Replays create no duplicate currency                                 | Inbox keyed by event ID; one fulfillment per order or invoice under a unique index                          | Sandbox duplicate scenario; replay and reorder unit tests |
| Failures and restarts never lose paid orders                         | Inbox retries every 15 s; reconciliation every 10 minutes finds paid sessions from Stripe                   | Sandbox delayed-webhook scenario                          |
| One-time products cannot be bought twice                             | Exclusive purchase key per account and offer; checkout refuses an owned product                             | Sandbox browser-closed scenario (409); concurrency tests  |

## 7. Security

The full audit is in [PAYMENT_SECURITY_AND_COMPLIANCE_REPORT.md §1](PAYMENT_SECURITY_AND_COMPLIANCE_REPORT.md#1-security-audit). Summary:

- **Fixed in Stage 11:**
  - refund ceiling with tax (stored charged total);
  - deletion of an account with a renewing membership;
  - clickjacking and permissions headers at Caddy;
  - the two membership bugs above.
- **Secrets:** server-only, with separate sandbox and live sets. A key or webhook secret of the wrong mode is refused. The built client contains no `sk_`, `rk_`, `whsec_` or `STRIPE_` strings, and logs carry IDs only.
- **Open items:**
  - a full script and style Content Security Policy;
  - development tooling advisories (Vitest 4, `typescript-eslint`), none of them shipped. `pnpm audit --prod` is clean.

## 8. Gameplay regression and performance

No simulation, room or prediction code changed in Stages 11.5–11.7 or in this stage's fixes. The full browser suite covers movement prediction, splitting, absorption, hazards, mass ejection, abilities, counter abilities, ranked duels, seasons, missions, balances and inventory on desktop and mobile.

**Arena load** (`pnpm load:arena --counts=25,50,100 --seconds=25`, Node 20.18.0, Windows 11, i7-13700, loopback; from Stage 11.7, after the payment changes):

| Guests | Tick p95 | Snapshot batch p95 | Event loop p95 | RSS       | CPU cores | Overruns |
| ------ | -------- | ------------------ | -------------- | --------- | --------- | -------- |
| 25     | 1.62 ms  | 10.98 ms           | 25.20 ms       | 243.5 MiB | 0.23      | 0        |
| 50     | 2.58 ms  | 17.89 ms           | 30.41 ms       | 267.7 MiB | 0.51      | 0        |
| 100    | 6.03 ms  | 37.69 ms           | 54.98 ms       | 381.3 MiB | 1.04      | 0        |

**Client rendering** (`pnpm profile:client`; Chromium 159, ANGLE Direct3D11 on a GeForce GTX 1050, high quality):

| Viewport          | FPS | 1% low | Frame p95 | Long tasks | Draws/frame | Heap     |
| ----------------- | --- | ------ | --------- | ---------- | ----------- | -------- |
| 1366×768          | 60  | 58.9   | 16.8 ms   | 0          | 2.4         | 17.5 MiB |
| 1920×1080         | 60  | 59.4   | 16.8 ms   | 0          | 2.4         | 15.7 MiB |
| 390×844 at 2× DPR | 60  | 58.7   | 16.8 ms   | 0          | 2.5         | 18.9 MiB |

**Commerce analytics:** the full 30-day owner report takes 286–354 ms with 5,000 payment orders, of which the commerce section takes 84–192 ms. It runs on demand, off the game loop.

**Production** (Hetzner CPX21: 3 vCPU, 3,814 MiB; `tests/deployment/room-check.ts 25 --minute` from the workstation, one private room, 25 QA guests, 60 s, December 8, 2026 01:04 UTC):

| Measure                              | Result                                                |
| ------------------------------------ | ----------------------------------------------------- |
| Server ticks / snapshots per guest   | 29.99 Hz / 20.01 Hz; 0 disconnects; server queue 0 B  |
| Simulation step p95                  | 1.15 ms                                               |
| Snapshot batch p95                   | 11.69 ms                                              |
| Event loop p95 / max                 | 18.2 / 22.3 ms                                        |
| Server CPU (container, 10 s samples) | 16–39 % of one core                                   |
| Server RSS                           | 150 MB (container limit 1.375 GiB); PostgreSQL 45 MiB |
| Host load average                    | 0.80                                                  |

The public browser check reported 21 FPS (desktop) and 25 FPS (mobile emulation) in headless Chromium with software rendering, two contexts on one workstation, about 390 ms round trip to the US East host. These numbers reflect the test machine and its distance from the host, not the game.

## 9. Production deployment

Release `b476d062801f2a583657a3865794a72f59cd40a4` (commit `b476d06`), activated on **December 8, 2026 at 00:57 UTC**, replacing `e4372138ae666bbe103cb4a9250351333d1c5a06` (Stage 10, schema 17).

1. **Bundle.** Built locally with `deploy/build-release.ps1`, copied to `/opt/mutant-io/releases/`, and all five checksums matched on the host.
2. **Before.** `production.env` set no payment variables. The read-only preflight (`tests/deployment/payment-preflight.mjs`) reported schema 17, 179 open profiles, 2,196 coins, 0 crystals, 183 inventory rows and no ledger mismatches.
3. **Checkpoint:** `/opt/mutant-io/backups/online-20261208T005653Z-N54tsZ` (non-disruptive `pg_dump`, catalog and checksums verified).
4. **Rehearsal** on a restored copy (section 4).
5. **Activation.** `activate.sh` ran migrations 18–25 and recreated the server and edge. All three containers were healthy after 11 s. `production.env`, the Google OAuth credentials, the database password and the PostgreSQL volume were not changed.

**Verification on production:**

| Check                                 | Result                                                                                                                                                                                                                                            |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/ready`                              | 200                                                                                                                                                                                                                                               |
| Schema and data                       | Schema 25; 179 profiles, 2,196 coins, 183 inventory rows unchanged; ledger 0 mismatches                                                                                                                                                           |
| Payment state                         | `paymentsEnabled: false`; 0 orders, 0 pending events                                                                                                                                                                                              |
| Catalog `/arena-net/payments/catalog` | `enabled: false`; every offer `purchasable: false`; policies version 2026-12-07, not approved                                                                                                                                                     |
| Webhook route                         | `POST /arena-net/payments/stripe/webhook` → 404 (payments disabled), routed through Caddy to the server                                                                                                                                           |
| Shop UI (desktop and mobile)          | Real-money offers are not listed; crystals are described as opening in a later update; no Buy-with-money buttons                                                                                                                                  |
| Policy pages                          | All six return 200 with the draft notice; `/admin.html` 200                                                                                                                                                                                       |
| Security headers                      | CSP `frame-ancestors 'none'; base-uri 'self'; object-src 'none'`, `X-Frame-Options: DENY`, `Permissions-Policy`, HSTS                                                                                                                             |
| Google sign-in                        | Redirects to accounts.google.com with redirect URI `https://playmutant.io/arena-net/social/google/callback`, code flow, state and PKCE S256. Google shows its sign-in page "to continue to playmutant.io" with no error. No account was signed in |
| `tests/deployment/online.ts`          | Pass: two guests, secure cookies, reconnect, counter tool, development grants disabled, metrics blocked                                                                                                                                           |
| `tests/deployment/browser.ts`         | Pass: desktop and touch, private invite, remote movement and split, in-play shop, death and respawn, 0 page errors                                                                                                                                |
| `tests/deployment/room-check.ts 25`   | Pass (section 8)                                                                                                                                                                                                                                  |
| Server errors logged since activation | 0                                                                                                                                                                                                                                                 |

Screenshots: [docs/screenshots/stage-11-production/](docs/screenshots/stage-11-production/) (lobby, shop on desktop and mobile with payments off, terms and refund policy pages, live play on desktop and mobile, death screen).

Stripe live mode and Cloudflare were not touched. No live keys, Prices or webhook endpoint exist yet.

## 10. Refunds and disputes

Procedure for payment owners: [docs/refund-policy.md](docs/refund-policy.md). Player-facing terms: `/refund-policy.html`.

- **Refund.** Admin portal → Payments → find the order → Refund. Enter the amount (at most what remains refundable on the charged total), the reason, and type the confirmation shown. Partial refunds keep the delivered goods. A full refund reverses unspent purchased crystals and the granted designs; crystals already spent open a support case instead of a negative balance. Stripe sends the receipt.
- **Dispute.** `charge.dispute.created` marks the order disputed and opens a case. Submit evidence in the Stripe Dashboard; the portal does not submit it. The order page lists the delivery evidence: what was granted and when, the sign-in method, play after the purchase, Stripe's receipt and the event history. A lost dispute reverses the purchase like a full refund; a won dispute returns the order to `fulfilled`. A dispute alone never restricts the account; an owner may restrict new purchases for up to 90 days with a reason.
- Every action is audited and limited to `PAYMENT_OWNER_ACCOUNTS`, with a sign-in in the last 15 minutes.

## 11. Rollback

[docs/payments-activation.md §4](docs/payments-activation.md#4-rollback-that-preserves-payments).

- **Never restore an older backup over the live database to undo a release.** That would erase committed purchases while Stripe still holds the money.
- **Application rollback:** pause checkout, then run the previous release's `activate.sh`. Migrations 18–25 are additive, so a Stage 10 release runs on schema 25 and ignores the payment tables. While payments are disabled, as now, this is safe at any time. Once live orders exist, roll back only to a Stage 11 release, because older releases cannot process webhooks.
- **Data problems:** fix forward with audited refunds, reversals and adjustments.
- **Disaster recovery:** restore the latest backup into a **new** database, then run `payments:reconcile` before switching.

**For this release:** no payments exist in production, so an application rollback is safe. Run `sh /opt/mutant-io/releases/e4372138ae666bbe103cb4a9250351333d1c5a06/activate.sh`; the schema stays at 25. To discard everything written since activation, restore checkpoint `online-20261208T005653Z-N54tsZ` into a **new** database following the recovery procedure in [docs/deployment.md](docs/deployment.md#backups-recovery-and-rollback). That is safe only while there are no payment records.

## 12. Remaining blockers before real money

1. **Owner decisions and legal review.**
   - The operator's identity on the Terms, Privacy and Support pages and in Stripe.
   - Review of the six policy pages, then `COMMERCIAL_POLICIES_APPROVED`.
   - An age policy.
   - EU/UK withdrawal-right consent at checkout.
   - Processors and retention periods.
2. **Tax.** Registrations and approval of Stripe Tax ([docs/tax.md](docs/tax.md)). No tax is collected today.
3. **Support mailbox.** `SUPPORT_EMAIL` is set to the owner's own address for now (owner decision). A dedicated address is still advisable before launch, because it is shown to every buyer.
4. **Stripe live account.** Activation, business details, payout bank account, restricted live key, live Prices, the webhook endpoint and receipts.
5. **Admin configuration in production.** Done on December 8, 2026: `ADMIN_EMAILS`, `ANALYTICS_OWNER_EMAILS`, `SUPPORT_EMAIL` and `PAYMENT_OWNER_ACCOUNTS` name the owner, so the portal, checkout pause and refunds are available to them.
6. **Not yet verified with real Stripe:** subscription renewal and failed renewal (test clocks), a real test dispute, and Stripe Tax.
7. **Full Content Security Policy** and the development tooling upgrade.
8. **Membership approval**, a separate owner decision. `VIP_MEMBERSHIP` stays `off`.

## 13. Live activation

Follow [docs/payments-activation.md §3](docs/payments-activation.md#3-controlled-activation) step by step, each only after the previous one is verified and approved:

1. Release deployed with payments off (done, section 9).
2. Policies reviewed, completed and approved.
3. Database checkpoint.
4. Live settings with checkout paused.
5. Dashboard test event answered 200.
6. The owner's own purchase and refund.
7. Open to players.
8. Membership, after separate approval.

**Kill switch:** admin portal → Operations → Pause checkout (stored in the database, takes effect immediately), or `PAYMENT_CHECKOUT_ENABLED=false` and recreate the server. Keep `PAYMENTS_ENABLED=true` while any live order can still be paid, refunded or disputed.

## 14. Verification

| Check                 | Result                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------ |
| `pnpm format:check`   | Passes. Only the untracked `.vscode/settings.json` is reported                                         |
| `pnpm lint`           | Passes                                                                                                 |
| `pnpm typecheck`      | Passes                                                                                                 |
| `pnpm test`           | 71 files, 679 tests passed                                                                             |
| `pnpm build`          | Passes                                                                                                 |
| `pnpm test:e2e`       | 145 passed, 3 skipped (two pre-existing skips and the desktop-only approval check on mobile), 37.1 min |
| `pnpm sandbox:stripe` | 15 of 15 real Stripe sandbox scenarios passed                                                          |
| `pnpm profile:client` | Section 8                                                                                              |

Environment limits: tests ran on Windows 11 with Docker Desktop's PostgreSQL. Google sign-in, subscription renewal and real disputes were not exercised against real services.
