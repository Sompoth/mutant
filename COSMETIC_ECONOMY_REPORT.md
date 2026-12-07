# Stage 10.5: Cosmetic shop, inventory and monetization preparation

Stage 10.5 adds a cosmetic shop on top of the existing economy. Balances, owned cosmetics and the append-only ledger carry over unchanged. Every design is appearance only. No real payment exists yet. The product registry and fulfillment boundary are ready for Stage 11. Not deployed.

## What existed and what was reused

The audit found these parts already in place, and Stage 10.5 builds on each of them:

- **Two balances.** `profiles.coins` and `profiles.crystals` hold the balances. A check constraint keeps each at zero or above.
- **Ledger helper.** `changeBalance` writes every change to the append-only `currency_ledger` under an idempotency key (`reason/source`). A trigger rejects edits.
- **Ownership.** The `inventory` and `equipment` tables hold owned and equipped items. Foreign keys stop anyone from equipping a design they don't own or using the wrong slot.
- **Appearance sync.** Equipping already sends an appearance change to every room. Rooms publish it to other clients.
- **Entitlements.** `entitlement_grants` and `entitlement_revocations` from the Battle Pass stage record premium grants.
- **Profile lock.** Every purchase, grant and claim takes a row lock on the profile.

Migration 15 adds the following without resetting anything:

- New tables for purchases, refunds, support adjustments and scheduled collections. All four are append-only.
- The catalog's currency check now allows crystals.
- The 20 new designs are seeded.
- Every earlier coin purchase gets a purchase record copied from its ledger entry. The upgrade tests start from populated version 11 and 12 schemas and confirm that balances, inventory and ledger reconciliation are unchanged.

## Currencies

| Currency           | How players get it                                                                             | What it buys                              |
| ------------------ | ---------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Coins (earned)     | Public arena lives (capped at 120 a day), missions, login rewards and Battle Pass coin rewards | 28 designs from 8 to 160 coins            |
| Crystals (premium) | Premium Battle Pass rewards (40 a season) now. Paid crystal packs in Stage 11.                 | 3 Mythic designs from 100 to 150 crystals |

Every amount is a whole number. Every change to either balance has a ledger entry with one of these reasons:

- Earning: `public-life`, `mission`, `login-reward`, `battle-pass`.
- Spending and returns: `cosmetic-purchase`, `purchase-refund`.
- Support and fulfillment: `support-adjustment`, `product-fulfillment`, `product-duplicate`.

No HTTP route accepts an amount or a balance. To buy, the client sends only the design ID and the price the player confirmed. The server refuses the purchase in any of these cases:

- The design is not currently listed.
- The price has changed since the player confirmed it.
- The balance is too low.
- The account already owns the design. This returns success but charges nothing.

A purchase writes its record, its debit and its inventory row in one transaction, under the profile lock. Two simultaneous purchases therefore cannot both spend the same balance. `pnpm db:reconcile` checks that every purchase has a matching debit and every refund a matching credit.

Support tools:

- `pnpm shop:refund <purchase> <reason>` refunds a purchase. It returns the price, removes the design from inventory and equipment, and keeps a permanent record. It applies only once.
- `pnpm shop:adjust <account> <coins|crystals> <amount> <reason>` records a correction. It refuses any change that would make a balance negative.

## Catalog

The shop sells 31 designs in all ten slots, including a new nucleus slot. Eleven come from Stage 8, and the Stage 8 Field Scout badge remains a free starter. Stage 10.5 adds 20 more. The 18 Battle Pass designs are still not for sale.

| Rarity    | Designs | Price range      |
| --------- | ------- | ---------------- |
| Common    | 7       | 8–15 coins       |
| Rare      | 9       | 30–44 coins      |
| Epic      | 8       | 62–88 coins      |
| Legendary | 4       | 120–160 coins    |
| Mythic    | 3       | 100–150 crystals |

The 20 new designs:

| Slot                              | Designs                                                                                            |
| --------------------------------- | -------------------------------------------------------------------------------------------------- |
| Skins                             | Reef Lattice (hexagonal chambers), Tiger Filament (forked stripes), Abyssal Bloom (opening petals) |
| Membranes                         | Cilia Crown (beating cilia), Aurora Film (shifting bands)                                          |
| Nucleus effects                   | Ember Core, Helix Nucleus (turning double strand), Twin Nucleoli, Quasar Heart (core with jets)    |
| Trails                            | Bubble Wake, Plasma Ribbon                                                                         |
| Spawn                             | Mitosis Split (two halves joining)                                                                 |
| Elimination                       | Spore Burst, Void Collapse (inward spiral)                                                         |
| Victory, emote, banners and badge | Bioluminescent Bow, Crown of Cilia, Spark Wave, Tidepool Banner, Nebula Banner, Founder Helix      |

Every drawn design has its own procedure. A test fails if two designs record the same drawing, so none can be a recolor of another. Designs are drawn over the real species artwork and scale with the cell's radius:

- Skins stay inside 0.86 of the radius and nuclei inside 0.5, so the outline, mass label and ability rings stay visible.
- Membranes reach at most 1.3 radii.
- Trails, spawn and elimination effects sit beside or behind the body.
- Alpha never exceeds 0.9.
- Spawn and elimination effects play once.
- The arena still hides cosmetics while an ability effect is active.
- Reduced motion stops the animation.

## Rendering cost

Each design draws at most 64 line or dot primitives; a unit test checks this across 24 sampled frames per design. The measured maximum per frame is:

| Design                     | Primitives |
| -------------------------- | ---------- |
| Cilia Crown                | 24         |
| Abyssal Bloom              | 20         |
| Spore Burst                | 10         |
| Helix Nucleus              | 8          |
| Reef Lattice, Quasar Heart | 7          |
| Every other design         | 5 or fewer |

Painting 60 organisms, each wearing four drawn designs, takes 0.47 ms per frame. That is the best of five trials of 120 frames on an i7-13700 with Node 20.18.0. The unit test requires it to stay under 2 ms. The browser captures use Chromium with SwiftShader through ANGLE and Vulkan; the arena capture showed 21 FPS. That figure measures software rendering, not GPU performance.

## Shop interface

The lobby's Shop panel loads on demand. The lazy chunk is 12.07 kB of JavaScript and 5.12 kB of CSS. It contains:

- **Balances.** Coins and crystals are shown separately, with a plain statement of where each comes from.
- **Live preview.** A large, square organism preview uses the real Protoform, Vesicle, Predator, Titan and Phantom artwork from the existing atlases. It shows the selected design over the player's equipped items. Players steer it by dragging or with the arrow keys. Spawn and elimination effects replay. The trail follows the heading.
- **Product details.** Each design shows its rarity, slot, description and real availability. Availability reads "Permanent listing" or "Listed in Bioluminescence until <date> UTC". A design that is no longer on sale but already owned says so.
- **Purchase confirmation.** Buy opens a confirmation that shows the balance after purchase, with focus on the confirm button. If the balance is too short, the button is disabled and the shortfall is stated: "You need 90 coins more." Owned designs show Equip or Unequip.
- **Browsing.** A featured row sits above collection chips (all designs, each collection with its end date, and Owned), category and rarity filters, and the product grid.
- **Premium offers.** Each registry product says "Not yet available". There is no checkout button.

There are no discounts, reviews, purchase activity, stock counts or countdowns. A browser test checks the dialog for words like "off", "only N left" and "reviews".

The Collection panel now has two tabs: an Inventory tab that browses and equips owned designs, and a Profile tab.

## Inventory and multiplayer

The server checks ownership on every equip. Equipping a design the player doesn't own returns 403. Equipped designs are stored in PostgreSQL, so they survive server restarts and new browser sessions. A test reads them back through a new adapter instance.

A two-socket test buys and equips a nucleus. It checks that a second client receives the new appearance, and that a second nucleus replaces the first. Cell count, spawn protection and split timing stay the same. Mass changes only by its normal decay. The simulation never sees appearance data.

The designs draw the same way over every species. Equipping one doesn't change collision, mass, speed, cooldowns, protection or matchmaking.

## Collections and availability

Collections are stored rows with real start and end dates. Once scheduled, a collection can't be edited. Operators schedule one with `pnpm shop:schedule <file>`. Migration 15 creates two:

