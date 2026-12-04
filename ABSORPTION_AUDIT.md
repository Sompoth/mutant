# Enemy absorption and collision synchronization

## December 4 update: attacker-view compensation

Covering an AI cell on screen still did not absorb it on the reporting network. From that workstation, ICMP to playmutant.io averaged 328 ms (325–336 ms over 10 samples) and HTTPS connection setup took about 290 ms. Earlier live checks on the same network recorded 354–389 ms WebSocket round trips. The screen shows the owner's predicted cell and rivals 55–240 ms behind on the interpolation clock, and inputs wait up to 67 ms for their batch. The resulting disagreement of about 450–550 ms was more than twice the experimental 250 ms window, and production ran with rewind disabled.

Three changes address it:

- **The host judges what the attacker saw.** A historical claim compares the attacker's **current** cell with the rival's authoritative pose at the reported view tick. This is the pair on the attacker's screen. The previous rule also required the attacker's old pose to cover the rival and refused separating rivals, so it rejected every chase the screen showed as covered. The rival must still physically touch the attacker now, its mass at the view and now must both satisfy the ratio, and shields, defensive forms and phase at the view or raised since still protect it. A view from an earlier life, a rival lineage broken by splitting, merging or removal, and a view outside the window are refused. The default window is 600 ms (18 ticks), configurable from 0 to 1000 ms. [History rules](packages/simulation/src/absorption-history.ts)
- **Bots see rivals as a connected player does.** They perceive rival cells 0.2 s late and report that tick as their view, so the same compensation applies to AI and human attackers. Before this, a bot read the present and reacted to a pursuer before the pursuer's own screen showed the chase. [Perception](apps/server/src/bots/perception.ts)
- **The client shows the absorption at once.** When the owner's predicted cell covers a rival's pose at the presented tick, still touches its extrapolated host pose and is inside the window, the replica hides the rival, plays `consume` feedback and adds provisional mass. The host's `consume` receipt confirms it without a second effect. Another owner's receipt, a missed deadline or the 3-second timeout restores the rival. Rivals are drawn on the interpolation clock: the earlier display adjustment that advanced co-moving rivals no longer matches the host reference and was removed. [Replica](apps/client/src/network/replica.ts)

`pnpm profile:absorption` replays the same 64 parallel pursuits (eight separations beyond reach, eight view ages). Every host absorption matched the hunter's screen. No kill occurred without on-screen cover, and every on-screen cover that still touched inside the window was absorbed.

| Maximum rewind | Ticks | Pursuit kills / 64 | Stationary, moving, split, contested | Escape, defense |
| -------------: | ----: | -----------------: | -----------------------------------: | --------------: |
|           0 ms |     0 |                  0 |                           24/24 each |       0/24 each |
|          50 ms |     1 |                  1 |                           24/24 each |       0/24 each |
|         100 ms |     3 |                  6 |                           24/24 each |       0/24 each |
|         150 ms |     4 |                 10 |                           24/24 each |       0/24 each |
|         250 ms |     7 |                 28 |                           24/24 each |       0/24 each |
|         600 ms |    18 |                 35 |                           24/24 each |       0/24 each |

The replica pursuit sends each command with its presented tick, delays inputs and snapshots independently and skips every third snapshot. At every link it showed the absorption before or on the host tick and was never refused.

| Round trip (ms) | Shown at tick | Host absorbed at tick | Confirmed | Refused |
| --------------: | ------------: | --------------------: | --------: | ------: |
|               0 |             3 |                     3 |         1 |       0 |
|             133 |             4 |                     6 |         1 |       0 |
|             333 |             4 |                     9 |         1 |       0 |
|             467 |             4 |                    11 |         1 |       0 |
|             867 |             4 |                    17 |         1 |       0 |

`pnpm profile:bots --seed=1701 --seconds=900` against the previous commit: bot consumptions rose from 264 to 395 and completed lives from 72 to 123. The median completed life fell from 210 s to 117 s. Mass balance error stayed 0. Tick p99 was 2.94 ms against 2.51 ms, with both runs sharing one Windows workstation. `pnpm load:arena` held 30 Hz with no overruns at 10, 25 and 50 guests (tick p99 2.74 ms at 50). In this worktree Endless rooms admit no AI, so that run exercised the history window only with human guests.

