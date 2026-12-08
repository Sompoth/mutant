# Premium Battle Pass purchases and VIP membership (Stage 11.5)

**Status:** implemented and tested locally.

- Not deployed.
- No real subscription was created.
- Payments remain disabled (`PAYMENTS_ENABLED=false`) everywhere, including production.
- The VIP membership defaults to `off` in production (`VIP_MEMBERSHIP`) and stays off until it is approved.

**How it was tested.** Every purchase below went through the real `stripe` SDK against the local Stripe stand-in ([fake-stripe.ts](apps/server/test/fake-stripe.ts)), using sandbox (`sk_test_`) keys only. No request reached Stripe.

**What the stand-in now covers.** It also models Billing subscriptions:

- 30-day periods and invoices;
- failed renewals that leave the invoice open;
- the Customer Portal;
- `subscriptions.update` and `invoice_payments`.

`FakeStripe.renew()` plays the part of a Stripe test clock reaching the end of a period. Real Stripe sandbox test clocks were not run: no sandbox account or keys are configured on this machine (see section 9).

**What it builds on.** This stage builds on these earlier stages:

- the Stage 10 season framework;
- Stripe Checkout (11.2);
- [purchase fulfillment](PURCHASE_FULFILLMENT_REPORT.md) (11.3);
- the [premium shop](PREMIUM_SHOP_UI_REPORT.md) (11.4).

The webhook events the endpoint subscribes to are unchanged.

## 1. Before deployment: open decisions

1. **Approve VIP before enabling it.** Three separate settings each need a decision:
   - `VIP_MEMBERSHIP=everyone` (unset means `off` in production);
   - an enabled `membership.vip` product, through a recorded catalog change;
   - a monthly sandbox or live Price mapped in `STRIPE_*_PRICE_IDS`.

   `testers` lets admins try it on the public host first.

2. **Enable the Customer Portal in the Stripe dashboard.** Before VIP is offered, configure it for each mode with:
   - payment method updates;
   - invoice history;
   - cancellation at period end.

   The portal must not offer plan switching: there is only one plan.

3. **Smart Retries and dunning.** Stripe's retry schedule decides how long a subscription stays `past_due` before it is cancelled. The game needs no setting for this: access always ends with the last paid period (section 3).
4. **Private room themes are not offered.** Rooms cannot apply a theme yet, the same reason room customization is hidden ([Stage 11.4 report](PREMIUM_SHOP_UI_REPORT.md)). The membership lists only benefits the game can deliver today. Add themes as a benefit when rooms support them.
5. **Refund policy text.** Refunds and chargebacks end the access a payment bought. Designs and crystals already delivered are not taken back, as in Stage 11.3. The player-facing wording now says exactly that. The Stage 11.4 wording, "items from a refunded purchase are removed", was wrong and has been replaced. _Superseded by Stage 11.6:_ a full refund or lost dispute now also reverses the unspent purchased currency and the designs the payment delivered ([refund policy](docs/refund-policy.md), [payment operations](PAYMENT_OPERATIONS_REPORT.md)).

## 2. Premium Battle Pass

| Rule                        | Implementation                                                                                                                                                                                                                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Price and kind              | $9.99, one-time, one season. The confirmation, the pass page and the shop all say it does not renew or carry over.                                                                                                                                                                   |
| Season eligibility          | Sold from the season's announcement (`upcomingAt`) until **30 minutes before it ends** (`battlePassDefaults.purchaseCutoffMinutes`). After the cutoff, checkout answers 409 and the pass page no longer offers it.                                                                   |
| Checkout expiry             | A premium Checkout page closes at `min(now + 60 min, season end)`. A page opened before the cutoff therefore stays open at least 30 minutes, which is Stripe's minimum.                                                                                                              |
| Duplicates                  | One per account and season. Requests are serialized through the exclusive order key, and a second checkout answers 409. A late second payment is held for review and refund, as before.                                                                                              |
| Pending orders and rollover | The order records its season when checkout opens. Fulfillment uses that season, never the current one. A payment completed in the last minutes is still granted (`premiumGrantable`: announcement until season end), even if the webhook is processed after the next season started. |
| Retroactive tiers           | Premium unlocks every premium tier already reached. Free rewards already claimed stay claimed, exactly once (`reconcilePassClaims`).                                                                                                                                                 |
| Claim grace and expiration  | Unchanged from Stage 10: claims stay open until the season's `claimUntil` (`claimGraceDays`). The purchase confirmation states that date. Unclaimed rewards expire after it.                                                                                                         |

