# Stage 9.5 · Ranked Survival

Ranked Survival is a solo, one-life match for a configured field of 8–16 verified players. The default is eight. The public queue is disabled. The local development preview uses the same arena and produces unrated results.

## Admission and match clock

The server advertises the queue only when PostgreSQL ranked matchmaking is available, the flag is enabled and room capacity can hold the whole field. All seats must pass the existing account, session, latency, rating, region, social and queue eligibility checks, confirm the same ready check and present their own room grants. Parties, accepted friends and blocked pairs cannot enter the same ranked field. The default repeat window is 30 minutes and the field may contain a given pair at most twice per 24 hours. There is no AI backfill. A practice bot anywhere on the roster makes the entire match ineligible for rating.

| Server setting            | Default             | Purpose                                                           |
| ------------------------- | ------------------- | ----------------------------------------------------------------- |
| `RANKED_SURVIVAL_ENABLED` | `false`             | Enable verified public matchmaking                                |
| `SURVIVAL_PLAYERS`        | `8`                 | Required field size, an integer from 8 through 16                 |
| `SURVIVAL_PHASE_SECONDS`  | `45,45,45,55,50,60` | Six positive whole phase lengths, in order                        |
| `RECONNECT_SECONDS`       | `12`                | Total disconnected time available to each player during the match |

Each player begins with 48 mass on the same starting ring in a 5,200-unit square. The seeded host draws free sectors without replacement so queue or connection order cannot select the starting point closest to the final circle. Each sector has the same inward food trail, distances to resources, two strategically placed hazards and the same ability and counter pickups. Replacement food spawns in complete rings. The two supply events open on every approach simultaneously for 14 seconds. Ordinary evolution, ability costs, counter tools, ejection, splitting and absorption continue to use the shared simulation.

| Default match time                             | Phase                   | What changes                                                                         |
| ---------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------ |
| 0–45 s                                         | Early growth            | Safe radius is 2,496 units. Players can take the nearby food trail.                  |
| 45–90 s                                        | Exploration             | A supply bloom opens on each approach. The HUD warns 15 seconds before contraction.  |
| 90–135 s                                       | First arena contraction | Safe radius falls continuously to 1,560 units.                                       |
| 135–190 s                                      | Midgame competition     | A second bloom opens closer to the center. The next target circle is visible.        |
| 190–240 s                                      | Final arena contraction | Radius falls to 390 units while the center shifts 166.4 units.                       |
| 240–300 s                                      | Final confrontation     | The last circle closes over 40 seconds. The final 20 seconds drain the entire field. |
| On a sole survivor or a final tied elimination | Match completion        | Publish standings, show results and release the room and its entities.               |

Every active client derives the same ring and its destination from the confirmed tick and schedule. The minimap, arena boundary and HUD show the current phase, timer, remaining field and next change. Outside the circle the host charges each exposed cell 5.5% of its mass per second, or 14% in the final phase, with a floor of 1.4 mass per second. Final storm pressure also accounts for the remaining ticks. Exhausted mass is recorded in the decay ledger, and a player is eliminated only when the last cell disappears. The host resolves ordinary collisions first, then charges the storm and ranks the entire tick together. The prediction client previews cell shrinkage and reconciles it to snapshots. It cannot eliminate a player, assign a place or grant XP.

## Placement, failure and spectating

Players eliminated on the same host tick share the place immediately after everyone who survived it. If two of eight are eliminated together while six remain, both finish seventh. If all remaining players fall together, they share first. No mass tiebreak or client clock breaks a tie. An intentional departure eliminates a living player. A temporary disconnect leaves their body vulnerable and reserves the same seat for the remaining grace budget. Grace expiry counts as a departure. A last opponent leaving decides the winner by forfeit. A host interruption, failed start or unresolved host overrun voids the match. The 10-second wall-clock overrun allowance is separate from the deterministic match deadline.

Living players receive ordinary visibility-filtered snapshots and their own standings row. Eliminated players can follow the public circle, remaining count and a 15-second delayed feed of completed eliminations. Their gameplay stream clears visible entities and foreign effects. The feed contains names, places and elimination ticks. Exact positions, killer identity, live rival mass, forms and free cameras are unavailable to spectators. Results disclose the complete placements, eliminations caused, exit reasons and winner after play ends.