**Production.** Release `7b635af0c9ed424f7b7a9691d67ce360c87896b3` was activated on December 4, 2026 with zero connected players. It replaced `e4835974a049438755ede72756773e6b8583fbba`. The intervening commits changed only tests and records. There was no schema or protocol change. The pre-activation backup is `/opt/mutant-io/backups/20261204T215635Z-TF1nAu`. Both image labels matched, the server reported `LAG_COMPENSATION_MS=600`, `/`, `/health` and `/ready` returned 200, and ledger reconciliation reported 0 mismatches. The public capture gate (`tests/deployment/mouse-absorption.ts --require-capture --intercept --sparring`, 16 seats, 540 s) tracked 12 AI cells. At a measured 712 ms browser round trip, the host issued four consume receipts for tracked AI victims at ticks 3419–3424. Each victim was removed on a later frame. Rollback: run `activate.sh` of `e4835974a049438755ede72756773e6b8583fbba`. No database restore is needed.

**Remaining limits.** A rival that has broken contact on the host is not absorbed, even if the attacker's screen still shows it covered. It genuinely outran the attacker. A view older than the window is judged by the current pose. The victim is not compensated: a low-latency player can be absorbed up to the window after leaving reach, but only while still touching. The sections below describe the previous rule and its measurements.

## Findings

The reported visual cover has a reproducible timing cause. Two unprotected cells of mass 160 and 40 traveled in parallel at 173.23 world units/s. Their radii were 60.72 and 30.36. The host measured 62.09 units between centers every tick. The largest legal distance was 50.09. The rival was inside the endpoint spatial query. The repaired trace also finds it in the swept index. With the original client and a simulated 333 ms round trip, their rendered centers came within 0.08 units. All 30 measured frames appeared eligible. The owner had replayed its inputs while the rival was still drawn on the interpolation clock. Cosmetic membrane stretch can affect outlines. The measured disagreement persisted when comparing centers alone. [Reproduction](tests/performance/absorption.ts)

There was also a host collision defect. At ordinary movement speed, a large cell crossed just inside the absorption circle between two samples. The original server left the smaller cell alive with rewind disabled. Its prior closest-approach check applied only to launched split children still touching at the end. A separate crossing with disjoint end bounds also missed the endpoint hash query. A food pickup earlier in the collision pass could suppress a valid sweep by changing the attacker's radius. Regression cases now exercise all three conditions. [Continuous contact tests](packages/simulation/test/absorption.test.ts)

## Collision rules and order

| Check                | Host behavior                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mass and geometry    | Each attacking cell needs 1.25 times the individual target mass. Radius is 4.8 × √mass. The center-distance limit is attacker radius − 0.35 × target radius. A summed HUD mass or an animated outline cannot authorize a transfer.                                                                                                                                                  |
| Guards and evolution | Spawn protection applies to both owners until the expiry tick. Titan and Spiky block duels both ways. Titan's active defender multiplier gives a 1.50 ratio threshold behind that block. Phantom remains intangible during Reveal Dust. Ordinary dueling resumes on the first tick at or beyond expiry.                                                                             |
| Candidate detection  | The ordinary spatial hash supplies endpoint candidates. A second, single-tick index covers the bounds of both moving discs across their travel, including reflected legs. Targets are deduplicated and visited in ascending ID order.                                                                                                                                               |
| Continuous contact   | The host measures minimum separation at a common time on both paths. Wall reflections split the calculation into physical legs. Black Hole pull is a separate displacement. The host verifies mass and reach through the crossing, so later growth can neither create an earlier kill nor erase an already eligible one.                                                            |
| Order and ownership  | Both players move and activate abilities before counter-tools, physical projectiles, Spiky contact and ordinary absorption. Current and swept contacts share descending attacker-mass priority, with lower cell ID breaking ties. Experimental historical claims resolve after all current claims. Removal is immediate and each victim transfers mass and produces a receipt once. |
| Entity lifecycle     | Splitting or merging invalidates the surviving cell's old history. A dead or removed cell cannot be claimed again. A respawned owner gets a new cell ID. Historical samples contain only authoritative state.                                                                                                                                                                       |

