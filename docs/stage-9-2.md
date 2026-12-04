# Stage 9.2 · Ranked Duel

The match and simulation rules below describe the Stage 9.2 implementation and measurements. Current ranked admission, seasonal rating and public lobby entry are documented in [Stage 9.3](stage-9-3.md).

## Playing a duel

Set the server-only `RANKED_DUEL_ENABLED=true` to enable both duel modes. The default is off. The existing local `COMPETITIVE_PREVIEW_MODES=ranked-duel` also enables both. **Public rooms** offers **Ranked Duel** for two human seats and **Practice Duel (AI)** for one human and one named server-controlled opponent. Practice can also be enabled independently with `practice-duel`. The separate Stage 9.1 preview allowlist remains development-only for unfinished modes.

Both competitors see the opponent's name and earned duel rank before confirming. The HUD shows round number, time remaining and each player's wins. Round and final screens report absorption, timeout, draw, abandonment or host interruption. **Play Again** joins fresh matchmaking and **Return to lobby** leaves it. The victory and defeat animations respect reduced-motion preferences.

## Series rules and limits

| Rule              | Default                                                                                                                                                                                                                                                   |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Regulation        | Up to three rounds of 180 seconds. Two round wins clinch the series.                                                                                                                                                                                      |
| Win by absorption | The host resolves the entire simulation tick. The surviving player wins when the opponent loses their last cell. Losing individual split cells keeps the round active.                                                                                    |
| Timeout           | Compare summed living cell mass on the host, at six decimal places. The last legal tick's absorption takes precedence.                                                                                                                                    |
| Tie               | Equal mass, or simultaneous elimination, draws the round. A draw consumes one round and gives neither player a win. After three rounds the higher win count wins. Equal win counts draw the match.                                                        |
| Breaks            | A three-second countdown precedes each round. The five-second interval between rounds does not use regulation time.                                                                                                                                       |
| Maximum time      | From the first countdown through round three, regulation and breaks total 559 seconds (9:19). The initial assembly has a separate 120-second limit.                                                                                                       |
| Interrupted host  | The host also checks monotonic deadlines. After a prolonged host stall it voids an unfinished duel on its first callback past the series deadline, with a two-second scheduling allowance. Results reach cleanup after the existing presentation windows. |

Server-only `DUEL_ROUND_SECONDS` accepts 1–180 and `DUEL_RECONNECT_SECONDS` accepts 1–60. The defaults are 180 and 15. Competitive geometry, shield duration, pickup populations, maximum rounds and rating settings live in the mode configuration. The two-second spawn shield follows the same rules for both players.

## Fair starts and prediction

Each round uses the existing 2,400-unit square arena. Both players start at 64 mass, 24% of the field width from opposite edges, facing inward. Sides alternate each round. The seeded starting field contains 242 ordinary nutrients, four hazards, four ability pickups and four counter pickups in rotationally symmetric pairs. Each pair of pickups has the same type and value. Ordinary food and pickups replenish in matched pairs as deficits permit. The host gives both seats the same protection, skill inventory and cooldowns. Ordinary movement, manual splitting, merging, hazards, evolution, mass ejection, counter-tools and enemy absorption use shared simulation rules.

The reset retains owner identity, cosmetic appearance, match score and monotonic ticks and entity IDs. It drains the former field, clears cooldowns, purchased per-life stocks, velocities, pending server inputs, combat and rewind history, then publishes a new authoritative baseline. Inputs use the ordinary immediate prediction and compact control batch with a duel round number on the same WebSocket send. Commands from another round and unscoped commands cannot affect a duel. The host alone decides scores and wins. The practice bot uses the ordinary room decision engine and input path, with the same vision, arena bounds and action costs.

Durable cosmetics affect presentation. A gameplay ability bought with earned **round mass** costs the same for both players and expires with that round. Account inventory, purchased currency, profile level and entitlements provide no competitive attributes.

## Reconnection, abandonment and rating

Before first activation, a player may withdraw readiness. A disconnected member has to reconnect and confirm again. Once a series starts, **Leave arena** or **Return to lobby** forfeits the entire series, including during a break. A transport interruption keeps the same seat and stops its inputs. Its cells remain vulnerable. The round and series clocks continue. All interruptions after the start share one cumulative reconnect budget per player. Returning restores the same owner, round and score with the remaining budget. Expiry forfeits the series if it is still undecided. A previously decided result is immutable.

