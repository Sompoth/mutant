# Stage 10 release report: seasonal progression, retention and monetization preparation

Status: **deployed to https://playmutant.io on December 7, 2026 at 04:24 UTC** as release `b07ba570d0ae9941510dd50699e10edcb65a050d`, schema 17. Test and performance results come from the local workstation. The production sections at the end come from the live site.

Stage 10 was built in seven parts. Each has its own detailed report:

| Part | Report                                                                          | Schema |
| ---- | ------------------------------------------------------------------------------- | ------ |
| 10.1 | [Observation Field lobby](LOBBY_UI_UPGRADE_REPORT.md)                           | 11     |
| 10.2 | [Seasons and progression engine](SEASON_PROGRESSION_REPORT.md)                  | 12     |
| 10.3 | [Seasonal Battle Pass](BATTLE_PASS_REPORT.md)                                   | 13     |
| 10.4 | [Missions, login rewards and achievements](MISSIONS_AND_ACHIEVEMENTS_REPORT.md) | 14     |
| 10.5 | [Cosmetic shop and inventory](COSMETIC_ECONOMY_REPORT.md)                       | 15     |
| 10.6 | [Seasonal events and ranked rewards](SEASONAL_EVENTS_REPORT.md)                 | 16     |
| 10.7 | [Product analytics](PRODUCT_ANALYTICS_REPORT.md)                                | 17     |

## Implemented features

Every feature below was checked in the browser through the ordinary interface, not only through its API. Screenshots are in [docs/screenshots/stage-10-release](docs/screenshots/stage-10-release), at desktop (1440 × 900), tablet (820 × 1180, touch) and mobile (390 × 844, touch, DPR 2). The tour that captures them is [stage10-tour.spec.ts](tests/browser/stage10-tour.spec.ts). It builds a realistic account: a registered player with a friend, a party and a clan, a finished first season with 12 ranked wins and a settled ranked reward, then lives, a purchase and an equipped design in the second season.

| Area                                          | Where in the interface                                                 | Screenshot (desktop)                                                                                                                                                                       |
| --------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Lobby, mode selection, level and XP, balances | Lobby: organism stage, mode cards, rail with level, coins and crystals | [01](docs/screenshots/stage-10-release/desktop-01-lobby.png)                                                                                                                               |
| Ranked matchmaking                            | Ranked Duel card and ranked lobby                                      | [02](docs/screenshots/stage-10-release/desktop-02-ranked-duel.png)                                                                                                                         |
| Account profile                               | Profile dialog (`@handle`, level, equipped look, history)              | [03](docs/screenshots/stage-10-release/desktop-03-profile.png)                                                                                                                             |
| Seasonal progression                          | Season details: level, XP, milestones, countdown                       | [04](docs/screenshots/stage-10-release/desktop-04-season-progression.png)                                                                                                                  |
| Seasonal ranked rewards                       | Season archive with the settled ranked reward                          | [05](docs/screenshots/stage-10-release/desktop-05-season-archive-ranked-reward.png)                                                                                                        |
| Battle Pass                                   | Battle Pass dialog, free and premium tracks, claims                    | [06](docs/screenshots/stage-10-release/desktop-06-battle-pass.png)                                                                                                                         |
| Daily missions, weekly challenges             | Missions dialog tabs                                                   | [07](docs/screenshots/stage-10-release/desktop-07-missions-daily.png), [08](docs/screenshots/stage-10-release/desktop-08-missions-weekly.png)                                              |
| Login rewards, achievements                   | Missions dialog tabs                                                   | [09](docs/screenshots/stage-10-release/desktop-09-login-rewards.png), [10](docs/screenshots/stage-10-release/desktop-10-achievements.png)                                                  |
| Cosmetic shop                                 | Shop: featured offers, rotation, rarity, prices                        | [11](docs/screenshots/stage-10-release/desktop-11-shop.png)                                                                                                                                |
| Inventory                                     | Collection with owned and equipped designs                             | [12](docs/screenshots/stage-10-release/desktop-12-inventory.png)                                                                                                                           |
| Featured events                               | Featured events dialog with the seasonal schedule                      | [13](docs/screenshots/stage-10-release/desktop-13-featured-events.png)                                                                                                                     |
| Friends, parties, clans                       | Social panel tabs                                                      | [14](docs/screenshots/stage-10-release/desktop-14-friends.png), [15](docs/screenshots/stage-10-release/desktop-15-party.png), [16](docs/screenshots/stage-10-release/desktop-16-clans.png) |
| Leaderboards                                  | Ranked standings                                                       | [17](docs/screenshots/stage-10-release/desktop-17-leaderboards.png)                                                                                                                        |

