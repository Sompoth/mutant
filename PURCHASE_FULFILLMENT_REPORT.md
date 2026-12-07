# Purchase fulfillment (Stage 11.3)

**Status: implemented and tested locally. Not deployed. Payments remain disabled (`PAYMENTS_ENABLED=false`) everywhere, including production.**

There is still no Stripe account, sandbox key or Stripe CLI on the development machine. The checks below ran against PostgreSQL and a local stand-in for the Stripe API. The stand-in signs events with the real `stripe` SDK (23.2.0, API `2026-11-18.endive`). **No request has reached Stripe.** The sandbox steps in [STRIPE_CHECKOUT_REPORT.md](STRIPE_CHECKOUT_REPORT.md) §9 still apply, with the extra checks in section 9 below.

The Stage 11.2 Checkout flow and the economy ledger are unchanged. The ledger is still the only path that grants anything.

## 1. Webhook endpoint

|                    |                                                                                                                                                                                                                                                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Public URL**     | `https://playmutant.io/arena-net/payments/stripe/webhook` (as proposed)                                                                                                                                                                                                                                                   |
| **Caddy**          | [deploy/Caddyfile](deploy/Caddyfile): `handle /arena-net/payments/stripe/webhook` has a 64 KB body limit, strips `/arena-net` and proxies to `server:2567`. Caddy's access log drops request headers, so `Stripe-Signature` is never logged.                                                                              |
| **Server route**   | `POST /payments/stripe/webhook` in [apps/server/src/payments/http.ts](apps/server/src/payments/http.ts)                                                                                                                                                                                                                   |
| **Authentication** | The Stripe signature only. The route has no session cookie and no CSRF token.                                                                                                                                                                                                                                             |
| **Exemption**      | [apps/server/src/server.ts](apps/server/src/server.ts) skips the browser `Origin` check for exactly this path and method (`POST`). Every other route, `POST /payments/checkout` included, still needs a same-origin browser request. The test sends a cross-site `Origin`: the webhook is accepted and checkout gets 403. |
| **Verification**   | `stripe.webhooks.constructEventAsync` checks the raw body against the endpoint secret, with the SDK's default 300 s tolerance. Verification cannot be disabled. A missing or wrong secret refuses every event.                                                                                                            |

Events that fail verification answer 400 and are **not stored**. Cloudflare's WAF and bot rules for this path have not been inspected, because Cloudflare was not to be modified. See section 9.

## 2. Events handled

| Stripe event                                                | Effect                                                                                                                           |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `checkout.session.completed`                                | Fulfills only if Stripe's retrieved session is `complete` and `paid`. An unpaid completion, for a delayed payment method, waits. |
| `checkout.session.async_payment_succeeded`                  | Fulfills after the same checks.                                                                                                  |
| `checkout.session.async_payment_failed`                     | Marks an open order `failed`. Nothing is granted.                                                                                |
| `checkout.session.expired`                                  | Marks an open order `expired`. Ignored if the order already moved on.                                                            |
| `refund.created`, `refund.updated`                          | Records the refund. A full refund revokes the grant and marks the order `refunded`. Partial refunds are recorded only.           |
| `charge.dispute.created`, `.updated`, `.closed`             | `disputed` while open. A lost dispute revokes the grant (`charged-back`). A won dispute restores `fulfilled`.                    |
| `invoice.paid`, `customer.subscription.updated`, `.deleted` | Unchanged from 11.1: the season pass is a one-time payment, and these paths serve a later subscription offer.                    |

Any other event type is verified and stored, then applied as `ignored` without touching an order.

## 3. Authoritative verification

The webhook payload is only a notice. For any checkout event that would fulfill, [orders.ts](apps/server/src/payments/orders.ts) retrieves the session from Stripe with `expand: ['line_items']`. The call runs **outside** the database transaction, so a slow Stripe never holds a row lock. In the transaction, `paid()` requires all of the following:

- **Order.** The session ID belongs to one of this order's attempts. The session's `metadata.order`, when present, equals the order ID.
- **Environment.** The event's `livemode` matches the deployment mode. A test event never reaches a live deployment, and a live event never reaches a sandbox.
- **Status.** `status = complete` and `payment_status = paid`.
- **Amount and currency.** `amount_total` and `currency` equal the order's stored price.
- **Product.** Exactly one line item, whose Price is the one this attempt was created with (`payment_attempts.provider_price`, new in migration 20).
- **Quantity.** Exactly 1.