The unified interaction predictor continues to own movement replay and prediction of pickups, ejection, fractures, abilities, tools and their feedback. Close rivals traveling in the same direction now share the part of the owner's rendered displacement supported by both snapshot velocities. The adjustment blends out with distance and direction, stays within the bounded replay horizon, and respects world walls. Stationary rivals retain their ordinary pose. The host supplies every enemy removal, mass transfer, statistic and reward. A sudden turn can still be unknown until the next snapshot arrives. A predicted attacker can reach a stationary target on screen before the host confirms the kill. [Replica](apps/client/src/network/replica.ts) · [Host paths](packages/simulation/src/rival-motion.ts)

## Rewind and competitive fairness

The previous implementation compared the attacker's **current** pose with a **past** defender, clamped stale input to the oldest allowed tick and could use a sample taken while the attacker was protected. Each row below replays the same 64 parallel pursuits. The grid covers eight true separations outside reach and eight view ages. A kill in this fixture is unsupported at every host tick.

| Maximum rewind | Whole ticks at 30 Hz | Old unsupported kills / 64 | Repaired unsupported kills / 64 |
| -------------: | -------------------: | -------------------------: | ------------------------------: |
|           0 ms |                    0 |                          0 |                               0 |
|          50 ms |                    1 |                          8 |                               0 |
|         100 ms |                    3 |                         21 |                               0 |
|         150 ms |                    4 |                         26 |                               0 |
|         250 ms |                    7 |                         35 |                               0 |

Each cap also ran 24 headings in each of six scenarios, alternating the seat with an older view in contested attacks. At **every cap**, the expected attacker won 24/24 stationary, moving, split and contested encounters. Escaping opponents suffered 0/24 kills, and opponents under spawn protection, Titan, Spiky or Phantom suffered 0/24. Across the five caps these are 720 encounters, in addition to the 320 parallel pursuits above.

A nonzero window can recover a genuine but unusual contact. Food acquired after a rival's position in the candidate order can make the cells overlap legally at the very end of the tick. All four positive caps recovered the one-tick witness after a subsequent ejection shrank the hunter. The same test gave a competing current contact first priority. The additional window showed no benefit in the six routine encounters. **The checked-in competitive default was 0 ms** (superseded by the December 4 update), which also gives identical treatment to players with a delayed hint and bots without one. The server-only `LAG_COMPENSATION_MS` accepts 0–250. The experimental ceiling corresponds to seven complete ticks, about 233 ms. Larger existing explicit settings require adjustment before a future deployment.

For an opt-in experiment, the server admits a fresh, nondecreasing view from the current seat and life no later than its most recently sent tick. It ignores obsolete or future views and never fabricates a new view during held steering. A control batch whose display clock stalled or jumped retains all commands and omits the optional hint. An accepted historical claim requires the same two cells, eligible at the same historical tick, sufficient individual mass, continuous protection and defense eligibility, continued physical contact, and no increasing center separation. All conditions are checked again before transfer. The wire accepts player intentions. Client-supplied victims, positions and successful-absorption claims have no authority. [History rules](packages/simulation/src/absorption-history.ts) · [Wire boundary](packages/shared/src/multiplayer.ts) · [Two-guest regressions](apps/server/test/lag-compensation.test.ts)

A three-client socket test also ran with the experimental 250 ms cap. One hunter used a 20 ms proxy and the other used a 500 ms proxy. The escaping defender survived both reported views. When both equal-mass hunters acquired a valid current contact, all three clients received one consumption event for the lower-ID hunter. Swapping the two links produced the same winner and the same escape outcome. [Asymmetric socket test](apps/server/test/lag-compensation.test.ts)

## Diagnosing a rejection

Enable **Collision diagnostics** in a development arena. **Next contact** cycles through the six nearest visible cell pairs. The field marks the selected pair with a yellow line. Its readout compares drawn center distance and reach with the latest received host snapshot. It also shows cell IDs, individual masses, both radii, required ratio, endpoint hash membership, owner and rival offsets, the owner clock and rival buffer clock, spawn shields, active forms and both directions of eligibility. Remote shield activity is public. The exact remote spawn expiry remains host-local.

Run `pnpm profile:absorption --trace` for the actual server decision. The optional host-local trace includes both cell poses and life identifiers, the tick, timers, endpoint and swept candidate flags, closest separation, historical geometry, and whether a current claim superseded the historical one. In the parallel chase at tick 8, the mixed-time distance was 21.67. Both same-tick distances and the swept minimum were 62.09. The host returned `historical-distance`. Trace data stays out of snapshots and public diagnostics. [Host decision](packages/simulation/src/arena.ts) · [Development overlay](apps/client/src/rendering/collision-overlay.ts)