Tablet and mobile captures use the same numbers with the `tablet-` and `mobile-` prefixes. The tour runs against a simulated clock, so the dates in the captures are 60 days apart by design. Development builds show the DEV diagnostics control. Production builds do not.

Two gaps were found and fixed during this verification:

- The season archive did not show a settled ranked season reward, although the server stored and paid it. [SeasonDetails.tsx](apps/client/src/ui/SeasonDetails.tsx) now shows the tier, coins, badge, mode and qualifying match count.
- The ranked lobby showed the raw season ID (`season-2`). It now shows "Season 2".

The analytics dashboard (`/admin.html`) and the privacy page (`/privacy.html`) are covered in the [analytics report](PRODUCT_ANALYTICS_REPORT.md).

## Database migrations

Schema 11 → 17, applied by `admin.js migrate` before the server starts. Each version runs once inside one transaction.

| Version | Adds                                                                                                                                       |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 12      | Season calendar, XP journal, new nullable life receipt columns. Seeds the Genesis season from the existing ranked season ID.               |
| 13      | Battle Pass claims, entitlement grants and revocations. Widens the catalog currency check to allow `pass`.                                 |
| 14      | Mission assignments, mission rewards, login claims, achievement unlocks. Backfills achievements from existing receipts and ranked history. |
| 15      | Storefront, purchase records, offers. Widens the currency check to allow `crystals`. Earlier coin purchases gain a purchase record.        |
| 16      | Seasonal events, event claims and ranked season rewards. Seeds the event schedule.                                                         |
| 17      | Analytics events, aliases, daily activity, server samples, retention. Adds `profiles.analytics_opt_out` (default false).                   |

Nothing is dropped or rewritten. Preservation was tested against a copy seeded at the production release (`7b635af`, schema 11) with 40 accounts: lives, coin purchases, equipped designs, crystal credits, friends, identities and ranked matches, history and ratings. After the upgrade all 579 existing rows in 33 tables were unchanged and the ledger had no mismatches. The migration took 578 ms. The script is [migration-preservation.ts](tests/deployment/migration-preservation.ts).

Rollback was rehearsed on the same database. The production release's progression code ran against schema 17. It read profiles, recorded a life, bought and equipped a design, created a guest and reconciled with no mismatches. The Stage 10 code then read the same data and reconciled. The procedure is in [deployment.md](docs/deployment.md#stage-10-rollback).

## Economy configuration

| Setting                  | Value                                                                                                                               |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Currencies               | Coins (earned by play) and crystals (premium Battle Pass rewards now, paid packs from Stage 11). Separate balances, never negative. |
| Coins per public life    | Median 17, 90th percentile 82 in the seeded AI model. Daily gameplay cap 120.                                                       |
| Daily missions           | About 48 coins a day on average (29 for a new player).                                                                              |
| Login cycle              | 5, 5, 10, 5, 10, 10, 25 coins. A missed day pauses the cycle. No streak penalty.                                                    |
| Coin design prices       | Common 8–15, Rare 30–44, Epic 62–88, Legendary 120–160. Mythic designs 100–150 crystals.                                            |
| Time to a typical design | Common 0.1 days, Rare 0.2, Epic 0.4, Legendary 0.8 days at 30 minutes of play a day with missions and login.                        |
| Achievements             | 22 permanent achievements in six categories.                                                                                        |
| Farming limits           | Sandbox, practice and private rooms write no receipts. One absorption credit per opponent account per day.                          |

Every balance change goes through the append-only `currency_ledger` with an idempotency key. `pnpm db:reconcile` compares balances, purchases, claims and rewards with the ledger.

## Season configuration