**Purchase access.** The Battle Pass page has a "Buy premium" panel. It appears only when the server lists the offer as purchasable, the season is on sale and the player does not already own it. The panel shows the cutoff time and the number of premium tiers already reached. Its confirmation repeats the terms: one season only, no renewal, reached tiers unlock at once, and claims open until the season's `claimUntil` date.

**Entitlement status.** Once owned, the panel is replaced by "Premium track active. Owned for <season>. A one-time purchase that does not renew."

## 3. VIP membership

**Offer.** $4.99 a month through Stripe Billing (`membership.vip`, a monthly Price). The membership is cosmetic only: [membership.ts](packages/game-config/src/membership.ts) touches no mass, speed, collision, ability, matchmaking, play reward or rating.

| Benefit                     | Kind      | Detail                                                                                                                                                                                      |
| --------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| VIP profile badge           | active    | Vanguard Crest (badge).                                                                                                                                                                     |
| Exclusive visual effects    | active    | Crown Halo (nucleus, new `crown` pattern), Stardust Wake (trail, new `stardust` pattern).                                                                                                   |
| Additional customization    | active    | Vanguard Field (profile banner).                                                                                                                                                            |
| Expanded personal analytics | active    | The player's own last 30 days, from their life receipts: totals, a daily breakdown and most-played species. Nothing compares players.                                                       |
| Monthly cosmetic reward     | permanent | Each paid period grants the next design the account does not own: six designs in a fixed order. Once all six are owned, each period grants 120 crystals. Rewards are kept after cancelling. |

**Ownership rules.** Member-only designs go into the inventory with the first paid period and stay there. While no paid period is current:

- they cannot be equipped (403);
- they are left out of the appearance published to other players;
- they reappear when the player subscribes again.

Monthly rewards are ordinary owned designs.

### Lifecycle

Access follows paid periods only. Each `invoice.paid` creates one entitlement that ends at that invoice's period end. Nothing is granted from the browser redirect or from `checkout.session.completed`.

| Event                             | Result                                                                                                                                                                                                 |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Creation                          | Checkout completes: the order is `paid` and the subscription is recorded. The first `invoice.paid` grants the period, the member-only designs and the first monthly reward.                            |
| Renewal                           | Each new `invoice.paid` grants the next period and the next monthly reward.                                                                                                                            |
| Duplicate invoice                 | The invoice ID is the key. Redelivery, or a new event about the same invoice, grants nothing.                                                                                                          |
| Failed payment                    | `customer.subscription.updated` reports `past_due`. No new period is granted, so access ends at the end of the last paid period. The page asks the player to update their payment method.              |
| Recovery                          | The open invoice is paid later (Smart Retries or a new card). Its `invoice.paid` grants that period and one reward.                                                                                    |
| Cancellation                      | From the membership page (`cancel_at_period_end`), or from the Customer Portal. Access already paid for is never shortened. "Keep my membership" undoes a pending cancellation.                        |
| Expiration                        | `customer.subscription.deleted` (`canceled`) releases the order, so the player can subscribe again. Monthly rewards stay.                                                                              |
| Refund or chargeback of one month | Matched to that month through the payment intent stored for the invoice. Only that period's entitlement is revoked; other months and the order stay fulfilled. One-time orders are refunded as before. |

**Invoice payment intents.** In this Stripe API version, invoice webhooks no longer carry the payment intent. The server reads it with `invoicePayments.list` before applying `invoice.paid`. This is the same pre-step that confirms a paid Checkout session.

### Membership page

The "VIP membership" lobby panel opens from the shop's VIP card, and from `/?membership=1`, which is where the Customer Portal returns. It shows:

- **Billing terms, before any purchase:**
  - the price, charged now and then monthly until you cancel;
  - cancellation at the end of the paid month;
  - what happens after a failed payment;
  - that payment is handled by Stripe;
  - that the membership is cosmetic only;
  - in test mode, that no real money is charged.
- **Status:** not a member, active and renewing, cancelled with an end date, payment failed, or ended.
- **Controls:** Subscribe, Manage billing (Customer Portal), Cancel at end of month, and Keep my membership.
- **Benefits,** each marked "While a member" or "Yours to keep".
- **Member designs,** with what is owned.
- **Personal insights,** while active.
- **Paid months,** with each month's reward and any refund.

