# Payment integration (Stage 11 prerequisites)

Stage 10 ships no real-money checkout. No payment provider, route, webhook or price exists. This note describes the boundary a provider such as Stripe would call, so payments can be added without rewriting the economy.

## What already exists

| Piece                | Where                                                                                                                | Contract                                                                                                                                                                                                                                                          |
| -------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stable product IDs   | [products.ts](../packages/game-config/src/products.ts)                                                               | `crystals.pack-80`, `crystals.pack-420`, `crystals.pack-1000`, `bundle.starter`, `cosmetic.<design>`, `membership.cosmetic-30`, `room.aurora-lighting` and `battle-pass.<season>`. IDs never change meaning once sold. A changed grant gets a new ID.             |
| Entitlement types    | `EntitlementType`                                                                                                    | `currency`, `cosmetic`, `bundle`, `season-pass`, `membership`, `room-customization`.                                                                                                                                                                              |
| Fulfillment          | `fulfillProduct(sql, { source, account, product, at, reason })` in [shop.ts](../apps/server/src/progression/shop.ts) | One transaction under the profile lock. `source` is the provider's event ID and the primary key of `entitlement_grants`, so a redelivered event returns `false` and changes nothing. A different event naming a once-per-account product is refused with 409.     |
| Premium Battle Pass  | `grantPremiumPass` in [entitlements.ts](../apps/server/src/progression/entitlements.ts)                              | Accepted from the season's announcement until its end. Unlocks every tier already reached.                                                                                                                                                                        |
| Ledger               | `changeBalance`                                                                                                      | Every crystal or coin change writes a ledger row with reason `product-fulfillment` and key `<product>/<source>`. A design already owned through a bundle credits its listed price as `product-duplicate`. `pnpm db:reconcile` checks balances against the ledger. |
| Refunds              | `revokeEntitlement(sql, { source, at, reason })`                                                                     | Records a revocation once. Time-bound and premium access end at `at`. Crystals already credited and rewards already claimed are not reversed (see open decisions).                                                                                                |
| Development fixtures | `POST /account/dev/simulate-purchase`, `/account/dev/premium-pass`                                                   | Exist only with `BATTLE_PASS_DEV_GRANTS=true`. Refused at configuration, at service construction and per route when `NODE_ENV=production`. They call the same `fulfillProduct` with reason `development simulation`.                                              |

## Fulfillment interface for a provider

A Stage 11 adapter belongs in `apps/server` beside the progression adapter. It should:

1. Create checkout sessions server-side for a signed-in, verified account. Put the account ID and the product ID in the provider's metadata. The client never sends a price or balance.
2. Receive the provider's webhook on a raw-body route outside `/account/*`. Verify the signature with the webhook secret before parsing. Reject unknown event types.
3. On a paid event, call `fulfillProduct({ source: <provider event or payment ID>, account, product, at: <provider timestamp>, reason: 'stripe checkout' })`. Return 2xx for `true` and `false` (already fulfilled). Return 409 and alert on a conflict.
4. On a refund or dispute, call `revokeEntitlement` with the original `source`.
5. Publish the new balance only after the transaction commits, as purchases do now.

The simulation tick never waits on any of this. Fulfillment uses the same database pool as other account requests.

## Prerequisites before enabling payments

- A provider account, tax and VAT registration, and published purchase terms and refund policy. These need the owner's approval and are outside this repository.
- Server-only environment values: provider secret key and webhook signing secret, kept in `production.env` like `GOOGLE_CLIENT_SECRET`. Only a publishable key, if any, may be browser-visible.
- A price table per product ID and currency, kept with the provider rather than in `game-config`.
- Decisions on reversing currency on refund (debit, allow a negative balance or block spending), age requirements and regional restrictions.
- A Caddy route for the webhook. The site sends no Content-Security-Policy today. If one is added, it must allow the provider's checkout domain.
- Tests: a redelivered webhook, a forged signature, concurrent deliveries of one event, a refund after spending, and fulfillment while the database is unavailable (the provider retries).