A mismatch holds the order for review (`line item mismatch` or `amount mismatch`) and grants nothing. Unpaid, failed and expired sessions never grant. The success URL grants nothing on its own: the status endpoint retrieves the session server-side, and then goes through the same transition.

## 4. Durable inbox and idempotency

`payment_events` (key `provider, mode, event`) is now the inbox. Migration 20 adds `state` (`pending`/`applied`), `payload`, `attempts`, `next_attempt_at`, `last_error` and `applied_at`, plus a partial index on pending events.

1. **Receive.** Verify, then commit the event as `pending`, with its payload. Due time is 30 s ahead, so the inline attempt has priority. A redelivery of a stored event answers `duplicate`. If the stored event is pending and due, it is processed again.
2. **Process.** Retrieve from Stripe (section 3). Then one transaction:
   - claims the row `FOR UPDATE SKIP LOCKED`; a concurrent worker skips it;
   - locks the order;
   - grants through `fulfillProductIn`;
   - inserts `purchase_fulfillments`;
   - marks the event `applied`.
3. **Fail.** The transaction rolls back and nothing is granted. The row records the error and the attempt count, and is retried at 15 s, 30 s, 60 s and so on, capped at 1 h. Retries never stop. The webhook still answers **200 `queued`**: the event is safe, and a 5xx would only make Stripe redeliver what is already stored.
4. **Out of order.** A refund or dispute that arrives before its payment is retried for up to 72 hours. After that it is recorded as `unmatched` for an operator. A late `expired` or `failed` event after fulfillment is ignored.

**Constraints that make a double grant impossible**, even if the code above were wrong:

| Constraint                                                                        | Prevents                                   |
| --------------------------------------------------------------------------------- | ------------------------------------------ |
| `payment_events` primary key `(provider, mode, event)`                            | storing an event twice                     |
| `fulfillment_once` unique `(order_id) where invoice is null`                      | two one-time fulfillments of an order      |
| `fulfillment_invoice` unique `(invoice)`                                          | two grants for one invoice                 |
| `purchase_fulfillments.entitlement` primary key, referencing `entitlement_grants` | one grant counted for two orders           |
| `attempt_session` unique `(provider_session)`                                     | one Checkout session matched to two orders |
| `order_payment_intent` unique                                                     | a refund or dispute matching two orders    |

## 5. Products

Every product goes through `fulfillProductIn`, the economy's own purchase path. Grants are ordinary ledger and entitlement rows.

| Product             | Grant                                                                                    | Test result                                                                                                                                    |
| ------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Crystals (500)      | Ledger credit                                                                            | Balance rises by exactly 500 and stays after logout and server restart.                                                                        |
| Starter bundle      | The bundle's ledger and inventory grants                                                 | Granted once; still owned after re-login and restart.                                                                                          |
| Cosmetic bundle     | Inventory rows                                                                           | Granted once; still owned after re-login and restart.                                                                                          |
| Season premium pass | Season entitlement                                                                       | The tiers 1 to 4 the player had already reached become claimable at once. Claims derive from tiers reached, so nothing is lost by buying late. |
| Room customization  | `room.customization` entitlement (cosmetic lighting and themes for hosted private rooms) | Listed among the account's entitlements after restart.                                                                                         |

## 6. Recovery

- **Closed browser.** Fulfillment does not depend on the browser. If every webhook was lost, the reconciliation job finds the open order and retrieves its session. If paid, it fulfills through the same transition.
- **Background jobs** ([jobs.ts](apps/server/src/payments/jobs.ts)) run in the server process on unref'd timers:
  - inbox drain every 15 s;
  - reconciliation every 10 minutes, of orders older than 15 minutes;
  - both once at start-up, which recovers events left behind by a crash.
- **Operator command** ([reconcile.ts](apps/server/src/payments/reconcile.ts)):
  - development: `pnpm payments:reconcile [--dry-run] [--min-age=<minutes>] [--limit=<n>]`
  - production: `compose exec -T server node apps/server/dist/payments/reconcile.js --dry-run`

  The command needs shell access to the host. There is no HTTP trigger to protect. It prints counts plus order IDs and statuses only: no keys, emails or card details. The exit code is 2 when an operator is needed (`review`, `paidUnfulfilled` or `errors`). Every run is logged in `payment_reconciliations`.

