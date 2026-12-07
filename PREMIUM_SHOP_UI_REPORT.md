# Premium shop UI and purchase experience (Stage 11.4)

**Status: implemented and tested locally. Not deployed. Payments remain disabled (`PAYMENTS_ENABLED=false`) everywhere, including production.**

Every purchase below went through the real `stripe` SDK against the local Stripe stand-in ([fake-stripe.ts](apps/server/test/fake-stripe.ts)), with sandbox (`sk_test_`) keys only. No request reached Stripe and no money moved. The stand-in now also answers payment-intent and invoice reads, for receipts.

This stage builds on [Stripe Checkout](STRIPE_CHECKOUT_REPORT.md) (11.2) and [purchase fulfillment](PURCHASE_FULFILLMENT_REPORT.md) (11.3). Orders, webhooks and fulfillment are unchanged. Stage 11.4 adds:

- the premium storefront inside the existing shop;
- bundle try-on on the large organism preview;
- a sign-in gate for guests;
- delivery confirmation with an animation and a balance refresh;
- an account purchase history with Stripe receipts and support links;
- a server gate that keeps a sandbox away from ordinary players on a public host.

## 1. Before deployment: open decisions

1. **Private Room Customization is hidden.** No room code reads its entitlement yet, so the offer is marked unreleased in [commerce.ts](packages/game-config/src/commerce.ts) (`released: false`). The shop never lists it and checkout refuses it (409), even if an operator enables it or maps a Stripe Price. Migration 22 switches it off in existing databases, with a recorded catalog change ("not yet released"). To release it later, set `released: true` once private rooms apply the entitlement, then enable it through a recorded change.
2. **Support address.** `SUPPORT_EMAIL` is set in the local `.env`. Production needs the same line in `production.env` at deployment. The address is shown to every player.
3. **VIP membership** stays unpurchasable (`enabledByDefault: false`, no Price). The shop lists it at its server price as "Not yet available", under "VIP membership: a future monthly membership".

## 2. Storefront

The shop stays one dialog, so lobby navigation is unchanged. From top to bottom:

| Part               | Content                                                                                                                                                                                                                                                                                                                                            |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wallet             | Coins tagged **Earned** (gold) and crystals tagged **Premium** (violet), and a Purchase history button. A note: coins are earned and cannot be bought; crystals come from packs, bundles and Battle Pass rewards; real-money prices are in US dollars.                                                                                             |
| Fairness note      | "Cosmetic only: no design or purchase changes size, speed, mass, collisions, abilities or matchmaking."                                                                                                                                                                                                                                            |
| Section links      | Featured · Designs · Crystals · Starter · Bundles · Battle Pass · VIP (and Rooms, once released). The row stays pinned while scrolling, scrolls sideways on phones, and moves focus to the section heading.                                                                                                                                        |
| Hero preview       | The existing large animated organism with the selected design or, in bundle preview, every design in the bundle over the equipped look. Drag or use the arrow keys to steer the trail. Spawn and elimination effects replay. Collision size never changes.                                                                                         |
| Featured offers    | Up to three purchasable offers the player does not own, in a fixed order: Starter Bundle, Legendary Cosmetic Bundle, Premium Battle Pass, 1,200 Crystals. Nothing is featured by urgency.                                                                                                                                                          |
| Featured / Designs | The existing coin and crystal cosmetic catalog, unchanged.                                                                                                                                                                                                                                                                                         |
| Premium offers     | Sections for crystal packs, the starter bundle, legendary cosmetic bundles, the Premium Battle Pass and VIP membership. A private room customization section appears only once that offer is released. Each card shows artwork, rarity, exact contents (from the same product registry the server fulfils from), the price, billing and its state. |

Prices, availability and ownership come only from `GET /payments/catalog`. Real-money prices carry a **Real money** tag, the currency code (`$4.99 USD`) and the billing ("One-time purchase", "Current season only", "Billed monthly"). They never use the coin or crystal colours or icons.

