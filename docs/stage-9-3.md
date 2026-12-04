# Stage 9.3 · Competitive matchmaking and skill rating

## Playing ranked

Open **Ranked Duel** in the multiplayer lobby. A verified account can search solo in the displayed region. Searching shows the time since the server accepted the entry and the measured regional latency. Both players have to confirm the same proposal. The opponent introduction uses each competitor’s field profile name and entry rank. **Play Again** returns to matchmaking. The main **Practice** card opens **Practice Duel (AI)** when the room directory offers it. **Play sandbox** opens local practice. The room browser also lists available competitive rooms. See the [lobby access and Duel testing guide](lobby-access.md). The final release gives direct **Unrated Duel** its own `UNRATED_DUEL_ENABLED` opt-in.

The lobby shows the current season, rating, placement progress, wins, losses, draws, win rate and progress toward the next tier. Win rate counts wins divided by all completed series, including draws. Recent history includes the last 12 committed changes. Promotions and demotions respect the field’s motion setting. Public and friends leaderboards page through placed players in rating order, with a stable account tie-break. Places are relative to the visible list. Profile privacy, blocks, closed accounts and moderation restrictions apply to every page. A player can see their own standing when their profile is private.

## Ratings and seasons

Each account has a separate standing for each mode and season. Ranked Duel scores one series as a win (1), draw (0.5) or loss (0). Both expected probabilities use the two pre-update ratings. Each player’s change is their own K multiplied by the difference between actual score and expected probability, rounded to the nearest integer with symmetric handling of half points. A provisional player can gain more than an established opponent loses. Rounds, margin of victory, purchases and cosmetics contribute zero to the calculation. Survival has its own storage key and requires a placement-specific scoring policy before it can open.

| Server variable                                      | Default                       | Meaning                                                                                                                             |
| ---------------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `RANKED_SEASON`                                      | `season-1`                    | Starts a new independent standing when changed. Lowercase letters, digits and hyphens up to 40 characters. `preseason` is reserved. |
| `RANKED_STARTING_RATING`                             | 1000                          | First seasonal rating.                                                                                                              |
| `RANKED_PLACEMENT_MATCHES`, `RANKED_PLACEMENT_K`     | 10, 40                        | The first ten series update the visible provisional rating. Completing the tenth awards the first tier.                             |
| `RANKED_STANDARD_K`                                  | 32                            | Applies after placements.                                                                                                           |
| `RANKED_ESTABLISHED_MATCHES`, `RANKED_ESTABLISHED_K` | 100, 16                       | Applies from the player's 101st series.                                                                                             |
| `RANKED_SCALE`                                       | 400                           | Elo expectation divisor.                                                                                                            |
| `RANKED_TIER_FLOORS`                                 | 1000,1200,1400,1600,1800,2000 | Inclusive floors for Silver, Gold, Platinum, Diamond, Master and Grandmaster. Placed players below Silver are Bronze.               |

The room reservation freezes the season and the complete rule set for its result. The PostgreSQL v9 migration archives the former duel ratings and W/L/D counts under `preseason`. The v8 result rows remain available with their original identities and scores. That schema did not record per-match timestamps. A delayed v8 receipt retains its original calculation and affects preseason only.

## Queue policy

One PostgreSQL reservation per account covers waiting, ready check, room admission and play. The server authenticates the session, checks moderation and party size, and checks connected arena occupancy. A one-use nonce measures the elapsed time from a server response to the complete challenge echo arriving back in the same region. This sample includes browser scheduling and HTTP overhead. Supplying a client rating, latency or opponent is outside the join contract.

The dispatcher takes a schema-scoped transaction lock and chooses the oldest eligible entry with a compatible opponent. Among that player's candidates it prefers the closest skill, then closest latency. Both players must have waited long enough for expansion. A ready check consumes a regional room slot. Assignments exclude accepted friends, blocks in either direction, and pairs over the rolling encounter limits. These limits span seasons and count encounters after both players enter. Waiting status contains only the caller's state. The service publishes neither queue estimates nor simulated opponents.

| Server variable                                                                        | Default         | Effect                                                                                     |
| -------------------------------------------------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------ |
| `RANKED_INITIAL_GAP`, `RANKED_GAP_STEP`, `RANKED_EXPAND_SECONDS`, `RANKED_MAXIMUM_GAP` | 75, 25, 10, 500 | Start 75 Elo apart and add 25 every ten seconds up to 500.                                 |
| `RANKED_MAXIMUM_RTT_MS`, `RANKED_INITIAL_LATENCY_GAP_MS`, `RANKED_LATENCY_STEP_MS`     | 1200, 150, 50   | Limit measured regional RTT and expand the mutual latency difference on the same interval. |
| `RANKED_REPEAT_MINUTES`, `RANKED_DAILY_PAIR_LIMIT`                                     | 30, 2           | Minimum time between the same pair and maximum encounters per rolling 24 hours.            |
| `RANKED_READY_SECONDS`, `RANKED_ARRIVAL_SECONDS`                                       | 20, 45          | Separate confirmation and private room arrival deadlines.                                  |
| `RANKED_EARLY_DEPARTURE_SECONDS`                                                       | 90              | Requeue delay for the departing seat after both players enter and before round one starts. |
| `RANKED_HEARTBEAT_SECONDS`, `RANKED_PROBE_SECONDS`                                     | 30, 12          | Expire abandoned searches and unused latency challenges.                                   |
| `RANKED_QUEUE_CAPACITY`, `RANKED_PAGE_SIZE`                                            | 128, 20         | Bound waiting entries per worker and results per ladder page.                              |