- **Stranded attempts.** A checkout that stayed `creating` for over 60 s, because the server died before Stripe answered, becomes `abandoned`. The player can then buy again.
- **Pausing sales.** `PAYMENT_CHECKOUT_ENABLED=false` makes new checkouts answer 503 and marks offers unavailable. The webhook, the inbox, reconciliation, refunds and disputes all keep running. A disabled product is still fulfilled when it was already paid. Keep `PAYMENTS_ENABLED=true` while any order can still be paid, refunded or disputed. Turning that off makes the webhook answer 404.

## 7. Performance

All payment work runs in the HTTP handler or in background timers. Rooms and the simulation tick never import the payment module or wait on it. Storage is PostgreSQL only: no queue, cache or new service. A webhook costs:

- one insert;
- one Stripe GET, outside the transaction;
- one short transaction.

Timers do nothing when the inbox is empty, apart from one indexed query.

## 8. Tests

New file: [apps/server/test/payment-fulfillment.test.ts](apps/server/test/payment-fulfillment.test.ts). It runs against real PostgreSQL in an isolated schema, with real HTTP. 10 tests, passing on three consecutive runs:

| #   | Scenario                      | Checks                                                                                                                                                                      |
| --- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Success, every product        | Each product granted once through the ledger. Grants persist across logout and server restart. The premium pass unlocks earned tiers.                                       |
| 2   | Unpaid and mismatched         | Unpaid claim, unpaid completion, expired, failed, quantity 2, swapped Price, metadata order mismatch: nothing granted. Mismatches go to review.                             |
| 3   | Forged signatures             | Forged, altered, stale and unsigned events get 400 and are not stored. A signed cross-site webhook is accepted; a cross-site checkout gets 403.                             |
| 4   | Duplicates and concurrency    | Eight concurrent copies of one event, plus the async event, a status read and a reconcile, give exactly one grant.                                                          |
| 5   | Delayed confirmation          | An unpaid completion waits; `async_payment_succeeded` fulfills once.                                                                                                        |
| 6   | Out of order                  | A refund before its payment is queued, then applied after the payment. A late expiry is ignored.                                                                            |
| 7   | Failed DB transaction         | A trigger fails the fulfillment insert, then Stripe retrieval fails. The event stays pending with its error, then applies exactly once.                                     |
| 8   | Crash                         | A real child server process is SIGKILLed while its fulfillment transaction is blocked in `pg_sleep`. Its backend is terminated. A fresh store's start-up job fulfills once. |
| 9   | Closed browser, lost webhooks | A dry run reports without changing anything. Reconciliation fulfills, closes expired sessions and abandons a stranded `creating` attempt. The run is logged.                |
| 10  | Paused sales                  | With checkout paused and the product disabled, a paid order is still fulfilled, and still refunded.                                                                         |

Existing payment tests were updated for the inbox. An invoice that arrives before its order is now `queued`, then applied by the drain. The schema version is now 20.

**Results (2026-12-07):**

- `pnpm lint` and `pnpm typecheck`: clean.
- `pnpm test`: 64 files, 640 of 640 passed.
- `pnpm build`: succeeded.
- `pnpm format:check`: clean.
- `pnpm test:e2e` (desktop and mobile): 126 passed, 2 skipped. The skips are the same as in Stage 11.2.

## 9. Not done, and what the owner must do

- **No real sandbox.** Before enabling payments, in a Stripe sandbox:
  1. Create the endpoint at the URL above, subscribed to the event types in section 2.
  2. Put its signing secret in `STRIPE_WEBHOOK_SECRET`, on the server only.
  3. Run the 11.2 §9 steps, plus:
     - a delayed payment method;
     - a full refund from the Dashboard;
     - a test dispute;
     - `stripe events resend` for a duplicate.
  4. Run `reconcile.js --dry-run`.
- **Cloudflare.** Confirm that no WAF, bot-fight or challenge rule blocks `POST` requests from Stripe's IPs to this path. A challenged webhook fails silently until reconciliation catches it.
- **Not deployed.** Migration 20 runs at server start. Back up PostgreSQL first, as in [docs/deployment.md](docs/deployment.md).
- **Partial refunds** are recorded but do not revoke. Revoking crystals that were already spent is an owner decision ([PAYMENT_ARCHITECTURE.md](PAYMENT_ARCHITECTURE.md) §11).
