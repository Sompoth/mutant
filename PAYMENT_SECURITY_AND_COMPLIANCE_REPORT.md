# Stage 11.7: Payment security, commercial policies and revenue analytics

Date: 7 December 2026. Branch `interaction-prediction`, uncommitted, not deployed.

This stage audits the payment system end to end, adds draft commercial policy pages and the disclosures in the purchase flow, prepares Stripe Tax without turning it on, and adds revenue analytics computed from verified payment records. Nothing was deployed, no live Stripe account or real charge was used, and no paid service was enabled.

**Test environment limitation.** No real Stripe sandbox keys are configured on this machine. Every Stripe interaction in the tests runs through the real `stripe` SDK and adapter against `FakeStripe` (`apps/server/test/fake-stripe.ts`), a local stand-in for the parts of the Stripe API the game uses. It is not Stripe. Stripe Tax in particular is simulated with a flat 10% rate on `exclusive` prices; real tax amounts, address rules and Stripe Tax errors have not been exercised.

## 1. Security audit

Each area was read in the code and, where noted, exercised by tests. "Fixed" items changed in this stage.

| Area                                        | Finding                                                                                                                                                                                                                                                                                                                                                                                       | Status                |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| Stripe secret management                    | Keys, webhook secrets and Price IDs are server-only environment values, with separate sandbox and live sets; only the selected set is read. `readPaymentConfig` refuses a key of the wrong mode (`sk_`/`rk_` + `test`/`live`) and a webhook secret without `whsec_`. The built client bundle was scanned: it contains no `sk_`, `rk_`, `whsec_` or `STRIPE_` strings.                         | OK                    |
| Logging                                     | No log line prints a key, webhook secret, OAuth credential, session secret or email. Payment logs carry order and event IDs only; Stripe metadata holds internal IDs only.                                                                                                                                                                                                                    | OK                    |
| Webhook signature verification              | `StripeProvider.parseWebhook` verifies the signature with the endpoint secret before parsing; Stripe's 300 s timestamp tolerance applies. Events from the other mode (`livemode`) are refused. Tested with real Stripe signatures.                                                                                                                                                            | OK                    |
| Raw request body                            | The webhook reads the raw bytes, capped at 64 KB, and verifies them before any JSON parsing. No body parser runs first.                                                                                                                                                                                                                                                                       | OK                    |
| Checkout authorization                      | Checkout requires a signed-in account with a verified email or Google identity, not closed, not under a purchase restriction. Guests and unverified sessions get 401/403 (tested).                                                                                                                                                                                                            | OK                    |
| Price manipulation                          | The client sends only the offer ID, season, `quantity: 1` and a request ID. Unknown fields are refused. The price comes from server records; the Checkout subtotal, currency and line items are compared with the catalog before fulfilment, and a mismatching Stripe price or session is refused (tested).                                                                                   | OK                    |
| Duplicate orders                            | A per-confirmation `requestId` plus a unique index returns the same order for repeated clicks and concurrent identical requests; Stripe session creation uses an idempotency key (tested).                                                                                                                                                                                                    | OK                    |
| Duplicate fulfilment                        | Webhooks go through a durable inbox keyed by event ID; fulfilment is recorded once per order or invoice in the same transaction as the grant. Redelivered and reordered events change nothing (tested).                                                                                                                                                                                       | OK                    |
| Concurrent purchases                        | Once-per-account products hold an exclusive key, so two simultaneous checkouts cannot both open; unpaid crystal checkouts are capped (tested).                                                                                                                                                                                                                                                | OK                    |
| Currency double-spending                    | Spending is serialised by the profile row lock in one PostgreSQL transaction; balances cannot go below zero (existing economy tests, run again).                                                                                                                                                                                                                                              | OK                    |
| Refund abuse                                | Refunds are issued only by payment owners, after a typed confirmation, limited to what remains refundable on the payment. A full refund or lost dispute reverses unspent purchased crystals and designs; spent crystals open a support case. Earlier refunds are now shown in the order evidence ("Earlier refunded orders"), so repeat refund requests are visible.                          | Improved              |
| Refund ceiling with tax                     | Refunds were limited by the catalog price. With Stripe Tax the customer is charged more, so a full refund could not return the tax. The charged total is now stored (`amount_total_minor`, migration 25) and bounds refunds (tested: 499 price, 549 charged, 549 refundable).                                                                                                                 | Fixed                 |
| Subscription entitlement manipulation       | Membership access is granted per paid invoice from Stripe's records, not from client input; cancellation and refunds end only the affected period.                                                                                                                                                                                                                                            | OK                    |
| Account deletion with a renewing membership | A closed account cannot reach the billing portal, so a renewing membership would keep charging. Deletion is now refused (409) while a membership is active, trialing or past due and not set to cancel (tested).                                                                                                                                                                              | Fixed                 |
| Administrator access                        | Admin APIs answer 404 to non-admins. Payment actions need an account ID in `PAYMENT_OWNER_ACCOUNTS`, a sign-in within 15 minutes and a rate limit of 30 per 10 minutes; every action is audited in an append-only log.                                                                                                                                                                        | OK                    |
| Session security                            | Session cookie is HttpOnly, SameSite=Lax and Secure in production; the database stores only a digest.                                                                                                                                                                                                                                                                                         | OK                    |
| CSRF                                        | State-changing requests require JSON, the `X-Mutant-Request: 1` header and a request that is not cross-site.                                                                                                                                                                                                                                                                                  | OK                    |
| XSS                                         | React renders all text; there is no `dangerouslySetInnerHTML`. The policy script uses `textContent`. CSV exports neutralise spreadsheet formulas.                                                                                                                                                                                                                                             | OK                    |
| Clickjacking and browser hardening          | The Caddy site had no frame protection. It now sends `Content-Security-Policy: frame-ancestors 'none'; base-uri 'self'; object-src 'none'`, `X-Frame-Options: DENY` and a `Permissions-Policy` that turns off camera, microphone, geolocation and the Payment Request API. A full script and style CSP is not set yet (see section 6).                                                        | Partly fixed          |
| Rate limiting                               | Checkout, order status, cancellation, membership, finance and admin routes have per-account and per-address limits; webhooks are not rate limited, so Stripe retries are never refused.                                                                                                                                                                                                       | OK                    |
| Dependency vulnerabilities                  | `pnpm audit --prod`: no known vulnerabilities. Development dependencies: PostCSS was updated to 8.5.34, which cleared its advisories. Seven advisories remain, all in test or lint tooling and never shipped: `vitest`, `@vitest/mocker`, `tinypool` (fixed only in Vitest 4, a major upgrade) and `minimatch` through `typescript-eslint`. They are deferred to a planned toolchain upgrade. | Partly fixed          |
| Sandbox and live isolation                  | One mode per deployment; separate variables; `mode` stored on every order, refund, dispute and period and checked on every event and price. On the public host a sandbox is visible only to admins by default. Analytics report sandbox and live payments separately and never count sandbox as revenue. Live mode now also requires approved policies (below).                               | OK, extended          |
| `deploy/nginx.conf`                         | Used only by the local `compose.yaml` client image. Production is served by Caddy, which has the headers above.                                                                                                                                                                                                                                                                               | Not a production path |