A controlled server shutdown voids an undecided match as a host failure. A process crash before a result exists leaves the client with an unconfirmed result and produces no rating receipt. A guest duel or AI practice match is unrated. Ranked eligibility requires two distinct verified accounts with valid bindings. An unplaced player is displayed as **Unranked**. Eligible results use Elo with a 1,000 starting rating and K of 32. Silver begins at 1,000, Gold at 1,200 and Platinum at 1,400. Previously rated players below 1,000 are Bronze.

A rated match enqueues one server-only receipt keyed by its match UUID. The existing durable progression outbox retries outside the simulation. Schema version 8 holds the two resulting ratings and enforces a unique match ID. A single PostgreSQL transaction locks both profiles in a consistent order, inserts the result and updates both ratings. Rating never changes coins, XP or inventory. The introduction and original results screen display each competitor's entry rank. The next admission reads the committed rating.

## Local verification

The deterministic and real-socket suites exercise mirrored resources, mass accounting, last-cell elimination, timeouts, draws, reset isolation, stale controls, reconnects, cumulative expiry, rating recovery and practice AI. Browser tests use two independent contexts, the normal lobby, the full room protocol and ordinary controls. In the three-round fixture both players receive matching nutrient lanes. The first player steers, gains mass by eating and absorbs the stationary opponent. The second player wins a timed round on mass. The third round ties, both clients receive the same drawn series, and **Play Again** admits them to a fresh match. The normal regression uses 15-second rounds. A separate packet-loss run uses the full 180-second limit. Both runs use the same room and timeout rules.

### Full regulation over TCP packet loss

On December 3, 2026, two independent desktop Chromium contexts played all three rounds through Linux `netem` at 200 ms nominal RTT, up to 16 ms of one-way jitter and 3.3% random packet loss. The two F3 overlays reported 316 and 245 ms WebSocket RTT at the start of round three. The kernel counted 911 dropped packets and 627 TCP retransmissions through the final result. One client reconnected between rounds. Both clients displayed the same 1–1 draw, entered a fresh room with **Play Again** and returned to the lobby. The full-length run used guest seats.

| Round | Result                           | Active ticks | First to last host tick | Final mass, Aster / Lumen |
| ----- | -------------------------------- | -----------: | ----------------------: | ------------------------: |
| 1     | Aster absorbed Lumen's last cell |          209 |                 6.915 s |            182.180897 / 0 |
| 2     | Lumen won on time                |        5,400 |               179.962 s |     44.635192 / 64.202222 |
| 3     | Equal mass on time               |        5,337 |               180.027 s |     44.904078 / 44.904078 |

The third round reached the wall-clock deadline after 5,337 simulation steps during overlapping workstation load. Equal authoritative mass at that deadline produced the draw. The verification fixture placed paired nutrient lanes for the encounter. Movement, mass growth and absorption went through ordinary gameplay controls and collision processing.

A separate loss test used two email-verified accounts, the same 200 ms profile and 15-second regulation. The browsers measured 323 and 455 ms RTT. The kernel recorded 132 packet drops and 88 retransmissions. The elimination, timeout and draw took 7.124, 14.962 and 14.979 seconds. PostgreSQL recorded one rated draw at 1,000 / 1,000, and both browsers displayed both players as Silver on rematch. A real-socket forfeit test recorded 1,016 / 984 after the cumulative reconnect budget expired. Its currency ledger remained empty. The lossy rematch fixture also exposed a fresh-room join taking over five seconds while the client displayed its connection status. The lobby assertion allows 20 seconds for session renewal, ticket issuance and room admission. Active-round and input-response assertions retain their original bounds.

Both desktop and touch-emulated browser pairs then completed a rated 2–0 rematch. The winner earned the absorption ratio through food and attacked from opposite sides in successive rounds. Both clients remained connected through the last-cell elimination and displayed the matching Victory and Defeat panels, two round results and lobby controls. Each decisive match produced one 1,016 / 984 rating pair in PostgreSQL. The desktop pair completed its winning rounds in 228 and 237 active ticks. The touch pair took 223 and 218 ticks.

### Interaction feedback

The desktop profile used a 1,440 × 900 viewport and a mouse. The touch profile used 390 × 844 at DPR 2. On Windows 11, both ran Chromium 159.0.8154.6 with ANGLE Vulkan SwiftShader. On the 200 ms ordered link, one measured split appeared on the first render in 5.6 ms on desktop and 5.8 ms on touch. The first render showing two authoritative cells arrived at 283.0 and 288.7 ms respectively. The full regression repeated the measurement at 4.1 / 345.3 ms on desktop and 12.3 / 275.6 ms on touch, again on the first render. Each pair measures local feedback and authoritative confirmation for one action. The earlier Stage 9.1 run also showed both splits on the first render. [Stage 9.1 comparison](stage-9-1.md)