## Rating and rewards

Survival owns a separate seasonal rating. For each opponent, finishing ahead earns 1, tying earns ½ and finishing behind earns 0. The host averages those scores, subtracts the mean expected score against the opponents' pre-match ratings, then applies one configured placement, standard or established K-factor for the whole field. A sole first counts as a win, shared first as a draw and other finishes as losses. A strong second-place finish can still gain rating.

A top-quarter finish by midpoint of tied places earns 25 account XP once per UTC day in an elimination match with at least 60 seconds of both simulated and elapsed play. Forfeiting players are ineligible for XP. This mode uses placement receipts rather than public-life grants. The server records the signed roster and checks the exact set of accounts and consistency of places before settlement. Ratings, standings, XP and history commit together. Redelivery is idempotent. Invalidation reverses the exact rating changes and XP. Schema version 11 adds the Survival roster and grant records.

## Ownership and verification

The schedule and rating formula live in `packages/game-config`. Zone geometry, drain and symmetric supplies live in `packages/simulation`. The existing room and match lifecycle own seats, authoritative ticks, placements, recap filtering and cleanup. The existing ranked queue, receipt outbox and PostgreSQL adapter own matchmaking and settlement outside the simulation loop. Finite match control uses protocol version 3. The coordinate stream still uses area-of-interest deltas at the configured 20 Hz and the host still simulates at 30 Hz.

### Seeded room load

The 8-second cohorts used independent Colyseus WebSocket clients moving, splitting and ejecting on loopback. The host and SDK clients shared a Windows process on an Intel Core i7-13700 workstation with 31.7 GiB RAM and Node 20.18.0. CPU and memory include the clients. Snapshot batch time covers all clients in the room. Bandwidth was measured from bytes actually written to the host sockets.

| Seats | Tick Hz | Tick p95 ms | Snapshot batch p95 ms | Snapshots/client/s | Outbound KiB/client/s | Event-loop p95 ms | CPU cores | RSS MiB |
| ----: | ------: | ----------: | --------------------: | -----------------: | --------------------: | ----------------: | --------: | ------: |
|     8 |   29.95 |        0.81 |                  3.72 |              19.96 |                 19.01 |             18.79 |      0.19 |  113.13 |
|    12 |   29.98 |        0.79 |                  4.19 |              19.86 |                 21.91 |             19.23 |      0.10 |  125.13 |
|    16 |   30.11 |        0.97 |                  4.83 |              20.12 |                 29.40 |             20.22 |      0.14 |  133.92 |

The table uses the final seeded sector draw. In an earlier 16-seat sample using the fixed connection-order sector assignment, tick p95 was 0.82 ms and snapshot batch p95 was 3.64 ms. The cohorts use different movement paths relative to nearby entities.

A separate uninterrupted 16-client match used the default five-minute schedule and the seeded sector draw. The workload steered every client along its own approach as the circle moved. A sole player survived at tick 8,644 (288.1 seconds), during the final global storm. The host ran at 30.00 Hz with a 0.51 ms p95 tick and a 6.22 ms p95 snapshot batch. Clients averaged 20.00 snapshots and 17.01 KiB outbound per second. The process used 0.14 CPU cores and 152.77 MiB RSS. Event-loop p95 was 21.74 ms. All 16 connections closed after results and the disposed arena contained zero players and zero entities. This full-duration workload used the unrated preview. The ranked browser and database tests verify settlement separately.

The existing Endless Arena workload provided a before-and-after regression comparison with Stage 9.4. All three current cohorts ran at 29.99 Hz with zero tick overruns and zero connection failures. The 10-client batch was slower than the previous short sample, while the 25-client batch was faster.

| Public clients | Tick p95 ms, 9.4 → 9.5 | Full snapshot batch p95 ms, 9.4 → 9.5 |
| -------------: | ---------------------: | ------------------------------------: |
|             10 |            1.65 → 2.17 |                           4.38 → 5.88 |
|             25 |            1.85 → 1.45 |                           9.39 → 8.35 |
|             50 |            1.91 → 1.93 |                         16.66 → 16.86 |

