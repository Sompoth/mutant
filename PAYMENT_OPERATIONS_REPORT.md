# Refunds, disputes and payment administration (Stage 11.6)

**Status:** implemented and tested locally.

- Not deployed.
- No real refund, dispute or charge was made.
- Payments remain disabled (`PAYMENTS_ENABLED=false`) everywhere, including production.

**How it was tested.** Every refund, dispute and fee lookup below went through the real `stripe` SDK and the game's Stripe adapter against the local Stripe stand-in ([fake-stripe.ts](apps/server/test/fake-stripe.ts)), using sandbox (`sk_test_`) keys only. No request reached Stripe: no Stripe sandbox account or keys are configured on this machine (section 12).

**What the stand-in now covers.** It also models:

- refund creation with Stripe's idempotency rules and over-refund errors;
- refunds that stay pending and settle later;
- refund and dispute listing by payment;
- disputes opened and closed (won or lost);
- payment intents whose charge has, or has not yet, settled to a balance transaction with a fee.

**Policy.** The purchase and refund policy is [docs/refund-policy.md](docs/refund-policy.md). This report describes how it is enforced.

## 1. Before deployment: open decisions

1. **Name the payment owners.** Set `PAYMENT_OWNER_ACCOUNTS` in `production.env` to the owner's account ID, shown on the Players tab of the admin portal. Until it is set, **nobody** sees payment records. This changes Stage 11.4 behaviour: before, every admin saw the Payments tab.
2. **Approve the refund policy.** [docs/refund-policy.md](docs/refund-policy.md) is new. It changes what a full refund does: Stage 11.5 took back access only, while Stage 11.6 also reverses the unspent purchased currency and the designs the payment delivered. The player-facing note in Purchase history now says so. A public terms-of-sale page does not exist yet.
3. **Back up PostgreSQL before migration 24.** It adds five tables and changes no existing rows.
4. **Run the Stripe sandbox checks** in section 12 before relying on any of this with real payments.
5. **Dispute evidence is submitted in the Stripe Dashboard.** The portal gathers the evidence but does not submit it to the card network.

## 2. Access and security

| Requirement                        | How it is met                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner-only, enforced on the server | Every payment route (`/admin/payments*`, `/admin/orders`, `/admin/order`, `/admin/finance/*`) checks that the signed-in admin's **account ID** is in `PAYMENT_OWNER_ACCOUNTS`. Account IDs are stable: a changed email never grants access. Anyone else gets the same 404 as a missing route. The client hides the tab only for convenience (`/admin/me` → `paymentOwner`). |
| Reauthentication                   | Every financial change needs a session signed in within the last 15 minutes. Otherwise the answer is 401 "Sign in again to confirm this action". Reading figures and evidence does not need it.                                                                                                                                                                             |
| Rate limiting                      | 240 admin requests a minute, as before, and in addition 30 financial changes per owner per 10 minutes.                                                                                                                                                                                                                                                                      |
| Audit                              | Every preview, refund, refused confirmation, retry, case resolution, restriction, lift, sync, delivery retry and fee check is written to the append-only `admin_audit` log.                                                                                                                                                                                                 |
| Same-origin writes                 | Unchanged: JSON, the `X-Mutant-Request` header and no cross-site requests.                                                                                                                                                                                                                                                                                                  |
| No card data or secrets            | No card number is stored, so none can be shown. Evidence carries Stripe object IDs only. The test asserts that the evidence contains no 13–19 digit number and no `sk_` or `whsec_` value. Refund metadata sent to Stripe holds only the order and request IDs.                                                                                                             |
| No unrestricted grants             | Coin adjustments are capped at 10,000. Only owners change crystals, with a recent sign-in. A crystal credit must name a payment support case of that account and is capped at 5,000. Before, any admin could add up to 100,000 crystals.                                                                                                                                    |

## 3. Payment dashboard

**Overview → Figures** shows, for a UTC date range (up to 400 days) and an optional product, only what the database recorded:

| Figure                         | Source                                                                                                                                       |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Successful payments, gross     | Paid one-time orders (by `paid_at`) and paid membership invoices (`subscription_periods`), in this deployment's payment mode.                |
| Pending, failed/expired orders | Orders created in the range that are `open`, or `failed`/`expired`.                                                                          |
| Fulfilled purchases            | `purchase_fulfillments` rows in the range (one per delivered order or paid invoice).                                                         |
| Unfulfilled purchases          | Paid one-time orders still `paid` or `review`.                                                                                               |
| Refunds                        | `payment_refunds` by state: succeeded, pending and failed or canceled, with the succeeded amount.                                            |
| Disputes                       | `payment_disputes`: open, won and lost, with the lost amount.                                                                                |
| Processing fees                | Only fees read from Stripe's balance transaction (`payment_fees`). Payments without one are counted as "not verified". Nothing is estimated. |
| Net proceeds                   | Gross minus succeeded refunds, lost disputes and verified fees. Labelled **incomplete** while any payment's fee is unverified.               |
| Product sales                  | Sales count, gross and refunded amount per product.                                                                                          |

"Verify fees with Stripe" reads up to 25 unverified payments at a time. A payment whose charge has not settled yet stays unverified.

**Orders** searches by order or account ID, email, or any Stripe ID: `pi_`, `cs_`, `cus_`, `sub_`, `in_`, `re_` or `dp_`. Results can be filtered by status and product.

## 4. Refunds

1. **Preview.** On an order page the owner chooses the payment (a membership has one per paid month), an amount (empty means the remainder), a policy reason and a note. The server checks the amount against what remains refundable: the paid amount less succeeded and pending refunds, and less confirmed requests Stripe has not reported yet. It records a `previewed` request and returns:
   - whether this is a full refund;
   - exactly what it will take back: crystals owed and available, coins, designs and ended access;
   - a confirmation phrase such as `REFUND 4.99 USD`.
2. **Confirm.** The same owner types the phrase within 10 minutes. The server checks the remaining amount again, marks the request `submitted` and calls `refunds.create` with the idempotency key `refund-<request>`.
3. **Apply.** Stripe's answer is applied at once through the same inbox as webhooks, as event `issued:<refund>:<status>`. The later `refund.created` and `refund.updated` webhooks change nothing further.

Refund requests move through `previewed`, `submitted`, `pending`, `succeeded`, `failed`, `canceled` and `expired`. Each verified refund event updates the request linked to that Stripe refund.

If Stripe refuses or cannot be reached, the request is `failed`, nothing was refunded, and the owner can retry. A request stuck in `submitted` for over a minute, for example after a restart, can also be retried. Both reuse the same idempotency key, so Stripe returns the refund it already made rather than making another.

## 5. Virtual economy reversal

A full refund or a lost dispute calls `reverseGrant` ([reversal.ts](apps/server/src/payments/reversal.ts)) for each grant the payment made, inside the transaction that records the event. It runs once per grant: the `economy_reversals` primary key is the grant.

**What the grant gave.** This is read from provenance recorded when the grant was made:

- **Bundles and crystal packs:** the ledger entries keyed `<product>/<grant>` (`product-fulfillment`), including currency given for designs already owned (`product-duplicate`), and the designs the grant actually added.
- **Premium Battle Pass:** the premium-track `pass_claims` for that season.
- **Membership period:** that period's reward design, or its 120 crystals.

**What is taken back.**

- **Currency.** Cosmetic spending since the grant is counted against the purchase first. The reversal takes `max(0, min(balance, owed − spent))`. What remains of the balance is everything earned before or after the purchase, so earned rewards are never removed and a balance can never go negative. The debit is a compensating ledger entry (`refund-reversal`, key `<grant>/crystals` or `<grant>/coins`).
- **Designs.** Designs the grant added are unequipped and removed from the inventory.
- **Shortfall.** Purchased crystals that were already spent open a `spent-crystals` support case. Nothing more is taken automatically.

**What is never deleted.** The grant, its fulfillment ledger entries, the order, the refund and the reversal record all remain. `reconcileReversals` checks that every reversal matches its ledger debits exactly.

**Spent-crystal review.** An owner resolves each case:

- **Recover:** refunds, newest first, the crystal cosmetics bought since the payment, which removes them and returns their crystals. The server then takes back only the crystals that recovery returned, never earned ones.
- **Accept the loss.**
- **Restrict purchases:** for 1 to 90 days.
- **No action.**

A partial recovery keeps the case open with the smaller amount.

## 6. Disputes and restrictions

**Recording a dispute.** A verified `charge.dispute.*` event records:

- the dispute and its status;
- its order (or membership period);
- an open `dispute` case.

A repeated state, under another event ID, adds nothing.

**Evidence.** The order page shows owners:

- the grants and their contents;
- any reversal;
- the sign-in method;
- the account's age;
- lives played after the purchase;
- the current balance;
- other orders and earlier disputes;
- whether Stripe issued a receipt;
- the processing fee;
- every Stripe event and checkout attempt.