| Setting               | Value                                                                                                                                                                                               |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Season length         | 45 days by default, UTC. Genesis keeps the existing ranked season ID (`season-1`).                                                                                                                  |
| Battle Pass           | 50 tiers. Tier 1 at 100 XP, each tier 20 XP more, tier 50 at 29,500 XP. Free and premium tracks.                                                                                                    |
| Premium               | A per-season entitlement. No checkout exists. Development grants are refused in production.                                                                                                         |
| Seasonal events       | Golden Harvest (days 0–7), Mutation Invasion (7–14), Void Awakening (14–21) and later events. Nothing in an event can be bought.                                                                    |
| Ranked season rewards | Need 10 legitimate matches against at least 3 opponents (at most 3 counted per opponent). Bronze 20 coins up to Grandmaster 200 coins, plus a tier badge. Settled 60 minutes after the season ends. |
| Rollover              | Scheduled with `season:schedule`. A season record is immutable once stored.                                                                                                                         |

## Test results

Run on December 6, 2026 on the local workstation.

| Check                 | Result                                                                                             |
| --------------------- | -------------------------------------------------------------------------------------------------- |
| `pnpm format:check`   | Passed                                                                                             |
| `pnpm lint`           | Passed, no warnings                                                                                |
| `pnpm typecheck`      | Passed                                                                                             |
| `pnpm test`           | 61 files, 601 tests passed in 64 s                                                                 |
| `pnpm build`          | Passed. No secret names or database URLs in the client bundle.                                     |
| `pnpm test:e2e`       | 122 passed, 2 skipped by design (tour is desktop-only; mouse focus is skipped on mobile), 38.9 min |
| Stage 10 browser tour | Passed at desktop, tablet and mobile (51 captures)                                                 |

The unit and integration suites cover each economy requirement: XP and level advancement, Battle Pass progress and free claims, development-only premium grants (refused on ordinary and production servers), mission completion, achievement unlocks, purchases, ownership, balances, duplicate claims, concurrent purchases and claims, season rollover and persistence across restarts.

Ranked Duel with independent registered sessions is covered by [ranked.spec.ts](tests/browser/ranked.spec.ts): two verified accounts in separate browser contexts search, confirm, finish a rated series and see the committed rating and tier change. The server suite covers duplicate searches, simultaneous acceptances, settlement exactly once, reversals and season separation.

### Gameplay regression

The full browser suite covers movement, splitting, food and enemy absorption, hazard splitting, ejection, abilities, counter-tools and merging.

The previous production-only absorption problem was rerun in real browsers with the mouse, under netem latency and packet loss, with lag compensation capped at 100 ms. Six RTTs (0, 50, 100, 200, 350, 500 ms) × ten scenarios: all 60 passed.

**Correction (December 7, 2026).** This section first called 100 ms the production policy. That was wrong. Since `7b635af`, production runs the 600 ms default (`LAG_COMPENSATION_MS=600`, confirmed in the running container). A later run at 600 ms covered four scenarios (`rush-ai`, `parallel-ai`, `pursuit-ai`, `escape`) at 0, 50, 100, 200 and 350 ms, one pass each. No escaping target was absorbed, and every kill was made while the cells touched. The other six scenarios have not been rerun at 600 ms. Every server kill produced one confirmed consume receipt in the attacker's browser, and no escaping or defended target was absorbed.

While running it, a harness defect was found and fixed: the probe counted only consume events the client had not already predicted, so a predicted and then confirmed kill looked like a missing receipt. It now reads the server's receipts from the frames the browser receives. The game code was not changed.

**Residual, not caused by Stage 10.** In the dash-at-a-fleeing-AI scenario (`rush-ai`), the browser can still draw a rival inside the attacker while the host says it is out of reach. This is the visual mismatch players reported. Measured on both builds with the same link:

| Configured RTT | Production release (longest false overlap) | Stage 10 candidate      |
| -------------- | ------------------------------------------ | ----------------------- |
| 50 ms          | 3,642 ms                                   | 888 ms                  |
| 100 ms         | 1,449 ms                                   | 0 ms (target absorbed)  |
| 200 ms         | 1,015 ms                                   | 568 ms                  |
| 350 ms         | 790 ms                                     | 42 ms (target absorbed) |