## 2. Commercial policy pages

New static pages, editable directly as HTML in `apps/client/`:

- `/terms.html` Terms of Service
- `/privacy.html` Privacy Policy (existing page, extended with purchases, processors, children and purchase-record retention)
- `/refund-policy.html` Refund Policy
- `/virtual-currency.html` Virtual Currency Terms
- `/subscription-terms.html` Subscription Terms
- `/support.html` Contact and Support

They share one stylesheet and one small script (`apps/client/src/legal/`). The script adds links between the pages, the policy version and the support address from `SUPPORT_EMAIL`, so no address is written into the repository. It also shows a **Draft** notice on every page until the owner approves.

**Owner review is required before publication.** The pages are drafts written from how the game actually works. They do not invent a business identity or address, and they make no claim of legal compliance. Highlighted placeholders mark what the owner and a legal adviser must supply: operator legal name, address and registration numbers; minimum age and parental consent; refund time limit; statutory withdrawal rights; governing law and liability; processors; retention of purchase records; expiry or closure treatment of crystals; price-change notice for the membership; support response time.

**Approval gate.** `packages/shared/src/policies.ts` holds the policy version (`2026-12-07`). After review, the owner sets `COMMERCIAL_POLICIES_APPROVED=2026-12-07`; the draft notice then disappears. Live payment mode refuses to start without it. Any change to the pages should raise the version, which needs approval again.

**Where they are linked.** In the lobby (under the launch panel, all six pages), in the shop (under premium offers), in every purchase confirmation (Terms, Refund Policy, plus Virtual Currency Terms for offers with crystals and Subscription Terms for the membership), in purchase history (Refund Policy, Terms, Support) and in Settings (Privacy Policy). Links open in a new tab so a purchase in progress is not lost.

**Disclosures in the purchase flow.**

- Price in US dollars, set by the server, shown again on Stripe's page.
- Exact contents of every offer. The shop states that everything sold is cosmetic and that there are no random paid rewards.
- Digital delivery: "added to your account as soon as the payment is confirmed".
- Crystal offers: "Crystals are in-game credits for cosmetics: they cannot be transferred to another account or exchanged for cash."
- Season pass: one season, no renewal. Membership: monthly automatic renewal until cancelled, with benefits to the end of the paid month.
- Tax, when enabled: "calculated from your billing address and shown on the checkout page before you pay".

