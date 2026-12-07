# Payment integration

Stage 11.1 replaces the Stage 10 notes that were here. The payment architecture, product catalog, database schema, Stripe configuration, webhook endpoint and security requirements are in [PAYMENT_ARCHITECTURE.md](../PAYMENT_ARCHITECTURE.md).

In short:

- Offers and proposed prices, in integer cents: [commerce.ts](../packages/game-config/src/commerce.ts). What each one grants: [products.ts](../packages/game-config/src/products.ts).
- The provider boundary is [provider.ts](../apps/server/src/payments/provider.ts). The Stripe adapter is the only module that imports the Stripe SDK.
- Paid access is granted through `fulfillProductIn`, the same path as every other grant, inside the transaction that records the provider event.
- Payments are disabled unless `PAYMENTS_ENABLED=true`. Sandbox and live settings are separate variables.
- Development purchase simulation (`BATTLE_PASS_DEV_GRANTS=true`) still works outside production only.
- Stage 11.4 adds the premium storefront, purchase history and receipts. Players read only their own orders, in this deployment's payment mode: `GET /payments/orders` (history, newest first) and `GET /payments/orders/<id>/receipt` (Stripe's own receipt or invoice page). A sandbox is shown only to admins in production unless `PAYMENT_SANDBOX_AUDIENCE=everyone`. [Premium shop UI](../PREMIUM_SHOP_UI_REPORT.md)