The candidate is better in every row, but the mismatch is not gone. It needs its own prediction work.

These figures were measured with lag compensation capped at 100 ms. At production's 600 ms, the released build's longest `rush-ai` false overlap was 0, 0, 0, 160 and 237 ms at 0, 50, 100, 200 and 350 ms RTT, from one pass each, so run-to-run variation is large.

## Performance results

Environment: Windows 11, Node 20.18, PostgreSQL in Docker. Chromium used SwiftShader (software WebGL). Dota 2, Krisp and Live Captions were running throughout, so absolute numbers are noisier than a quiet machine. Both builds ran in the same harness with database-backed accounts (`PROFILE_PROGRESSION=1`), so every seat has a guest account, receipts, missions, analytics and the economy, as in production.

Arena capacity, 20 seconds per step, production release → Stage 10 candidate:

| Guests | Server CPU (% of a core) | Memory (MiB) | Tick p95 (ms) | Snapshot batch p95 (ms) | Event loop p95 (ms) | Outbound (KB/s) | Overruns | Client FPS / 1% low |
| -----: | ------------------------ | ------------ | ------------- | ----------------------- | ------------------- | --------------- | -------- | ------------------- |
|      2 | 17 → 10                  | 122 → 97     | 3.5 → 0.7     | 3.0 → 3.3               | 16.1 → 16.0         | 24 → 12         | 0 → 0    | 60 / 54 → 60 / 53   |
|     10 | 25 → 20                  | 137 → 122    | 3.7 → 1.3     | 8.7 → 7.3               | 16.1 → 16.1         | 216 → 191       | 0 → 0    | 60 / 53 → 60 / 55   |
|     25 | 39 → 28                  | 167 → 137    | 3.6 → 2.3     | 17.2 → 13.2             | 16.4 → 16.4         | 916 → 773       | 0 → 0    | 60 / 53 → 60 / 55   |
|     50 | 58 → 62                  | 170 → 201    | 4.8 → 4.0     | 33.7 → 29.8             | 27.3 → 26.3         | 2,099 → 2,391   | 0 → 0    | 60 / 53 → 60 / 54   |

A repeat of the production release at 2 and 25 guests gave the same tick p95 (3.9 and 4.1 ms), so the gap is not run order. The progression, analytics and economy work does not slow the simulation. Tick and snapshot time are lower at every size. At 50 guests the candidate uses about 31 MiB more memory and sends about 14% more data. Raw results are in `.tools/final-verification/capacity-stage10-before.json` and `capacity-stage10-after.json`.

Account endpoint latency against PostgreSQL ([account-latency.ts](tests/performance/account-latency.ts)), with room receipts written at the same time:

| Endpoint               | One request, p50 / p95 (ms) | 50 at once, p50 / p95 (ms) |
| ---------------------- | --------------------------- | -------------------------- |
| GET profile            | 23 / 32                     | 217 / 403                  |
| GET battle-pass        | 10 / 14                     | 116 / 193                  |
| GET missions           | 25 / 31                     | 135 / 217                  |
| GET shop               | 7 / 11                      | 84 / 141                   |
| GET events             | 22 / 27                     | 106 / 156                  |
| GET seasons            | 7 / 10                      | 71 / 93                    |
| POST login-claim       | 19 / 28                     | 169 / 249                  |
| POST mission-claim-all | 27 / 36                     | 239 / 373                  |
| POST pass-claim-all    | 17 / 27                     | 195 / 256                  |
| POST buy               | 31 / 42                     | 212 / 398                  |
| POST equip             | 27 / 39                     | 164 / 358                  |

All 2,750 burst requests returned the expected status and the ledger reconciled. The burst figures are mostly waiting for the six-connection pool. These requests run outside the tick, so they do not delay the simulation.

**VPS.** The CPX21 (3 vCPU, 3.8 GB, 3 GB free) has room. At 50 guests on one arena the candidate used 62% of one core and 201 MiB. No upgrade is recommended from these measurements.

## Security review