`ARENA_REGION` identifies the real endpoint. A server without a region label uses `local`. `MAX_ACTIVE_ROOMS` covers all arena types, including reserved duels. `RANKED_DUEL_ENABLED` defaults to false. A development duel preview can enable the queue when PostgreSQL progression is available. These settings and the optional overrides above are server-only.

## Authority and recovery

Stage 9.2 allowed two verified accounts to choose the same direct room and earn rating. Stage 9.3 moves rating eligibility to a server-assigned pair. The direct room still supports an unrated human duel.

- Browsers use the existing same-origin account cookie and JSON mutation checks. Search, cancel and ready commands carry the expected proposal ID where applicable. Accepting twice is idempotent. A failed allocation clears the reservation. A decline preserves the other player's queue age. At a ready timeout, a player who already accepted keeps their place while the missing player leaves the queue.
- A worker creates a private Colyseus room after both confirmations, checks session-bound grants and consumes each admitted seat once. Joining by room name or ID alone cannot start a rated match. After admission the existing room owns the countdown, input, simulation, absorption, score and reconnect budget. Matchmaking and PostgreSQL calls run outside the fixed-step gameplay loop.
- A departure before both players meet, or a host failure before a decision, earns no rating. Leaving after seeing the opponent but before the first round imposes the early-departure hold on the departing seat. In a started series explicit departure, sign-out or exhausted cumulative reconnection grace produces a rated forfeit.
- The host emits a single result receipt with the match UUID and finish time. The durable progression outbox writes it to disk before applying it to PostgreSQL. A transaction locks the assignment and both accounts in stable order, verifies both participants, mode, season and finish interval, then records both outcomes and releases both reservations. The assignment retains the host's result reason and forfeit cause for review. Uniqueness constraints and an append-only history protect retries. Coins, XP and equipment use their existing ledger.
- On graceful shutdown the server releases pending searches and voids unfinished rooms. After an abrupt process loss, the next dispatcher or status check reclaims expired reservations using the stored deadlines. The default playing lease expires 12 minutes 24 seconds after the second socket admission. Waiting searches expire after 30 seconds without a heartbeat. A durable result completed inside the original lease may still settle on replay. An undecided series produces no grant. Operators can invalidate a match with `pnpm --filter @mutant-io/server exec tsx src/progression/admin.ts ranked-void <match-uuid> "<reason>"` against the intended database. A correction appends an equal and opposite adjustment to each current rating and removes the series from W/L/D. Original history and later opponents’ results remain auditable. Repeating invalidation has no additional effect.

Account verification, opponent limits and privacy checks reduce win trading. Coordinated losses by unrelated verified accounts still require human review. Region selection reflects the existing single-server deployment. Cross-region routing and survival placement scoring remain future work.

## Local verification

Tests ran on December 3, 2026 against disposable PostgreSQL schemas, local Colyseus listeners and the existing Chromium desktop and touch projects. Two independent browser contexts registered accounts through the real email verification flow with a local test mailbox. The fixture seeded prior standings to put both players one result away from a tier change. The table records the focused browser run.

| Browser workload           | Target RTT | Server-measured queue probes | Ordered-stream stalls | Result                                                                       |
| -------------------------- | ---------: | ---------------------------: | --------------------: | ---------------------------------------------------------------------------- |
| Desktop, 1440 × 900        |     100 ms |               273 and 373 ms |                    24 | Aster won 2–0. 990 → 1011 completed placement into Silver.                   |
| Touch emulation, 390 × 844 |     200 ms |               290 and 291 ms |                    26 | The same series put Lumen at 985 from 1002 and displayed demotion to Bronze. |

PostgreSQL and WebSocket regression passed all 502 Vitest cases across 46 files in 58.51 seconds. This included simultaneous joins and confirmations, reservation capacity and failure, session and party eligibility, friend and block exclusions, widening skill and latency bands, replayed or mismatched grants, opponent limits, cumulative reconnect expiry and sign-out. Storage tests exercised a failed rating transaction, recovery from the receipt directory, eight concurrent duplicate settlements, delayed draw settlement, invalidation, archival migration and mode isolation. Two existing social tests had exceeded their five-second limits while the browser suite was also running. The isolated full run passed with the original limits.

Each browser series produced exactly two history entries, +21 and −17, using placement and standard K respectively. Both tested keyboard search, cancellation, independent ready confirmation, server-owned profile names, normal in-game ejection, return to queue, both leaderboard pages, opening the opponent's public field profile and repeat-opponent exclusion. The latency columns record separate application-level observations. The ordered-stream harness introduces jitter and head-of-line stalls. The separate Linux NetEm run measures kernel packet drops.