- **Field Expansion** is permanent. It lists 14 of the new designs and features Quasar Heart, Tiger Filament and Cilia Crown.
- **Bioluminescence** ends with the active season, or 56 days after migration if no season is active. It lists Abyssal Bloom, Aurora Film, Crown of Cilia, Plasma Ribbon, Void Collapse and Nebula Banner.

The season's own catalog appears as another collection. Without a season, the original coin designs stay on permanent sale. When a listing ends, the server refuses new purchases, but owners keep the design and can still equip it. A test moves the clock past the end date to check this.

## Stripe preparation

The product registry in [products.ts](packages/game-config/src/products.ts) defines stable IDs and entitlement types:

| Product ID                                                    | Entitlement type   | What it grants                                                           |
| ------------------------------------------------------------- | ------------------ | ------------------------------------------------------------------------ |
| `crystals.pack-80`, `crystals.pack-420`, `crystals.pack-1000` | currency           | Crystals                                                                 |
| `bundle.starter`                                              | bundle             | 60 crystals, Reef Lattice, Ember Core and Bubble Wake. Once per account. |
| `cosmetic.abyssal-bloom`, `cosmetic.aurora-film`              | cosmetic           | The design                                                               |
| `membership.cosmetic-30`                                      | membership         | 30 days                                                                  |
| `room.aurora-lighting`                                        | room-customization | Private room lighting                                                    |
| `battle-pass.<season>`                                        | season-pass        | Delegates to the existing premium grant                                  |

`fulfillProduct(source, account, product)` is the entry point a Stage 11 webhook will call. `source` is the provider's event ID and serves as the key for the entitlement grant. One transaction records the grant and applies the crystals, coins and designs:

- A redelivered event changes nothing.
- A conflicting event ID is refused.
- The once-per-account check runs under the profile lock.
- A design the account already owns is credited at its listed price as `product-duplicate`.

No real payment exists, and no product has a working checkout button.

`BATTLE_PASS_DEV_GRANTS=true` enables `POST /account/dev/simulate-purchase` outside production. Each product then gets a "Simulate purchase (development)" button. These purchases go through `fulfillProduct` with the reason `development simulation`. The setting is refused in configuration and again in the service constructor when `NODE_ENV=production`. Without it, the route returns 404 and the shop shows "Not yet available". There are no loot boxes or randomized paid rewards.

## Balancing

`pnpm profile:economy` simulates a seeded public arena (seed 1701, 1,800 s, 40 normal-difficulty AI organisms). It tracks each AI life with the same counters as a real seat and prices it with the server's own `lifeEarnings` formula. `postgres.record` now uses that formula too. Results:

| Measure                                       | Value                                                        |
| --------------------------------------------- | ------------------------------------------------------------ |
| Lives                                         | 191                                                          |
| Median life                                   | 192 s                                                        |
| Coins per life                                | median 17, 90th percentile 82                                |
| Gameplay coins per play hour                  | 308 against AI, 325 if the same defeats were distinct humans |
| Time to reach the 120-coin daily gameplay cap | about 23 minutes                                             |
| Missions per day                              | 48 coins on average; 29 for a new player's easy set          |
| Login rewards per day                         | 10 coins on average                                          |
| Weekly challenges                             | 30–45 coins each, three a week                               |

Time to buy one typical design:

| Rarity    | Coin prices | Typical price | Play time at the measured rate | Days at 30 minutes a day, with missions and login rewards |
| --------- | ----------- | ------------- | ------------------------------ | --------------------------------------------------------- |
| Common    | 8–15        | 10            | about 2 minutes                | 0.1                                                       |
| Rare      | 30–44       | 38            | about 7 minutes                | 0.2                                                       |
| Epic      | 62–88       | 75            | about 15 minutes               | 0.4                                                       |
| Legendary | 120–160     | 150           | about 30 minutes               | 0.8                                                       |

All 28 coin designs cost 1,577 coins together. A player who reaches the daily cap and finishes average missions and login rewards earns about 178 coins a day, so they could own the whole coin catalog in about nine days. Weekly challenges shorten that.

The three Mythic designs cost 370 crystals in total. The premium Battle Pass track pays 40 crystals a season, so Mythics are effectively a paid option from Stage 11 onward. Nothing purchasable affects competitive play.