**What a dispute does.** A dispute alone restricts nothing. A lost dispute reverses the purchase like a full refund. A won dispute returns the order to `fulfilled`.

**Restrictions.** Owners may restrict **new purchases only**, for 1 to 90 days, with a reason (`purchase_restrictions`). The database refuses a restriction longer than 90 days. While one is active, checkout answers 403. Play, owned items and existing memberships are untouched. Restrictions can be lifted early. Nothing bans a player automatically.

## 7. Operational recovery

| Tool                  | What it does                                                                                                                                                                                                                           |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sync this order       | Retrieves the order's open Checkout and every refund and dispute on its payments from Stripe. Each observed state is applied once as `retrieved:<id>:<status>`, so missed webhooks are recovered and repeating a sync changes nothing. |
| Retry delivery        | Delivers a paid one-time order that was not delivered. Mismatched payments, already-owned items, memberships and delivered orders are refused.                                                                                         |
| Retry refund          | Resends a failed or stuck refund with the same idempotency key.                                                                                                                                                                        |
| Reconcile open orders | Unchanged from Stage 11.3: compares open orders with Stripe, as a dry run or applied.                                                                                                                                                  |
| Verify fees           | Reads settled fees from Stripe.                                                                                                                                                                                                        |

There is no tool that grants currency without a case (section 2).

## 8. Server changes

- [payments/operations.ts](apps/server/src/payments/operations.ts) (new): `PaymentOperations`, which provides:
  - the dashboard, search and evidence;
  - refund preview, confirm and retry;
  - cases, restrictions and fee verification.
- [payments/reversal.ts](apps/server/src/payments/reversal.ts) (new):
  - migration 24;
  - `grantContents`, `spentSince`, `reverseGrant` and `reconcileReversals`.
- [payments/orders.ts](apps/server/src/payments/orders.ts):
  - refunds, chargebacks and refunded membership periods call `reverseGrant`;
  - refund events update `refund_requests`;
  - disputes open a case;
  - checkout honours purchase restrictions;
  - new methods `retryFulfillment` and `syncPayment`.
- [payments/provider.ts](apps/server/src/payments/provider.ts) and [stripe-provider.ts](apps/server/src/payments/stripe-provider.ts): `createRefund`, `listRefunds`, `listDisputes` and `paymentFee`.
- [admin/http.ts](apps/server/src/admin/http.ts):
  - the owner gate;
  - reauthentication;
  - the financial rate limit;
  - the `/admin/finance/*` routes;
  - adjustment limits.
- [admin/schema.ts](apps/server/src/admin/schema.ts): `readPaymentOwners`.
- [server.ts](apps/server/src/server.ts): the `paymentOwners` option.
- **Migration 24** adds:
  - `economy_reversals` (immutable);
  - `payment_support_cases`;
  - `purchase_restrictions`;
  - `refund_requests`;
  - `payment_fees`.
- **New environment variable:** `PAYMENT_OWNER_ACCOUNTS` (server-only). It is documented in [.env.example](.env.example), [deploy/production.env.example](deploy/production.env.example), [compose.production.yaml](compose.production.yaml) and [docs/deployment.md](docs/deployment.md).

## 9. Client changes

- **Admin portal → Payments**, owners only, in four sections:
  - **Overview:** status, checkout pause, reconciliation and figures;
  - **Orders:** search and filters;
  - **Cases;**
  - **Restrictions.**
- **The order page** is now an evidence page with:
  - the two-step refund and typed confirmation;
  - refund requests and their retry;
  - recovery actions;
  - delivery and reversal;
  - account evidence and cases.

  The old note "Refunds are issued in the Stripe Dashboard" is gone.

- **Players → Adjust balance** defaults to coins. It shows the limits and asks for a support case when crystals are added.
- **Purchase history:** the refund note now states what a full refund or chargeback takes back.

## 10. Tests

[apps/server/test/payment-operations.test.ts](apps/server/test/payment-operations.test.ts) covers all of this over real HTTP, signed webhooks and an isolated PostgreSQL schema:

| Case                                | What it shows                                                                                                                                                                                                                                                                                                      |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Unauthorized administrative actions | Players and non-owner admins get 404 on every payment route. An owner signed in 20 minutes ago can read but gets 401 on a change. A wrong phrase gets 400; another owner gets 403. Out-of-policy reasons and over-refunds are refused. No refund reaches Stripe.                                                   |
| Full refund and duplicate events    | One Stripe refund with the request's idempotency key and no email in its parameters. Order `refunded`. 60 purchased crystals and the bundle's designs reversed; 25 earned crystals kept. Three later refund webhooks change nothing. Ledger and reversals reconcile.                                               |
| Partial refund                      | $1.00 of $4.99 takes nothing back. The remaining $3.99 then refunds in full and reverses the 500 crystals. A further cent is refused.                                                                                                                                                                              |
| Insufficient unspent currency       | After spending most purchased crystals, the refund takes only the unspent part, keeps the 30 earned crystals, never goes negative, and opens a `spent-crystals` case. **Recover** refunds the cosmetic and settles the case without touching earned crystals.                                                      |
| Disputes                            | Dispute recorded, case opened, the same state again adds nothing, and the evidence holds no card numbers or secrets. No automatic restriction or ban. A 7-day restriction blocks checkout (403); 365 days is refused. A lost dispute reverses the designs as a chargeback. Lifting allows checkout again.          |
| Recovery after restart              | With a fresh store and operations over the same database: a Dashboard refund whose webhook never arrived is applied by sync, once. A refund Stripe refused is retried with the same key, and exactly one refund exists. A paid checkout whose webhook was lost is delivered by sync and cannot be delivered twice. |
| Dashboard                           | Exact counts and amounts for a date range. Product filter and empty range. Fees unverified until Stripe reports them; an unsettled charge stays unverified. Net is exact once complete. Search by payment ID, email and order ID.                                                                                  |

Also updated:

- [admin.test.ts](apps/server/test/admin.test.ts): owner gating, coin and crystal limits, and `paymentOwner`.
- [payments.test.ts](apps/server/test/payments.test.ts): provider stubs and schema version 24.
- [tests/browser/payment-operations.spec.ts](tests/browser/payment-operations.spec.ts) (desktop 1440×900 and mobile 390×844):
  - an owner reads the figures and verifies fees;
  - finds an order by its Stripe payment ID;
  - previews a refund and confirms it by typing the phrase;
  - sees the reversal and the audit entry.
- [admin-portal.spec.ts](tests/browser/admin-portal.spec.ts): a non-owner admin cannot add crystals and sees no Payments tab.

## 11. Verification run

Run on Windows 11 from the workspace root, with the local PostgreSQL started by `pnpm db:up`. Graphics: Chromium headless (Playwright), software rendering.

| Check               | Result                                                                                                                                                                                    |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm format:check` | Passes. The only warning is the untracked `.vscode/settings.json`, which is not part of this change.                                                                                      |
| `pnpm lint`         | Passed.                                                                                                                                                                                   |
| `pnpm typecheck`    | Passed.                                                                                                                                                                                   |
| `pnpm test`         | 70 files and 671 tests passed, including the 7 new payment operation cases.                                                                                                               |
| `pnpm build`        | Passed.                                                                                                                                                                                   |
| `pnpm test:e2e`     | 142 passed and 2 skipped (the existing skips), in 33 minutes. The Purchase history refund note was changed afterwards; `premium-shop.spec.ts`, which covers it, was rerun: 4 of 4 passed. |

During development the new browser spec found two UI faults, both fixed before the full run: the Orders search used a stale search term, and previewing a refund reloaded the order and dropped the preview.

Screenshots are in [docs/screenshots/stage-11-6-payment-operations](docs/screenshots/stage-11-6-payment-operations), desktop and mobile:

- `finance-dashboard-*`;
- `finance-refund-confirm-*`;
- `finance-order-refunded-*`.

## 12. Not done and known limits

- **Real Stripe sandbox.** Nothing ran against Stripe's API. With sandbox keys, run these before relying on the tools:
  1. a full refund;
  2. a partial refund;
  3. a dispute, with test card `4000 0000 0000 0259`, closed as lost and as won;
  4. a membership period refund;
  5. "Verify fees";
  6. "Sync this order" after disabling the webhook endpoint briefly.
- **Currency provenance is per grant, not per crystal.** Spending since a purchase is attributed to that purchase first. With several purchases, the same spending counts against each, which can open a larger review case than strictly needed. It never takes more than the unspent purchase.
- **Coins.** A coin shortfall is recorded in the reversal but opens no case. Coins are earned in play. No product grants coins directly; only premium-track Battle Pass claims can include them.
- **Reauthentication** relies on the session's sign-in time. An owner refreshes it by signing out and in again. There is no separate step-up prompt.
- **Dispute evidence** is not submitted from the portal (section 1).
- **Deployment:** not deployed.