The shop shows no discounts, struck-out prices, countdowns, scarcity or sales language. [shop.spec.ts](tests/browser/shop.spec.ts) and [premium-shop.spec.ts](tests/browser/premium-shop.spec.ts) assert that no such text appears.

## 3. Purchase flow

| Step           | Behaviour                                                                                                                                                                                                                                                      |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Select         | "Buy $14.99" on a card, a featured offer or the bundle preview.                                                                                                                                                                                                |
| Guest          | Without a signed-in verified account, the confirmation becomes "Sign in to purchase", with Sign in to buy (opens the account page) and Cancel. Nothing is sent to the server.                                                                                  |
| Confirm        | "Buy Legendary Cosmetic Bundle for $14.99? You will continue to Stripe's secure checkout to pay. Nothing is added until the payment is confirmed." Focus moves to the confirm button.                                                                          |
| Order creation | One checkout state for the whole shop. Every Buy and confirm button is disabled while the order is created, and repeated clicks send nothing. Each confirmation carries one request ID, so a retried request returns the same checkout.                        |
| Redirect       | Full-page navigation to `https://checkout.stripe.com/…` only. The client refuses any other address.                                                                                                                                                            |
| Pending        | "Confirming your payment…", updating by itself. After two minutes: "Still waiting for confirmation", with Check again and a support line.                                                                                                                      |
| Confirmed      | Only when the server reports the order **fulfilled**: "Purchase complete", a short burst of sparks, the contents added ("+60 crystals" and the design previews), then the account refreshes. The top-bar wallet glows and shows the gain (for example "+500"). |
| Failed         | "Payment not completed. No payment was taken." **Try again in the shop**, and a support line with the order reference.                                                                                                                                         |
| Cancelled      | "Checkout cancelled. No payment was taken." The Stripe session is expired. Same retry and support options.                                                                                                                                                     |

Nothing is granted or shown as owned before fulfillment. Balances are always re-read from the server. The wallet animation is driven by a server-reported increase, never by the click.

## 4. Purchase history

The history opens from:

- the shop's Purchase history button;
- the purchase status screen;
- the account page (Field network → Account → Purchase history, for registered accounts).

Each order shows:

| Field    | Values                                                                                                            |
| -------- | ----------------------------------------------------------------------------------------------------------------- |
| Product  | Offer name                                                                                                        |
| Amount   | Server amount and currency, for example `$4.99`                                                                   |
| Date     | When the order was created                                                                                        |
| Order    | Short reference (`2BC8ABAD`); the full ID on hover and in the support email                                       |
| Payment  | Awaiting payment, Paid, Not completed, Cancelled, Checkout closed, Refunded, Disputed, Charged back, Under review |
| Delivery | Delivered, Delivering, Removed after refund, Nothing delivered                                                    |
| Refund   | None, In progress, Partly refunded (with amount), Refunded                                                        |
| Receipt  | For paid orders: opens Stripe's receipt (one-time) or hosted invoice (subscription) in a new tab                  |
| Get help | `mailto:` to `SUPPORT_EMAIL` with the subject "MUTANT.IO purchase <ref>" and the full order ID                    |

Orders that never reached Checkout (a failed session creation, or a duplicate superseded by a newer request) are not listed. Abandoned and cancelled checkouts are listed, because the player saw them. Pages hold 25 orders, with "Show older purchases".

The Purchase history panel shows a **Test mode** badge in a sandbox.

## 5. Server changes

| Route                               | Access                                     | Result                                                                                                    |
| ----------------------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `GET /payments/catalog`             | Anyone                                     | Adds `signedIn` (a verified account is signed in) and `supportEmail`.                                     |
| `GET /payments/orders?before=<iso>` | Signed-in verified account; 120 per 10 min | The caller's own orders in this deployment's mode, newest first. 401 for guests, 400 for a bad cursor.    |
| `GET /payments/orders/<id>/receipt` | Owner only; 30 per 10 min                  | `{url}` from Stripe, or `null` before payment. Another account's order is 404, the same as a missing one. |

Notes:

- **Receipts.** `PaymentProvider.receiptUrl` reads `latest_charge.receipt_url` from the payment intent, or `hosted_invoice_url` from the latest invoice of a subscription. Only `https://pay.stripe.com` and `https://invoice.stripe.com` addresses are passed on; the server and the client both check this. No receipt URL is stored.
- **Sandbox audience.** `PAYMENT_SANDBOX_AUDIENCE` is `everyone` or `testers`. When unset it is `testers` under `NODE_ENV=production` and `everyone` otherwise. With `testers`, a sandbox catalog, checkout, order status, history and receipts are available only to admins (ADMIN_EMAILS or the admin list). Everyone else sees the shop with real-money offers "Not yet available" and gets 404 from every other payment route. Webhooks, fulfillment and reconciliation are unaffected. Live mode is always for everyone.
- **Configuration.** `SUPPORT_EMAIL` is optional and validated at start-up. Both new variables are documented in [.env.example](.env.example), [deploy/production.env.example](deploy/production.env.example), [compose.production.yaml](compose.production.yaml) and [docs/deployment.md](docs/deployment.md).
- **No schema change.** History reads the existing `payment_orders`, `payment_refunds`, `purchase_fulfillments` and `entitlement_revocations` tables.

## 6. Client structure

| File                                                                             | Role                                                                                                       |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| [premium-catalog.ts](apps/client/src/game/premium-catalog.ts)                    | Pure rules: section of each offer, contents from the product registry, featured order. Unit tested.        |
| [PremiumStore.tsx](apps/client/src/ui/PremiumStore.tsx)                          | Catalog loading, the single checkout state, offer cards, prices and actions. Replaces `PremiumOffers.tsx`. |
| [Shop.tsx](apps/client/src/ui/Shop.tsx)                                          | Wallet, section links, hero preview and bundle try-on, featured offers.                                    |
| [PurchaseStatus.tsx](apps/client/src/ui/PurchaseStatus.tsx)                      | Delivery celebration, balance refresh once on fulfillment, retry and support.                              |
| [PurchaseHistory.tsx](apps/client/src/ui/PurchaseHistory.tsx)                    | Account history, receipts and support.                                                                     |
| [App.tsx](apps/client/src/ui/App.tsx), [Lobby.tsx](apps/client/src/ui/Lobby.tsx) | Wallet gain animation; the Purchase history panel, also requested from the account page.                   |

The shop, status screen and history are loaded on demand, as before, so the lobby's first load and the arena renderer are unaffected. Animations respect reduced motion: crystal floating, the burst and the wallet glow switch off with `prefers-reduced-motion` or the in-game reduced-motion setting.

## 7. Tests

| Check                                                                                                                                             | Result        |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| [purchase-history.test.ts](apps/server/test/purchase-history.test.ts): two accounts over real HTTP                                                | 2 tests pass  |
| [premium-catalog.test.ts](apps/client/src/game/premium-catalog.test.ts)                                                                           | 3 tests pass  |
| [premium-shop.spec.ts](tests/browser/premium-shop.spec.ts), desktop and mobile                                                                    | 4 tests pass  |
| [checkout.spec.ts](tests/browser/checkout.spec.ts) and [shop.spec.ts](tests/browser/shop.spec.ts), updated for the sign-in gate and retry wording | see section 8 |

The server test covers:

- history for one account: a refunded pack (Refunded, Removed after refund, full refund), a delivered starter bundle and a cancelled checkout, newest first;
- a second account that sees only its own order;
- a receipt from Stripe's origin for the owner, and 404 for another account;
- a `null` receipt for an unpaid order;
- 401 for guests and unverified sessions, and 400 for a bad cursor;
- a `testers` sandbox: an ordinary player sees it as disabled and gets 404 on checkout and history, while an admin buys and sees the order;
- 404 on another player's order status.

The browser journey covers:

1. An unverified visitor sees every section and the fairness note. Prices are labelled as real money. No discount or urgency text appears. VIP is unavailable. The section links reach the bundles.
2. The visitor previews the Legendary bundle on the organism. Buying asks them to sign in, Sign in to buy opens the account page, and Stripe receives nothing.
3. **Player A** (an independent browser context) buys the Starter Bundle from Featured offers and pays on the intercepted Stripe page. "Purchase complete" shows "+60 crystals" and Reef Lattice, and the top-bar wallet changes from 0 to 60.
4. Player A opens the history from the status screen: Paid, Delivered. Receipt opens `https://pay.stripe.com/receipts/…` in a new tab. Get help is a `mailto:` with the order reference.
5. Player A buys 500 Crystals, and the wallet reads 560. A signed Stripe `refund.created` event then reaches the server, and the history shows Refunded and Removed after refund.
6. **Player B** opens the history from the account page and sees "No purchases yet". Reading A's order or receipt from B's session returns 404.
7. At tablet width (820×1180) the shop has no horizontal overflow.

A second browser test starts a `testers` sandbox server. An ordinary signed-in player sees no Test mode badge and no Buy buttons. An admin sees both.

## 8. Verification run

Run from the workspace root on Windows 11, Node 20.18, PostgreSQL in Docker (`pnpm db:up`).

| Command             | Result                                                                                                                                                                                                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm format:check` | clean                                                                                                                                                                                                                                                                                             |
| `pnpm lint`         | clean                                                                                                                                                                                                                                                                                             |
| `pnpm typecheck`    | clean                                                                                                                                                                                                                                                                                             |
| `pnpm test`         | 68 files, 649 tests pass                                                                                                                                                                                                                                                                          |
| `pnpm build`        | succeeds                                                                                                                                                                                                                                                                                          |
| `pnpm test:e2e`     | Full run: 133 passed, 1 failed, 2 skipped (34.7 min). The failure was the Stage 10 tour's shop check, which matched both the new "Featured" section link and the heading. After fixing the test, the tour, shop, checkout and premium shop specs pass (13 passed, 1 skipped by design on mobile). |

## 9. Screenshots

Captured by [premium-shop.spec.ts](tests/browser/premium-shop.spec.ts) with `PREMIUM_SCREENSHOTS` set. Sizes:

- desktop: 1440×900;
- mobile: 390×844 at 2× scale with touch;
- tablet: 820×1180.

They were taken against the Vite dev server with the WebGL renderer and are in [docs/screenshots/stage-11-4-premium-shop/](docs/screenshots/stage-11-4-premium-shop/).

| Screenshot                     | Shows                                                                                        |
| ------------------------------ | -------------------------------------------------------------------------------------------- |
| `premium-sections-*.png`       | Pinned section links, starter and legendary bundle cards with contents and real-money prices |
| `premium-bundle-preview-*.png` | The organism wearing the Legendary bundle, its contents and the purchase action              |
| `premium-sign-in-*.png`        | The guest sign-in gate                                                                       |
| `premium-confirm-*.png`        | Confirmation from Featured offers                                                            |
| `premium-delivered-*.png`      | Purchase complete with "+60 crystals", design previews and the wallet gain                   |
| `premium-history-*.png`        | A refunded crystal pack and a delivered bundle, with Receipt and Get help                    |
| `premium-sandbox-hidden-*.png` | What an ordinary player sees on a testers-only sandbox                                       |
| `premium-shop-tablet.png`      | The shop at tablet width                                                                     |

I inspected each capture. Two problems found this way were fixed before the final run: content showed through above the pinned section links, and featured offers squeezed their artwork into a narrow column.

## 10. Not done

- **Not deployed.** Payments stay disabled in production. Nothing reached Stripe.
- **Real sandbox.** The sandbox steps of the Stripe Checkout report, section 9, still need the account owner's Stripe sandbox. Add these checks to them: a real receipt and a real refund.
- **The Battle Pass card** describes the premium track but does not link to the Battle Pass panel.
- **Card refunds** are still issued in the Stripe Dashboard. The admin portal refunds shop (coin and crystal) purchases only.