The shop's subscribe confirmation also discloses the price, interval, renewal and cancellation terms.

## 4. Hiding unavailable options

- The premium store now lists only offers that can be bought, or that the player already owns, plus development simulations.
- With payments disabled, the store shows only the note "No real-money purchase is available yet". It no longer lists greyed-out "Not yet available" cards.
- The section jump links follow the same rule.
- The VIP offer is hidden for anyone outside `VIP_MEMBERSHIP`'s audience. In that case:
  - the catalog leaves it out;
  - `POST /payments/checkout` for it answers 404;
  - every `/payments/membership*` route answers 404.

  Webhooks for existing subscriptions are processed whatever the setting.

## 5. Server changes

**Migration 23** ([membership.ts](apps/server/src/payments/membership.ts)):

- **`subscription_periods`.** One immutable row per paid invoice, holding:
  - the invoice;
  - the payment intent, unique where present;
  - amount, currency and period end;
  - the entitlement;
  - the reward design or crystals.

  The row is the "exactly once per billing period" guarantee for rewards, and the key for per-period refunds.

- **Membership designs.** The 10 designs are seeded into `cosmetic_catalog` as never-sold (`currency='pass'`).

**`PaymentStore`** ([orders.ts](apps/server/src/payments/orders.ts)):

- reads the invoice payment intent;
- records each paid period and grants its rewards inside the fulfillment transaction;
- matches refunds and disputes to a period;
- applies the premium pass cutoff and checkout expiry clamp;
- new methods: `membership()`, `billingPortal()`, `setCancelAtPeriodEnd()` and `insights()`.

A cancellation made through the API is recorded with the same transition as its webhook.

**Provider** ([provider.ts](apps/server/src/payments/provider.ts) and [stripe-provider.ts](apps/server/src/payments/stripe-provider.ts)):

- `invoicePaymentIntent`;
- `createPortalSession` (the URL must be on `https://billing.stripe.com`);
- `updateSubscription`.

**Routes** ([http.ts](apps/server/src/payments/http.ts)). All need a signed-in verified account and are rate limited:

- `GET /payments/membership`;
- `POST /payments/membership/portal`;
- `POST /payments/membership/cancel {"cancel": boolean}`;
- `GET /payments/membership/insights` (403 unless active).

**Progression** ([postgres.ts](apps/server/src/progression/postgres.ts)):

- the equip guard checks active membership for member-only designs;
- the published appearance leaves them out while the membership is inactive.

**Purchase history.** A subscription order shows "Access ended after refund" only once every paid month has been refunded.

**Configuration.** `VIP_MEMBERSHIP` (`off`, `testers` or `everyone`; server-only) is documented in [.env.example](.env.example), [production.env.example](deploy/production.env.example), [compose.production.yaml](compose.production.yaml), [deployment.md](docs/deployment.md) and [payments.md](docs/payments.md).

## 6. Client changes

- [Membership.tsx](apps/client/src/ui/Membership.tsx): the membership page.
- [PassPurchase.tsx](apps/client/src/ui/PassPurchase.tsx): Battle Pass purchase access, in [BattlePass.tsx](apps/client/src/ui/BattlePass.tsx).
- [PremiumStore.tsx](apps/client/src/ui/PremiumStore.tsx) and [premium-catalog.ts](apps/client/src/game/premium-catalog.ts):
  - `listedOffers` and `purchaseTerms`;
  - the season-aware checkout;
  - subscription wording ("Subscribe $4.99/month", "Member");
  - the "Membership details" link.
- [payments.ts](apps/client/src/network/payments.ts): the membership API. A portal address outside `https://billing.stripe.com` is refused.
- [cosmetic-patterns.ts](apps/client/src/rendering/cosmetic-patterns.ts): the `crown` and `stardust` patterns, within the existing primitive and footprint budgets.

## 7. Tests

**[premium-entitlements.test.ts](apps/server/test/premium-entitlements.test.ts):** real HTTP, the real SDK against the stand-in, signed webhooks and an isolated schema.

- **Battle Pass, retroactive.** Retroactive tier unlock; a free reward claimed earlier stays claimed; a duplicate purchase is refused; pass claims reconcile.
- **Battle Pass, cutoff and rollover:**
  - the cutoff refuses checkout and hides the offer;
  - the Checkout expiry is clamped to the season end;
  - a payment completed one minute before the end, with its webhook processed after rollover, grants the original season only;
  - a new order after rollover is for the new season.