## Verification

Tested locally on the interaction-prediction worktree based on `43290e6`.

Two independent Chromium guests drove a parallel chase through the normal socket input path. The server sampled both cells at each tick. Each browser sample below matches the tick of its last received snapshot. The ordered loopback proxy injected jitter and head-of-line recovery stalls. The in-page ping is a sample taken during the movement run and includes those stalls. The measurements were taken on one Windows workstation using software-rendered Chromium.

| Target RTT (ms) | Sampled ping (ms) | Hunter / defender frames | False covers | Max center-separation error (world units) |
| --------------: | ----------------: | -----------------------: | -----------: | ----------------------------------------: |
|              20 |               102 |                  25 / 27 |            0 |                                      0.02 |
|             100 |               531 |                  18 / 22 |            0 |                                      0.07 |
|             200 |               270 |                  26 / 37 |            0 |                                      0.03 |
|             350 |               694 |                  24 / 25 |            0 |                                      0.03 |
|             500 |               564 |                  23 / 13 |            0 |                                      0.10 |

The first implementation bounded shared travel by the sum of the collision radii. A 350 ms browser run exposed the flaw. The hunter had 27 pending inputs and a 153.08-unit drawing offset, while the rival could advance only 90.83 units. The screen showed a 0.30-unit separation at a host distance of 61.95. After bounding shared motion by the owner's replay window, all 240 matched browser frames in the table stayed outside reach. The movement harness also completed braking, split, merge, authoritative consumption and respawn at every RTT. Maximum measured braking backstep and p95 movement correction were both zero. [Two-browser fixture](tests/performance/browser-network.ts)

The deterministic render probe separately checked 30 frames per setting at simulated RTTs of 0, 133, 333, 467 and 867 ms. It found zero unsupported covers in all 150 frames, including the recovery-window regression. [Matched replica and host probe](tests/performance/absorption.ts)

The unified interaction regression passed at 20, 100, 200, 350 and 500 ms target RTT. Each run confirmed one split-child kill on both browsers, scheduled all eight isolated audio cues and showed every predicted feedback category within two rendered frames. All 38 held ejections matched host receipts. At 500 ms, ejection was visible after 3.7 ms and the host result arrived after 1,078.8 ms. The measured environment was headless Chromium 159.0.8154.6 with ANGLE Vulkan SwiftShader, Node 20.18.0 and Windows 11 on an i7-13700. [Interaction fixture](tests/performance/interaction-latency.ts)

The 40-bot, 900-second seed-1701 run completed 27,000 ticks, 241 cell absorptions and 81 deaths. It ended with zero protected deaths and zero mass-accounting error. [Seeded bot workload](tests/performance/bot-arena.ts)

In separate eight-second loopback room runs, 10, 25 and 50 human guests produced p95 simulation ticks of 1.29, 1.28 and 1.46 ms. Complete snapshot-batch p95s were 5.03, 9.89 and 16.60 ms. The 50-guest run sustained 30.02 Hz. All three runs had zero overruns and zero connection failures. The preceding interaction stage measured 1.08 ms for the 50-guest p95 tick and 16.94 ms for the snapshot batch. These short workloads vary with activity and population. [Real-socket load fixture](tests/performance/arena-load.ts)

Workspace formatting, lint, type checking and the production build passed. The full Vitest run passed all 349 tests in 29 files, including the independent-client socket cases. The isolated desktop and touch Playwright run passed 57 tests in 9.6 minutes. One desktop mouse-only scenario is intentionally skipped on the touch project. An earlier concurrent run had five browser failures while the development server was rebuilding and load tests were active. All five passed in the isolated run. The stage-gate captures include the menu, live arena and death screen. After moving the diagnostics to a selectable readout, the focused desktop and touch cases both passed in 25.1 seconds. Each verified the switch to a second contact. The captures show the drawn and host distances together at 1440 × 900 and 390 × 844 CSS pixels.

The world-event recovery workload completed 120 alternating event cycles with zero remaining event entities or participants and 97 entities in the arena. All work and measurements were local. No deployment was performed.