One limitation: the AI organisms play continuous, competent lives. A new human will probably earn less per hour, but the daily cap, missions and login rewards still dominate daily income.

## Tests

`apps/server/test/shop.test.ts` has 6 tests:

- **Catalog:** at least 24 distinct designs covering every slot and rarity, one drawing procedure per design, Mythics priced in crystals, unique product IDs.
- **Purchases:** buying with coins and with crystals; insufficient coins and crystals; a stale price; eight simultaneous requests for one design charging once; simultaneous designs that together exceed the balance, where every accepted purchase is paid in full and the balance never goes negative; reconciliation; the append-only purchase table.
- **Ownership and persistence:** equipping an unowned design is refused; equipment survives a restart; when a listing ends, purchases are refused but owned designs stay equippable.
- **Refunds, adjustments and fulfillment:** each applies exactly once; over-debits are refused; a design can be bought again after a refund; product fulfillment is idempotent, once-per-account products are enforced, duplicate designs are credited and unknown products are refused; the set of ledger reasons is checked.
- **HTTP:** an unauthenticated shop request returns 401; extra fields, a string price, unknown routes and the development route all fail with 400, 409 or 404, and the balance stays unchanged; the development simulation works only when enabled and records its reason.
- **Two-socket sync:** appearance reaches the second client with no effect on the organism's physical state.

`apps/client/src/rendering/cosmetic-patterns.test.ts` has 16 tests. They check each drawn design's primitive count, footprint and alpha, that every drawing is distinct, and the crowded-frame paint budget.

`tests/browser/shop.spec.ts` covers:

- The featured row, both filters and the absence of manipulative copy.
- Keyboard and pointer steering of the preview and switching species.
- Disabled Buy with the stated shortfall.
- Buy, cancel, confirm, and equip with focus management.
- The real end date of a limited listing.
- A second session that sees the purchase and is refused duplicate or stale purchases.
- The arena drawing four purchased designs without page errors.

`tests/browser/progression.spec.ts` now buys through the Shop and equips through Collection. Screenshots for the desktop and mobile projects are in `docs/screenshots/stage-10-5`: `*-shop.png`, `*-shop-confirm.png` and `*-arena-cosmetics.png`.

Other test changes:

- `apps/server/test/database.ts` gains `dropShopSchema`, and the version 11 and 12 upgrade tests use it.
- `apps/server/test/progression.test.ts` counts the larger catalog.
- `apps/server/test/missions.test.ts` had a test that failed randomly, depending on the mission assignment. It now includes earlier unclaimed missions, which Claim all correctly pays.
- `vitest.config.ts` raises the default case timeout to 15 s and caps the suite at eight worker threads. With 15 threads, database files that each migrate an isolated schema sometimes exceeded 5 s, and socket timing tests failed at random. Each passed alone. Capped, the suite passed three consecutive full runs in about 70 s, the same time as before.

## Verification

- `pnpm format:check`, `pnpm lint` and `pnpm typecheck`: pass.
- `pnpm test`: 573 tests pass. The suite passed three consecutive full runs in about 70 s with the eight-thread cap.
- `pnpm build`: pass. The lazy Shop chunk is 12.07 kB of JavaScript and 5.12 kB of CSS.
- `tests/browser/shop.spec.ts` and `tests/browser/progression.spec.ts`: pass on desktop and mobile.
- Full browser suite (`pnpm test:e2e`, Playwright on Chromium, desktop and mobile projects): 117 passed and 1 skipped in 42.5 minutes, with no source edits while it ran. The skipped case is the desktop-only mouse-steering check, which is skipped on the mobile project by design.
- Graphics renderer for the browser checks: ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver). These are software-rendered timings, not GPU numbers.
- Not deployed and not committed.

## Scope and limits

- No payment provider, checkout, tax handling or receipt email. These belong to Stage 11.
- The cosmetic membership and private-room lighting products are registered but have no client effect yet.
- Victory animations, emotes, banners and badges show glyphs in the HUD and profile.
- The procedural designs are drawn per frame with Pixi `Graphics`, as the Stage 8 cosmetics are. They are not baked into textures.
- Not deployed and not committed.