- **VIP hidden.** With `off` and `testers`, VIP is not listed, cannot be bought, and its page answers 404. The production default is `off`.
- **VIP lifecycle:**
  - redirect without a grant;
  - creation, with member designs and the first reward;
  - a duplicate invoice;
  - equipping;
  - renewal with the next reward;
  - insights;
  - a failed renewal (`past_due`): access ends with the paid period, member designs are hidden and refused, monthly designs still work;
  - recovery;
  - the Customer Portal and its return URL;
  - cancel, resume and cancel;
  - expiry, with rewards kept and the player able to subscribe again;
  - ledger reconciliation.
- **VIP refund of one period:**
  - all designs owned, so each period grants 120 crystals once;
  - a pending, then succeeded, then redelivered refund of the renewal revokes only that month;
  - the first month and the order are untouched.

**Updated tests:**

- the migration test now expects version 23;
- design counts include the membership designs;
- pattern bounds cover the member designs;
- premium catalog helper tests;
- browser specs no longer expect "Not yet available" cards.

**[premium-entitlements.spec.ts](tests/browser/premium-entitlements.spec.ts)** (Playwright, desktop 1440×900 and mobile 390×844):

- **VIP:** terms before purchase; the subscribe confirmation; Checkout; activation only after the signed `invoice.paid`; the active page with designs, insights and paid months; cancel, keep and cancel; the Customer Portal redirect.
- **VIP hidden** where it is not approved.
- **Battle Pass:** purchase from the pass page, with its disclosure and confirmation; the "Premium track active" status after delivery.

The premium e2e harness moved to [premium-harness.ts](tests/browser/premium-harness.ts), shared with [premium-shop.spec.ts](tests/browser/premium-shop.spec.ts).

## 8. Verification run

Run on Windows 11 from the workspace root, with the local PostgreSQL started by `pnpm db:up`. Graphics: Chromium headless (Playwright), software rendering.

| Check               | Result                                                                                                                                                                                                                                                                       |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm format:check` | Passes after formatting. The only remaining warning is the untracked `.vscode/settings.json`, which is not part of this change.                                                                                                                                              |
| `pnpm lint`         | Passed.                                                                                                                                                                                                                                                                      |
| `pnpm typecheck`    | Passed.                                                                                                                                                                                                                                                                      |
| `pnpm test`         | 69 files passed, including the 5 new premium entitlement cases.                                                                                                                                                                                                              |
| `pnpm build`        | Passed.                                                                                                                                                                                                                                                                      |
| `pnpm test:e2e`     | 138 of 140 passed. The 2 failures (`progression.spec.ts` and `ranked.spec.ts`, desktop) were `ECONNREFUSED 127.0.0.1:15432`: the local database container restarted during the 35-minute run. Both specs were rerun on desktop and mobile afterwards, and all 4 runs passed. |

Earlier, a run of the five affected specs found two problems: an outdated refund label in `premium-shop.spec.ts`, and an invoice delivered before its Checkout completion in the new VIP spec, which the server correctly queued. Both specs were fixed and passed (10 of 10). Screenshots then showed two layout problems: the Battle Pass purchase panel overflowed sideways on mobile, and the membership text was oversized. Both were fixed and the screenshots were recaptured.

Screenshots are in [docs/screenshots/stage-11-5-premium-entitlements](docs/screenshots/stage-11-5-premium-entitlements):

- `vip-terms-*`, `vip-confirm-*`, `vip-active-*` and `vip-cancelled-*` (desktop and mobile);
- `vip-hidden`;
- `pass-confirm-*` and `pass-owned-*` (desktop and mobile).

## 9. Not done

- **Real Stripe sandbox and test clocks.** No sandbox account or keys are configured here, so nothing ran against Stripe's API. Before enabling VIP, run the lifecycle against the sandbox with a test clock:
  1. subscribe;
  2. advance one month;
  3. fail a payment with card `4000 0000 0000 0341`;
  4. recover;
  5. cancel from the portal;
  6. advance past the period end.

  Then check `pnpm payments:sandbox-check`.

- **Private room themes:** not implemented (section 1).
- **Deployment:** not deployed. VIP stays off in production by default.