**What the game does not sell.** There are no paid random rewards or loot boxes, no wagering, no cash prizes and no purchasable gameplay advantage. A unit test checks that every offer has fixed, listed contents.

## 3. Tax preparation

- `STRIPE_TAX_ENABLED` (server-only, default `false`) adds Stripe automatic tax and a required billing address to Checkout. It is **off**; Stripe Tax is a paid service and needs approval.
- While it is on, the setup check makes any offer whose Price has no `tax_behavior` unavailable, rather than letting Checkout fail.
- Revenue is recorded before tax. The charged total is kept separately and bounds refunds.
- [docs/tax.md](docs/tax.md) lists the business information, registrations, product tax codes (to be chosen from Stripe's list with an adviser, not assumed exempt), price tax behaviour and steps to turn it on.

## 4. Commercial analytics

The owner dashboard has a new **Revenue and purchases** section with CSV export. It has a **Payments** filter: real payments (default) or sandbox test payments, which are labelled "no real money moved, and none of this is revenue". Internal test accounts appear only in the internal cohort.

It reports:

- premium shop visitors and offer previewers (new browser events `premium_shop_viewed` and `premium_offer_previewed`);
- checkouts started and completed, and checkout completion;
- visitor-to-payer conversion;
- paying players, payments, and gross and net revenue;
- ARPPU and ARPU;
- revenue by product;
- refund and dispute rates;
- repeat purchasers;
- membership subscribers, new memberships, renewal rate and cancellations, when the membership is offered.

How the figures are defined:

- **Source.** Every figure comes from payment records the server verified with Stripe. Unconfirmed orders are never revenue.
- **Tax.** Amounts exclude tax. Refunds and lost chargebacks are scaled to remove the tax share they returned.
- **Payers.** Payers include closed and analytics-opted-out accounts, so revenue agrees with Stripe. The dashboard shows how many payers are outside the activity data, because the ARPU denominator can only count people who allow analytics.

Each metric's numerator, denominator and window is documented in [docs/analytics.md](docs/analytics.md#commerce). The privacy page's analytics paragraph now names the new events and says test payments are reported separately.

## 5. Performance

Payment processing, policy pages and commerce analytics stay outside the room process's tick work. Commerce figures run inside the owner's read-only report transaction, on indexes from migration 25. The simulation and room code were not modified in this stage.

Environment for both measurements: Node 20.18.0, Windows 11, i7-13700 (16 logical cores), 31.7 GiB, loopback with real SDK clients and server in one process, seed 1701.

**Arena load (`pnpm load:arena --counts=25,50,100 --seconds=25`)**

| Guests | Run    | Tick p50 | Tick p95 | Tick p99 | Snapshot batch p95 | Event loop p95 | RSS end   | CPU cores | Client frames/s | Overruns |
| ------ | ------ | -------- | -------- | -------- | ------------------ | -------------- | --------- | --------- | --------------- | -------- |
| 25     | before | 0.90 ms  | 2.13 ms  | 3.23 ms  | 11.39 ms           | 26.12 ms       | 239.7 MiB | 0.30      | 20.0            | 0        |
| 25     | after  | 0.76 ms  | 1.62 ms  | 2.36 ms  | 10.98 ms           | 25.20 ms       | 243.5 MiB | 0.23      | 20.0            | 0        |
| 50     | before | 1.74 ms  | 4.07 ms  | 5.89 ms  | 24.95 ms           | 37.06 ms       | 304.2 MiB | 0.61      | 20.0            | 0        |
| 50     | after  | 1.27 ms  | 2.58 ms  | 3.51 ms  | 17.89 ms           | 30.41 ms       | 267.7 MiB | 0.51      | 20.0            | 0        |
| 100    | before | 3.85 ms  | 9.37 ms  | 13.89 ms | 75.12 ms           | 114.82 ms      | 371.9 MiB | 1.13      | 11.99           | 0        |
| 100    | after  | 2.81 ms  | 6.03 ms  | 8.14 ms  | 37.69 ms           | 54.98 ms       | 381.3 MiB | 1.04      | 18.34           | 0        |

No room or simulation code changed between the runs, so the lower "after" figures are run-to-run variance on a shared desktop, not an improvement. Background load during the "before" run is the likely cause at 100 guests. The conclusion is only that no regression was observed.

**Analytics (`pnpm profile:analytics`; 51,125 events; "after" also loads 5,000 payment orders with 5% refunds and 1% disputes)**

| Measure                         | Before             | After              |
| ------------------------------- | ------------------ | ------------------ |
| Enqueue per event               | 1,685 ns           | 1,581 ns           |
| Fixed step mean / p95           | 0.361 / 0.754 ms   | 0.322 / 0.621 ms   |
| Seat observation share of step  | 2.13%              | 2.05%              |
| Flush of 500 rows, mean / p95   | 25.4 / 30.6 ms     | 21.1 / 24.3 ms     |
| Full 30-day report (3 runs)     | 259 / 235 / 237 ms | 354 / 298 / 286 ms |
| Commerce section alone (3 runs) | n/a                | 86 / 84 / 192 ms   |

The report is about 50 ms slower with the commerce section over 5,000 payments. It runs on demand for the owner only, off the game loop.

The profile now runs `ANALYZE` after loading its data. Without table statistics the funnel query exceeded the 6 s statement timeout on freshly loaded tables.

## 6. Unresolved launch requirements

These need the owner, and in places a lawyer or tax adviser, before real payments:

1. **Operator identity.** Legal name, business form, address and registration numbers on the Terms, Privacy and Support pages, and in Stripe.
2. **Owner review of all six policy pages**, filling every placeholder, then `COMMERCIAL_POLICIES_APPROVED`. A legal adviser should review liability, governing law and consumer rights.
3. **Age policy.** Minimum age, parental consent for purchases, and child-privacy rules (such as COPPA in the US and GDPR-K in the EU) if children may play. The game currently has no age gate.
4. **Withdrawal rights for digital content.** EU and UK consumers have a withdrawal right that is lost on immediate delivery only with express consent and acknowledgement at checkout. The purchase flow does not collect that consent yet.
5. **Tax.** Registrations, product tax codes, price tax behaviour and approval to enable Stripe Tax (see docs/tax.md). Until then no tax is collected, which may not be lawful where registration is required.
6. **Support mailbox.** A dedicated support address for `SUPPORT_EMAIL`; a personal address should not be published.
7. **Processors and retention.** Hosting and email providers to list on the privacy page; a retention period for purchase records.
8. **Full Content Security Policy.** Script and style sources need a nonce or hash plan, because Vite injects module scripts. Only frame, base and object restrictions are set now.
9. **Development tooling advisories.** Vitest 4 upgrade (clears the `vitest`, `@vitest/mocker` and `tinypool` advisories) and a `typescript-eslint` update for `minimatch`.
10. **Real Stripe verification.** Done in the Stage 11 release: 15 of 15 sandbox scenarios passed with real Stripe test mode. Subscription renewal, a real test dispute and Stripe Tax remain untested against Stripe ([STAGE_11_RELEASE_REPORT.md](STAGE_11_RELEASE_REPORT.md)).
11. **Deployment.** Deployed on December 8, 2026 with payments disabled, after a database checkpoint ([STAGE_11_RELEASE_REPORT.md](STAGE_11_RELEASE_REPORT.md)).

## 7. Verification

| Check                                       | Result                                                                                       |
| ------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `pnpm format:check`                         | Passes for every tracked file; only the untracked `.vscode/settings.json` is flagged         |
| `pnpm lint`                                 | Passes                                                                                       |
| `pnpm typecheck`                            | Passes                                                                                       |
| `pnpm test`                                 | 71 files, 679 tests passed                                                                   |
| `pnpm build`                                | Passes; the six policy pages and the admin page are separate entries outside the game bundle |
| `pnpm test:e2e`                             | 145 passed, 3 skipped (two pre-existing skips and the desktop-only approval check on mobile) |
| `pnpm load:arena`, `pnpm profile:analytics` | Section 5                                                                                    |

New and changed tests:

- `apps/server/test/commerce-analytics.test.ts` covers:
  - revenue without tax, refunds and chargebacks;
  - the funnel and its denominators;
  - repeat purchases and membership retention;
  - sandbox and internal separation;
  - the CSV export and the event validation.
- `stripe-checkout.test.ts` covers the Stripe Tax parameters, the tax-behaviour setup check, the stored charged total and the refund ceiling.
- `payments.test.ts` covers the policy gate for live mode, `STRIPE_TAX_ENABLED` parsing, and the refusal to delete an account with a renewing membership.
- `premium-catalog.test.ts` covers the crystal and delivery disclosures, the policies linked per offer, and the fixed contents of every offer.
- `tests/browser/policies.spec.ts` runs on desktop and mobile. It checks:
  - every page with its draft notice, navigation and footer;
  - the support address from configuration;
  - the lobby and shop links and the purchase-terms links in the confirmation;
  - narrow-screen fit;
  - the approved state.

Screenshots: [docs/screenshots/stage-11-7-policies/](docs/screenshots/stage-11-7-policies/) (Terms, Virtual Currency Terms, Support and the purchase confirmation, desktop and mobile).