### Network regression

Two independent browsers ran the existing movement, stop, split, pursuit and render-pause workload through the Linux NetEm proxy with jitter and 3.3% random packet loss. The local movement and split columns are single observed feedback latencies. Each profile finished at the host's stopping position. There were zero unsupported apparent contacts across 489 host-matched pursuit samples. The 200 ms profile recorded an 11.44-unit p95 reconciliation correction.

| Target RTT ms | Measured WebSocket RTT ms | Local movement ms | Local split ms | Packet drops | TCP retransmissions |
| ------------: | ------------------------: | ----------------: | -------------: | -----------: | ------------------: |
|            20 |                        31 |               5.0 |            3.1 |           29 |                  17 |
|            50 |                       103 |               2.5 |            1.3 |           35 |                  17 |
|           100 |                       126 |               3.4 |            4.7 |           39 |                  20 |
|           200 |                       244 |               1.0 |            6.4 |           52 |                  23 |
|           350 |                       355 |               2.9 |            5.4 |           55 |                  34 |
|           500 |                       542 |               0.8 |            3.6 |           59 |                  32 |

The existing world-event workload completed 120 cycles. It ended with zero live event drops, moving entities or tracked participants, and a 6.36 MiB post-GC heap.

### Multiplayer coverage

The Survival browser scenario admits eight distinct verified accounts through the normal ranked queue and ready check. Two independent Chromium contexts render the game and six SDK clients occupy the other seats. The test shortens the phase schedule and places the encounters on the host to reproduce two absorptions and a storm death in one tick. It exercises split, Energy Shield, Reveal Dust, contraction warnings, the moving minimap boundary, local storm feedback, elimination, the delayed spectator feed and final settlement. The expected final ranking is 1, 2, 2, 2, 2, 6, 6, 6. PostgreSQL must contain exactly eight history entries.

The Survival browser link applied up to 16 ms directional jitter and an ordered delivery stall for every 32 segments. The full suite measured 536 ms WebSocket RTT at the 350 ms target on desktop and 628 ms at the 500 ms target on the touch profile. Each ran through 201 ordered stalls. The active HUD sampled 25 and 60 FPS respectively on ANGLE Vulkan SwiftShader. These are individual visual samples. Server tick p95 during those browser scenarios was 1.41 and 1.29 ms respectively.

A separate eight-socket ranked test interrupts a player, reconnects to the same cell, then exhausts the cumulative grace budget. It checks the eighth-place disconnect, shuts down the host with seven still alive and verifies a voided match with zero rating entries and zero XP awards. Deterministic cases also exercise equal final-tick deaths, storm loss over stale predictions, resource symmetry, ability pickup placement, duplicate receipts, invalid rosters and reversal of committed rewards.

All 513 Vitest cases passed across 49 files, including six Survival-specific deterministic, PostgreSQL and real-socket tests. Workspace formatting, ESLint, TypeScript and the production build passed. The development and production Compose templates validated locally with `docker compose config --quiet`.

The complete desktop and touch-emulated Chromium suite passed 91 cases in 26.5 minutes. Its one intentional skip is the desktop mouse case on touch. The standard visual gate captured menu, gameplay and death at 1,366 × 768, 1,920 × 1,080 and 390 × 844. Inspecting the 390-pixel Survival capture exposed the development collision toggle covering part of the countdown. The narrow-screen layout now wraps that toggle, with a browser assertion for the two panels' bounds. Both Survival browser cases passed again after the repair in 2.0 minutes. The rerun measured 580 ms RTT on desktop and 546 ms on the touch profile. The final touch capture shows the complete countdown alongside the control.

Local verification used automated competitors and Chromium's software renderer. Mobile coverage uses the 390 × 844 touch profile. Actual player population, physical mobile hardware and production VPS capacity have not been measured for Ranked Survival.

### Reproduce locally

```sh
pnpm db:up
pnpm test
pnpm test:e2e
pnpm exec tsx tests/performance/team-rooms.ts --survival
pnpm exec tsx tests/performance/team-rooms.ts --survival-final
pnpm profile:events
pnpm load:arena --seconds=8
pnpm profile:latency --netem 20 50 100 200 350 500
```