| Area                  | Finding                                                                                                                                                                                                                                                                                             |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Development grants    | Refused at three layers when `NODE_ENV=production`: the configuration reader, the service constructor and each route. Production Compose sets `NODE_ENV=production` and does not pass `BATTLE_PASS_DEV_GRANTS`. Tests cover ordinary and production servers.                                        |
| Debug and lab tools   | Event tools and bot diagnostics need development mode and a non-production `NODE_ENV`. Preview modes are ignored in production.                                                                                                                                                                     |
| Purchases and claims  | The client never sends a balance. A purchase may carry the price the player confirmed. If the price changed, it is refused with 409. Claims take no dates or progress: the server clock and receipts decide. Every change is serialized under the profile row lock and recorded once in the ledger. |
| Entitlements          | Grants are keyed by the provider event ID. A redelivered event changes nothing, and a different event for a once-per-account product is refused. Premium needs a grant for that season.                                                                                                             |
| Sessions and requests | Session cookie is HttpOnly, SameSite=Lax and Secure in production. State-changing requests need JSON, the `x-mutant-request` header and an allowed origin. Request bodies are capped at 1 KB.                                                                                                       |
| Administrative routes | `/analytics/report` and `/analytics/export` need a verified session whose email is in `ANALYTICS_OWNER_EMAILS`. Everyone else gets the same 404. `/ops/metrics` answers only loopback. The operator CLI runs only inside the server container.                                                      |
| Exposure              | Only Caddy publishes ports. The server and database are on the internal network. Caddy overwrites the client IP header, so clients cannot spoof it.                                                                                                                                                 |
| Secrets               | The database password is read from a Docker secret file. `GOOGLE_CLIENT_SECRET` is server-only. No secret names or database URLs appear in the client bundle. A search of server log statements found none that print cookies, tickets or secrets.                                                  |
| Guest migration       | Covered by the Stage 9 and 10 social-auth tests and the Google upgrade browser checks (commit `8762ef1`).                                                                                                                                                                                           |
| **Open: low**         | The site sends no Content-Security-Policy. HSTS and Referrer-Policy are set. A CSP should be added before payments, allowing the provider's checkout domain.                                                                                                                                        |

## Payment preparation (Stage 11)

Real payments are not enabled. There is no provider, checkout, webhook or price. The boundary is ready:

- Stable product IDs in [products.ts](packages/game-config/src/products.ts): crystal packs, a starter bundle, Mythic designs, a 30-day cosmetic membership, private room lighting and `battle-pass.<season>`.
- `fulfillProduct` applies a product once per provider event, in one transaction with its ledger entries.
- `revokeEntitlement` records refunds and chargebacks.
- In development only, labelled simulations call the same boundary.

The interface for a payment provider and the prerequisites are documented in [docs/payments.md](docs/payments.md). Prerequisites that need the owner's decision: a provider account, tax registration, purchase terms and refund policy, the rule for reversing spent currency on refund, age and regional limits, and a CSP.

## Known limitations

- The `rush-ai` visual overlap described above.
- Results are from a busy Windows workstation with software WebGL. Production numbers will differ.
- Premium Battle Pass and crystal packs cannot be bought. Crystals come only from premium Battle Pass rewards, which nobody can own in production yet.
- The privacy page has a placeholder contact address. It must be filled in before launch.
- An application rollback leaves Battle Pass, missions, the shop and analytics unavailable until Stage 10 returns. The data stays stored.
- Burst requests to account endpoints queue on the six-connection pool, at up to about 0.4 s p95 for 50 simultaneous players.
- **Fixed after deployment:** a first-time visitor's lobby said "Missions are unavailable right now." until they played or opened the shop, because their guest profile did not exist yet. Release `e437213` shows "Play a match to start your daily missions." and adds a browser regression check. It went live on December 7, 2026 at 13:53 UTC (see [Follow-up release](#follow-up-release-e437213)).
- A new visitor's lobby shows "—" for both balances until their guest profile exists.
- `docker compose restart` stops the database and server together, so the server's final analytics flush can fail. Durable receipts and the ledger are not affected. Restart the server before the database.
- `ANALYTICS_OWNER_EMAILS` is not set in production, so the dashboard has no owner and returns "Not found" to everyone.
- No seasonal event is active on the first day of Genesis. Golden Harvest starts December 8 at 00:00 UTC.

## Manual testing instructions