During the final result-screen captures, the software renderer's instantaneous HUD read 13 FPS on desktop and 38 and 46 FPS on the two touch clients. These are screenshot-time readings. Sustained hardware-accelerated frame rates were outside this test.

### Six-profile prediction regression

The existing two-browser pursuit and input harness ran separately in Endless Arena over Linux TCP loss. Each row reports an observed action. The stopping position converged exactly on all six profiles. Neither client displayed an unsupported contact across 387 host-matched pursuit samples. During a 275 ms render pause, split, eject, ability and counter commands each reached the host on one simulation tick.

| Nominal RTT | Measured WebSocket RTT | Local movement | Local split | Interpolation underruns |
| ----------: | ---------------------: | -------------: | ----------: | ----------------------: |
|       20 ms |                  53 ms |         4.3 ms |      2.3 ms |                       0 |
|       50 ms |                 103 ms |         3.9 ms |      8.4 ms |                       1 |
|      100 ms |                 132 ms |         3.0 ms |      9.2 ms |                       1 |
|      200 ms |                 378 ms |         6.3 ms |      3.8 ms |                       0 |
|      350 ms |                 429 ms |         1.4 ms |      4.1 ms |                       2 |
|      500 ms |                 573 ms |         2.0 ms |      5.4 ms |                       1 |

### Capacity and regression results

The existing Endless Arena load harness used seed 1701, real loopback SDK clients, the normal room AI and eight measured seconds per cohort. Both the server and clients ran in one Node 20.18.0 process on an Intel Core i7-13700. Capacity figures below apply to this workload. The comparable Stage 9.1 results are recorded in the [framework report](stage-9-1.md).

| Human clients | Tick Hz, 9.1 → 9.2 | Tick p95 ms, 9.1 → 9.2 | Snapshot batch p95 ms, 9.1 → 9.2 | Delivered snapshots/client/s, 9.1 → 9.2 |
| ------------: | -----------------: | ---------------------: | -------------------------------: | --------------------------------------: |
|            10 |      30.00 → 29.99 |            4.46 → 2.68 |                     14.79 → 7.54 |                           19.88 → 20.00 |
|            25 |      29.95 → 30.08 |            3.61 → 2.51 |                    21.41 → 13.12 |                           19.71 → 19.97 |
|            50 |      29.99 → 29.78 |            3.18 → 2.80 |                    31.42 → 28.01 |                           19.50 → 19.81 |

All three cohorts reported zero connection failures and zero simulation overruns. The 50-client process used 0.61 CPU cores and ended at 236.48 MiB RSS. Its event-loop delay p95 was 38.86 ms and outgoing traffic averaged 3,075.59 KiB/s. These short runs vary with world activity and host scheduling. The seeded 40-bot simulation completed 9,000 ticks with zero mass-balance error and a 2.046 ms p95 tick. All 120 world-event cycles drained their drops, moving entities and participants.

All 490 Vitest cases across 45 files passed in 54.36 seconds. The match tests include a final-tick elimination, simultaneous elimination and a three-round series decided 1–0 after two tied rounds. During a parallel regression run independent test schemas contended for the same migration lock, triggering PostgreSQL and test timeouts. Schema-specific locking removed that contention while retaining the established lock for the public schema. The full rerun passed with the original timeouts. The desktop and mobile-emulation browser regression passed 83 cases in 22.4 minutes. Its desktop mouse-focus case is intentionally skipped for the touch project. Browser timings and capacity measurements were local to the Windows workstation. Workspace formatting, lint, TypeScript checks, the production build and local Compose configuration validation passed. The production VPS and physical handhelds require separate measurements.

### Reproducing the match

Run the workspace checks against the local PostgreSQL fixture started by `pnpm db:up`. The following commands use the committed Playwright projects. The last invocation requires the local Linux traffic-shaping image from the [network fixture Dockerfile](../tests/performance/Dockerfile.netem).

```sh
pnpm test
pnpm test:e2e tests/browser/competitive.spec.ts
DUEL_QA_NETEM=true DUEL_QA_FULL_LENGTH=true pnpm exec playwright test tests/browser/competitive.spec.ts --project=desktop --grep "two human clients" --trace=off
```

The browser fixture verifies email challenges using a local mailbox and isolated PostgreSQL schemas. It never contacts an email provider. Both signed-in players enter through the ordinary lobby and present their own single-use arena credentials.