The final, isolated Playwright run passed 85 cases in 21.6 minutes. The desktop-only mouse-focus test was intentionally skipped on touch. This run measured regional probes of 258 and 261 ms on the 100 ms profile and 296 and 315 ms on the 200 ms profile. An earlier full run passed 84 cases in 20.6 minutes and timed out on one desktop sandbox absorption assertion while the Vitest workload was starting. Both steering cases and both ranked cases passed a focused rerun in 2.5 minutes, and the final full run passed the same steering assertions.

Eight independently authenticated SDK clients submitted concurrent searches and duplicate confirmations for four real private rooms. With four local room slots, the harness took 278 ms from entry to four proposals, 124 ms from accept requests to all four reservations, and 3149 ms for socket admission plus countdown. The harness explicitly triggered dispatch. These times exclude players deciding when to accept. One active player signed out and received a loss. The host then shut down with three active series. Those three were void, with zero rating entries and zero leftover reservations. A separate test reconnected a player twice, exhausted the original grace budget and recorded exactly 1020 / 980 with the forfeit cause retained.

A separate dispatcher workload submitted 128 concurrent verified-session fixtures to a fresh database schema. All 128 entered within 867 ms and request p95 was 862 ms. A 129th entry was refused at the configured capacity. Opening eight proposal slots produced eight ready checks in 279 ms and left 112 players waiting. This workload measures the PostgreSQL queue and reservation code. The four-room test above exercises actual WebSocket admission.

## Gameplay network regression

Two independent browser clients exercised ordinary Endless Arena controls under Linux NetEm with 3.3% random packet loss and directional jitter of up to 16 ms. The prior column is the Stage 9.2 run of the same workload on this workstation. Each feedback time measures one action in that profile.

| Target RTT | Observed WebSocket RTT | Local movement | Local split, Stage 9.2 | Local split, Stage 9.3 | Packet drops / TCP retransmissions |
| ---------: | ---------------------: | -------------: | ---------------------: | ---------------------: | ---------------------------------: |
|      20 ms |                 351 ms |         0.8 ms |                 2.3 ms |                 7.5 ms |                            47 / 25 |
|      50 ms |                  74 ms |         1.0 ms |                 8.4 ms |                 3.2 ms |                            31 / 14 |
|     100 ms |                 120 ms |         0.9 ms |                 9.2 ms |                 7.0 ms |                            32 / 18 |
|     200 ms |                 241 ms |         6.9 ms |                 3.8 ms |                 6.7 ms |                            50 / 34 |
|     350 ms |                 374 ms |         2.0 ms |                 4.1 ms |                 4.5 ms |                            48 / 30 |
|     500 ms |                 538 ms |         0.7 ms |                 5.4 ms |                 4.8 ms |                            48 / 24 |

The stopping position converged to the authoritative position in all six profiles. The pursuit check found zero unsupported visual contacts across 457 host-matched samples. The measured 351 ms RTT on the 20 ms profile is the observed application ping during the loss test. The shaping setting describes only the configured link delay.

## Room load

The standard seeded public-arena workload ran each cohort for eight seconds on Windows build 26200 with Node 20.18.0, an Intel Core i7-13700 and 31.7 GiB of RAM. The server and real SDK clients shared a process over loopback. The columns compare the previous Stage 9.2 measurement and this Stage 9.3 run.

| Human clients | Tick Hz, previous → current | Tick p95 ms, previous → current | Complete snapshot batch p95 ms, previous → current | Delivered snapshots/client/s, previous → current |
| ------------: | --------------------------: | ------------------------------: | -------------------------------------------------: | -----------------------------------------------: |
|            10 |               29.99 → 29.96 |                     2.68 → 2.37 |                                        7.54 → 6.33 |                                    20.00 → 19.97 |
|            25 |               30.08 → 29.99 |                     2.51 → 2.44 |                                      13.12 → 14.83 |                                    19.97 → 19.99 |
|            50 |               29.78 → 29.99 |                     2.80 → 2.65 |                                      28.01 → 22.98 |                                    19.81 → 20.12 |

All three cohorts had zero connection failures and zero simulation overruns. At 50 clients the combined local process consumed 0.54 CPU cores, ended at 233.33 MiB RSS and recorded 36.73 ms p95 event-loop delay. These short local runs measure ordinary arena throughput. The separate ranked workload verified four simultaneous matches. Production VPS capacity, physical mobile hardware and cross-region service remain unmeasured.

Workspace formatting, ESLint, TypeScript, the production build and local Compose configuration validation passed. The checked-out base revision was `8aaee28` with the Stage 9.1 and 9.2 working tree in place. Stage 9.3 was exercised locally.

## Reproducing the checks

Start the local database with `pnpm db:up`. The ranked PostgreSQL, WebSocket and Playwright fixtures each create an isolated schema. The network profile uses the existing local NetEm proxy image.

```sh
pnpm test
pnpm test:e2e
pnpm exec tsx tests/performance/ranked-queue.ts
pnpm profile:latency --netem 20 50 100 200 350 500
pnpm load:arena --seconds=8
```