1. Open the site as a new guest. Play a public Endless life until death. The lobby rail should show more XP and coins.
2. Open **Missions**. Check the daily, weekly, login and achievements tabs. Collect the login reward. The balance rises once and the button changes to "Collected today".
3. Open **Battle Pass**. Claim any reached free tier. The premium track says "Purchases open in a later update" and has no purchase button.
4. Open **Shop**. Buy a Common design with coins. Open **Collection**, equip it and start a life. A second browser in the same room should see it.
5. Open **Season** details and the archive. Check the countdown and milestones.
6. Open **Featured events**. Check the current event and its objectives.
7. Sign in with Google in a fresh browser. Coins, inventory and history should follow the account.
8. With two verified accounts in two browsers, choose **Ranked Duel**, confirm, play the series and check both ratings.
9. As an owner account, open `/admin.html`. Any other account should get "Not found".
10. Restart the containers. Repeat steps 2 and 4: balances, claims and inventory should be unchanged.

## Production deployment

Approved by the owner on December 7, 2026.

1. Commit `b07ba57` on `interaction-prediction`. Images built with `deploy/build-release.ps1` (104 MB bundle). Checksums verified on the host.
2. No rooms were open before activation.
3. Database checkpoint `/opt/mutant-io/backups/online-20261207T042150Z-ACMWgt`: a verified dump of all 33 schema-11 tables from release `7b635af`. This is the rollback point for the database.
4. `activate.sh` loaded the images, migrated 11 → 17 in one transaction (all six versions applied at 04:24:44 UTC) and started the stack. All three containers reported healthy. `production.env` was not changed, so Google sign-in credentials and every other secret are as before.

