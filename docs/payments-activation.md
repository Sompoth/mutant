# Real-money payments: activation, emergency stop and rollback

Real-money payments are **off** in production. Turning them on is a separate, owner-approved operation for each step below. This page is the exact procedure. Nothing here is done automatically.

Approval gates:

1. **Owner approval of the policy pages** (`COMMERCIAL_POLICIES_APPROVED`). Live mode refuses to start without it.
2. **Owner approval of each product** to be sold. Products are enabled one by one.
3. **Separate approval for the VIP membership** (subscriptions). It stays `VIP_MEMBERSHIP=off` until then.
4. **Separate approval for Stripe Tax**, a paid Stripe service (`STRIPE_TAX_ENABLED`).

## 1. What the Stripe live account needs

| Item                              | Where                                | Value for MUTANT.IO                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Account activation                | Stripe Dashboard → Activate payments | Legal business details, bank account for payouts, identity verification. Done by the owner.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Business and support information  | Settings → Business → Public details | Public business name, statement descriptor (for example `MUTANT.IO`), support email, support URL `https://playmutant.io/support.html`, privacy `https://playmutant.io/privacy.html`, terms `https://playmutant.io/terms.html`.                                                                                                                                                                                                                                                                                                                                                              |
| Live API key                      | Developers → API keys                | A **restricted** key (`rk_live_…`) is preferred. It needs write access to Checkout Sessions, Customers, Refunds and Billing Portal sessions, and read access to Prices, Products, Events, Webhook Endpoints, Charges, Disputes, Payment Intents, Invoices, Subscriptions (write for cancel/resume) and Balance Transactions. Store it only in `production.env` as `STRIPE_LIVE_SECRET_KEY`.                                                                                                                                                                                                 |
| Live Products and Prices          | Product catalog                      | One Price per approved offer, USD, at exactly the catalog amount in cents (`packages/game-config/src/commerce.ts`): `bundle.starter` 199, `crystals.pack-500` 499, `crystals.pack-1200` 999, `crystals.pack-2600` 1999, `battle-pass.premium` 999, `bundle.legendary` 1499; `crystals.pack-7000` 4999 is off by default; `membership.vip` 499 recurring monthly; `clan.custom-logo` 299 (one custom clan logo upload per purchase). All others are one-time prices. `room.customization` is unreleased and must not be priced. Set a tax behavior on each Price if Stripe Tax will be used. |
| Live Price IDs                    | `production.env`                     | `STRIPE_LIVE_PRICE_IDS={"crystals.pack-500":"price_…", …}` for approved offers only. An offer without a Price ID is never sold.                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Webhook endpoint                  | Developers → Webhooks → Add endpoint | URL `https://playmutant.io/arena-net/payments/stripe/webhook`. API version **2026-11-18.endive** (the server's Stripe SDK version). Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `refund.created`, `refund.updated`, `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`, `invoice.paid`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`.                                                              |
| Webhook signing secret            | The endpoint's page                  | `whsec_…` → `STRIPE_LIVE_WEBHOOK_SECRET`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Receipts                          | Settings → Customer emails           | Turn on "Successful payments" and "Refunds" emails. Branding: Settings → Branding.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Customer portal (membership only) | Settings → Billing → Customer portal | Allow cancelling at period end and updating the payment method; no plan switching.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Tax                               | Settings → Tax                       | See [tax.md](tax.md). Off unless approved.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Payment methods                   | Settings → Payment methods           | Cards and wallets. Checkout shows those enabled here; the server sets no method list.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

The server verifies on start-up that every configured Price exists in live mode at the catalog amount, currency and interval, and that exactly the endpoint above is enabled with every event and the right API version. Until all match, checkout stays closed and the log shows `payments_setup_incomplete` with the reason.

## 2. Emergency stop (kill switch)

Stops **new** purchases at once. Webhooks, fulfillment of payments already made, refunds, disputes and reconciliation keep running, so no paid order is lost.

- **Fastest, no restart:** admin portal → Operations → Pause checkout. The pause is stored in the database and survives restarts.
- **By configuration:** set `PAYMENT_CHECKOUT_ENABLED=false` in `production.env` and recreate the server container (`compose up -d --wait server`).

Do **not** set `PAYMENTS_ENABLED=false` while any live order can still be paid, refunded or disputed: the webhook then answers 404 and Stripe stops retrying after three days. If that happens anyway, turn payments back on with checkout paused and run `payments:reconcile` (below); every paid session is found again from Stripe.

## 3. Controlled activation

Run each step only after the previous one is verified. `compose` is the helper from [deployment.md](deployment.md#operate-and-verify).

1. **Release deployed with payments off.** Verify `/ready`, the shop shows real-money offers as unavailable, and the policy pages load.
2. **Owner reviews the policy pages**, fills every placeholder, and the release containing the edits is deployed. Then add to `production.env`:

   ```sh
   COMMERCIAL_POLICIES_APPROVED=<version from packages/shared/src/policies.ts>
   SUPPORT_EMAIL=<support mailbox>
   ```

3. **Back up the database** (`deploy/online-backup.sh`) and record the directory.
4. **Live settings with checkout paused.** Add to `production.env`:

   ```sh
   PAYMENTS_ENABLED=true
   PAYMENT_MODE=live
   PAYMENT_CHECKOUT_ENABLED=false
   STRIPE_LIVE_SECRET_KEY=<restricted live key>
   STRIPE_LIVE_WEBHOOK_SECRET=<whsec of the live endpoint>
   STRIPE_LIVE_PRICE_IDS=<JSON of approved offers only>
   VIP_MEMBERSHIP=off
   STRIPE_TAX_ENABLED=false
   ```

   Recreate the server: `compose up -d --wait server`. Check `compose logs server | grep payments_` shows `payments_enabled` with no problems.

5. **Webhook routing.** In the Stripe Dashboard, send a test event to the endpoint. It must return 200 (an unknown session is acknowledged and ignored).
6. **Owner's own controlled purchase.** Resume checkout in the admin portal. The owner buys the cheapest approved product with their own card, confirms delivery and purchase history, then refunds it in the admin portal and confirms the reversal. Pause again if anything differs.
7. **Open to players.** Keep checkout resumed. Watch `payment_reconciliation` and `payment_inbox` log lines and the admin Payments overview for the first days.
8. **Membership** (separate approval): add the monthly Price ID, set `VIP_MEMBERSHIP=testers`, test with an admin account, then `everyone`.

## 4. Rollback that preserves payments

Payment records (`payment_orders`, `payment_events`, `purchase_fulfillments`, `subscription_periods`, `payment_refunds`, `payment_disputes`, `economy_reversals`, ledger entries) are the record of real money. **Never restore an older database backup over the live database to undo a release.** That would erase committed purchases and their deliveries while Stripe still holds the payments.

- **Application problem:** pause checkout, then run the previous release's `activate.sh`. Migrations 18–25 only add tables and columns, so an older release runs on the newer schema and ignores them. A release older than Stage 11 cannot process webhooks: keep `PAYMENTS_ENABLED=false` only if no live order is outstanding, otherwise stay on a Stage 11 release.
- **Data problem:** fix forward with audited operations (refund, reversal, support adjustment) in the admin portal, which keep the ledger consistent.
- **Disaster recovery:** restore the latest backup into a **new** database (see deployment.md), then run `payments:reconcile` against it before switching. Reconciliation compares every open order with Stripe and fulfils paid sessions once; Stripe's own event history (30 days) can be replayed to the webhook from the Dashboard. Retain the displaced database.

Recovery commands inside the server container:

```sh
compose exec -T server node apps/server/dist/payments/reconcile.js          # compare and repair open orders
compose exec -T server node apps/server/dist/progression/admin.js reconcile  # currency ledger check
```