Application rollback: run `releases/7b635af0c9ed424f7b7a9691d67ce360c87896b3/activate.sh` on the host. This keeps schema 17, which the rehearsal showed the earlier release can use. A database rollback restores the checkpoint above into a new database, as described in [deployment.md](docs/deployment.md#stage-10-rollback). It discards everything written since activation.

## Production verification

Run from the workstation against https://playmutant.io with [stage10-production.ts](tests/deployment/stage10-production.ts): two independent browser contexts, a desktop guest (1440 × 900) and a mobile guest (390 × 844, touch). Measured ping from the workstation was 350–400 ms. Screenshots are in [docs/screenshots/stage-10-production](docs/screenshots/stage-10-production).

| Check                    | Result                                                                                                                                                                                                                                                                     | Evidence                                                                                                                                                 |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Existing account data    | Before and after migration, and again after a full restart, the 197 existing profiles have identical balances, inventory, lives, ledger rows, ranked history, ratings and identities (checksums of balance and inventory rows match). Ledger reconciliation: 0 mismatches. | Database fingerprints                                                                                                                                    |
| New lobby                | Loads with the Genesis season, 44 days 19 hours left.                                                                                                                                                                                                                      | [desktop](docs/screenshots/stage-10-production/desktop-01-lobby.png), [mobile](docs/screenshots/stage-10-production/mobile-01-lobby.png)                 |
| Gameplay                 | Both guests played in the same public room ("2 humans"), moving with mouse and touch and eating food. Life receipts were recorded for both.                                                                                                                                | [desktop](docs/screenshots/stage-10-production/desktop-02-arena.png), [mobile](docs/screenshots/stage-10-production/mobile-02-arena.png)                 |
| Earning                  | A 150-second life with 52 food paid 4 coins. Missions advanced from the same life (118 / 250 mass, 149 / 300 seconds).                                                                                                                                                     | [missions](docs/screenshots/stage-10-production/desktop-04-missions.png), [mobile missions](docs/screenshots/stage-10-production/mobile-13-missions.png) |
| Login reward             | Collected once: 4 → 9 coins. The button then reads "Collected today".                                                                                                                                                                                                      | [login](docs/screenshots/stage-10-production/desktop-03-login-reward.png)                                                                                |
| Battle Pass              | Tier 0 of 50 with 19 seasonal XP. Premium says purchases open later and has no purchase button.                                                                                                                                                                            | [desktop](docs/screenshots/stage-10-production/desktop-05-battle-pass.png), [mobile](docs/screenshots/stage-10-production/mobile-12-battle-pass.png)     |
| Shop purchase with coins | Bought Tidal Ink for 8 coins through the confirmation step (9 → 1) and equipped it. The lobby organism shows Tidal Ink.                                                                                                                                                    | [shop](docs/screenshots/stage-10-production/desktop-06-shop-purchase.png), [mobile shop](docs/screenshots/stage-10-production/mobile-14-shop.png)        |
| Inventory                | Collection lists Tidal Ink as equipped.                                                                                                                                                                                                                                    | [desktop](docs/screenshots/stage-10-production/desktop-07-inventory.png), [mobile](docs/screenshots/stage-10-production/mobile-15-inventory.png)         |
| Seasonal events          | Golden Harvest is scheduled for December 8–15 with its three objectives and rewards.                                                                                                                                                                                       | [events](docs/screenshots/stage-10-production/desktop-08-featured-events.png)                                                                            |
| Season progression       | Season dialog shows level and seasonal XP.                                                                                                                                                                                                                                 | [season](docs/screenshots/stage-10-production/desktop-09-season.png)                                                                                     |
| Ranked matchmaking       | A guest who chooses Find Ranked Match is asked to sign in to a verified account.                                                                                                                                                                                           | [ranked gate](docs/screenshots/stage-10-production/desktop-10-ranked-gate.png)                                                                           |
| Google sign-in           | The sign-in dialog opens Google's page, which names playmutant.io, with the `openid email` scope and the production callback `/arena-net/social/google/callback`.                                                                                                          | [sign-in](docs/screenshots/stage-10-production/desktop-11-sign-in.png), [Google](docs/screenshots/stage-10-production/desktop-12-google-consent.png)     |
| Analytics                | Session, gameplay, view and equip events were recorded for the test guests. The four test guests were then moved to the internal cohort. The report and export routes return 404 to the public.                                                                            | Database counts                                                                                                                                          |
| Gated routes             | `/analytics/report`, `/ops/metrics` and `/account/dev/simulate-purchase` return 404 from the internet.                                                                                                                                                                     | HTTP probes                                                                                                                                              |
| Restart persistence      | Database, server and proxy restarted together. The desktop guest still had 1 coin and Tidal Ink equipped. The existing accounts' checksums were unchanged.                                                                                                                 | [after restart](docs/screenshots/stage-10-production/desktop-20-after-restart.png)                                                                       |
| Live health              | After the restart: event-loop p95 10.4 ms, no HTTP or economy failures. Server 39 MiB, database 22 MiB, proxy 21 MiB at idle.                                                                                                                                              | `/ops/metrics`, `docker stats`                                                                                                                           |

Not verified in production, and why:

- **Completing a Google sign-in and seeing an existing account's data in the browser.** This needs a real Google account. The owner should sign in once and check coins, inventory and ranked history. The data itself is shown unchanged above.
- **A rated Ranked Duel between two registered players.** Production has two verified identities, and they are real people's accounts. Locally, two newly registered players in separate browsers finished a rated Duel through the lobby under 100 and 200 ms of added latency. Ratings settled at 1020 and 980.
- **Premium Battle Pass and crystal purchases.** These are intentionally unavailable in production.

## Follow-up release `e437213`

Approved by the owner on December 7, 2026. This release changes only the client's first-visit missions message. It has no migration or server behavior change.

1. Database checkpoint `/opt/mutant-io/backups/online-20261207T135136Z-uAAIYW`, verified, taken from release `b07ba57`.
2. `activate.sh` verified checksums and image labels, reported "Progression schema is current." (schema 17) and replaced the server and proxy. The database container kept running. All three containers reported healthy, and `current-release` records `e4372138ae666bbe103cb4a9250351333d1c5a06`. `production.env` was not changed.
3. `/ready` returns 200 from the internet. The server logged no errors after start.
4. A fresh desktop browser with no cookies sees "Play a match to start your daily missions." in the lobby, and does not see "Missions are unavailable right now." [Screenshot](docs/screenshots/stage-10-production/21-desktop-first-visit-missions.png)

Rollback: run `releases/b07ba570d0ae9941510dd50699e10edcb65a050d/activate.sh` on the host. Both releases use schema 17.
