# Stage 9.4 · Team competition

## Duo Battle

Four verified human accounts enter one 2v2 round. Both members of a two-player party queue and confirm independently. The matchmaker can assemble two parties, a party and two singles, or four singles. A queued party member waits for their partner. Declining a ready check cancels the declining party’s search. An incompatible queue, expired credential, restricted account, block between any two seats or friendship across opposing sides prevents admission. Solo ranked duels continue to exclude multiplayer parties. The social service also checks active competitive assignments when adding a member to a party.

Each side starts with two 64-mass cells, one per player, at mirrored positions with equal access to food, hazards, ability pickups and counter pickups. Cosmetics use the normal visibility stream. Inventory purchases have no effect on competitive attributes. The established movement, split, merge, ejection and counter prediction paths still run. Friendly cells and offensive counter-tools use the simulation’s existing team check. A teammate can collect the ordinary four-mass pellet from a successful ejection. Opponents can intercept the same pellet.

A team wins when its opponents have no living cells. Losing one player leaves their teammate in play. There are no active-round respawns. At the default 180-second limit, the server compares combined living mass to six decimal places. Equal mass draws. A dropped connection leaves a vulnerable body in play and reserves the same owner and side. Each player has one cumulative active-match reconnect budget from `RECONNECT_SECONDS`. An intentional leave or exhausted budget removes that owner. A team forfeits if its last living member departs. Abandoned assemblies and server failures award no rating.

## Team assignment and rating

The existing queue uses one account reservation across modes. Duo entries bind the account to its current party mate. A bounded search considers waiting time, average team skill, measured regional latency, friends, blocks and opposing-player history. In a busy queue, the candidate window rotates. Existing skill and latency tolerances expand with time. The host rechecks party composition, relationships and eligibility at ready confirmation and room entry. All four single-use signed reservations must be consumed before the assignment is marked playing. These database operations run outside simulation and snapshot callbacks.

Schema version 10 adds the partner binding to the queue and a durable four-seat team roster per Duo assignment. The private room loads sides from that roster. The server result outbox carries the assigned identities and sides. A single PostgreSQL transaction validates them, locks accounts in stable order, writes four seasonal records and marks the match completed. A retry cannot award rating twice. Invalidating a completed match compensates all four original changes exactly once. The independent 1v1 ladder and legacy receipts retain their existing format.

The expected score uses the difference between the arithmetic means of both teams’ pre-match Duo ratings and the season’s Elo scale. Each member receives their side’s win, draw or loss with their own placement, standard or established K-factor. Eliminated players and disconnected players share the final team outcome. Feeding a partner, scoring a kill, owning cosmetics and capturing resources award no individual rating bonus. The four adjustments can sum to a nonzero value when teammates have different K-factors. No currency or XP reward is issued by either mode in this stage.

## Team Wars playtest

The host runs a deterministic territory controller after authoritative movement and collision resolution. The field has a central resource zone and one outer zone per side. A connected, living, unprotected, tangible owner in a zone contributes once, regardless of split count. One attacker takes six seconds to capture. Two or more allies contribute 1.5 times the solo rate. An active Energy Shield with another teammate raises the rate to twice solo. A contested zone freezes capture and income. Vacated progress recedes. A controlled zone produces one team point every two seconds while uncontested and free of capture progress.

All zones settle before the host checks victory. The first side to reach the target wins. If several reach it on the same tick, the highest score wins and equal top scores draw. The 240-second time limit uses the same score tiebreak. A team can be completely eliminated and still reinforce. Connected players can return on eight-second waves after at least four seconds dead. Each attempt uses the regular mass source, fresh life state and spawn clearance near the team base. If the base has no safe space, the player waits for another wave. Each input batch carries the authoritative life start tick, so delayed controls from a previous life cannot spend a new life’s ability charges or remove its protection. Permanently departed seats cannot respawn. Their side’s zones neutralize when the whole roster has left. Only one remaining participating side wins by forfeit.

## Team visibility and communication

The room checks team state at four Hz and sends changes. Unchanged ally views produce no message. Territory rows travel again only when control, capture progress or scores change. It includes match identity, side, friendly positions, the recipient’s mute and respawn state, and public objective status. Enemy positions remain subject to the ordinary interest and hidden-form filters. A dead player receives no live enemy bodies or unrelated combat effects. Active team standings contain allies only. Final standings are public to the room after completion.

The server accepts six predefined calls from living players during active play. It derives the sender and recipients from the roster and accepts at most one call per sender every three seconds. A teammate can mute an individual or hide all calls locally. Individual mutes take effect immediately, filter delivery on the server and survive a reconnect. Team colors and an ally marker supplement the existing cosmetics. The minimap shows distant allies and territory status without expanding the combat interest radius.

## Server configuration

| Setting                     | Default | Effect                                                                                     |
| --------------------------- | ------- | ------------------------------------------------------------------------------------------ |
| `DUO_BATTLE_ENABLED`        | `false` | Enables the authenticated Duo queue if storage and at least four room seats are available. |
| `DUO_ROUND_SECONDS`         | 180     | Duo regulation time, from 1 through 180 seconds.                                           |
| `TEAM_WARS_TEAM_COUNT`      | 2       | Two through four teams in a development playtest.                                          |
| `TEAM_WARS_TEAM_SIZE`       | 3       | Two through four players per team. The room must fit the full roster.                      |
| `TEAM_WARS_SCORE_LIMIT`     | 60      | First-to score, from 1 through 1,000.                                                      |
| `COMPETITIVE_PREVIEW_MODES` | empty   | Explicit, unrated development rooms. Production ignores preview modes.                     |

Team Wars has no public matchmaking route. Public enablement needs separate population and capacity evidence. A rollback can disable the Duo queue, drain active rooms and restore the previous application artifact. Keep the additive migration and rating history in place.

## Local verification

The four-browser scenario creates one two-person party through the social service and queues it with two single players using four separately authenticated sessions. The private match checks equal starts, teammate map markers, channel isolation, a muted sender, a four-mass pellet transfer, overlapping allies, real enemy absorption, separate victory and defeat screens, and four committed Duo rating entries. The same browsers then contest a resource zone, witness elimination and reinforcement, capture with Energy Shield support and finish on the team score target. A second scenario uses four independent solo seats to verify reconnect, an equal-mass timeout, and the difference between one teammate leaving and the entire team forfeiting.

The browser fixtures place cells around objectives and opponents through the host and shorten the score target to three and the timeout case to 15 seconds. They exercise the ordinary collision, input, rating and results paths. Desktop uses a 1440 × 900 Chromium viewport. The touch project uses a 390 × 844 emulated mobile viewport. Both use the low graphics preset for four simultaneous local renderers. The team scenarios add ordered-link delay, jitter and simulated retransmission stalls. The separate network regression uses Linux kernel packet loss.

The PostgreSQL fixtures exercise solo, mixed and preformed parties, exclusion of ineligible relationships, four signed seats, timeout and cancellation, duplicate settlement and four-account reversal. Six independent socket clients in a three-team room verify the rate limit, sender mutes across reconnection, isolation from opponents and stale-life input rejection. The deterministic simulation checks capture, contest, controlled sharing, hostile ability targeting, score thresholds and reinforcement timing.

| Four-browser team scenario | Link target | Four regional probes  | In-game WebSocket RTT | F3 frame rate | Ordered stalls | Host tick p95 | Enemy call frames |
| -------------------------- | ----------: | --------------------- | --------------------: | ------------: | -------------: | ------------: | ----------------: |
| Desktop Chromium           |      100 ms | 109, 136, 138, 288 ms |                134 ms |        14 FPS |             72 |       0.85 ms |                 0 |
| Touch-emulated Chromium    |      200 ms | 235, 239, 242, 252 ms |                247 ms |        60 FPS |             72 |       0.72 ms |                 0 |

The table records the clean full-suite run. Both projects used PixiJS WebGL through ANGLE’s Vulkan SwiftShader software renderer. The F3 values are single in-game readings with four browsers sharing the workstation. Queue probes run during admission. The host measured 734 active simulation ticks on desktop and 738 in the touch project across the two scored matches. The two teammates received the same outcome in each case. Each rated match produced exactly four rating entries.

The 48 Vitest files passed all 507 cases. The PostgreSQL, real-socket and deterministic checks ran against the final implementation. Formatting, ESLint, TypeScript, the production build and local Compose configuration validation passed. The first full browser run passed 87 cases, failed two desktop sandbox steering cases and skipped the desktop mouse case on touch. Both steering cases passed in an isolated run with all four team scenarios. That run passed seven cases with the same intentional skip. The final clean Playwright run passed all 89 applicable cases in 22.1 minutes, with the same single skip and zero failures.

The first touch run exposed an RTT-sized delay before the mute checkbox reflected a click. The client now applies the local mute immediately, and the server enforces the recipient’s filter. The wave test also sends a previous life’s split after an authoritative respawn. The host ignores the old split, keeps the new life at one cell and acknowledges a split tagged for the new life.

### Seeded room load

Each team cohort used real WebSocket SDK connections. The clients moved continuously, split and ejected mass during eight seconds of active simulation. Each cohort ran on its own on Windows with Node 20.18.0, an Intel Core i7-13700 and 31.7 GiB RAM. CPU and RSS include both the local server and the SDK clients. Outbound bytes come from the host sockets and include gameplay and team messages.

| Mode              | Players | Tick Hz | Tick p95 ms | Snapshot batch p95 ms | Snapshots/client/s | Outbound KiB/client/s | Event-loop p95 ms | CPU cores | RSS MiB |
| ----------------- | ------: | ------: | ----------: | --------------------: | -----------------: | --------------------: | ----------------: | --------: | ------: |
| Duo Battle, 2 × 2 |       4 |   29.96 |        0.56 |                  2.22 |              19.98 |                 16.78 |             17.68 |      0.14 |   82.98 |
| Team Wars, 2 × 3  |       6 |   30.09 |        0.67 |                  2.25 |              19.98 |                 21.90 |             17.66 |      0.12 |   99.28 |
| Team Wars, 4 × 4  |      16 |   30.08 |        0.86 |                  4.00 |              19.97 |                 53.65 |             19.50 |      0.17 |  119.96 |

All 26 connections across the three cohorts stayed in active rooms through the sample. The maximum tested team room held 16 peers. Physical mobile devices, long team-match soaks, public player population and the production VPS are outside these local measurements.

The existing seeded public arena also ran eight seconds at each cohort. These columns compare the Stage 9.3 and Stage 9.4 runs on this workstation. All three Stage 9.4 cohorts recorded zero connection failures and zero tick overruns.

| Public humans | Tick Hz, 9.3 → 9.4 | Tick p95 ms, 9.3 → 9.4 | Batch p95 ms, 9.3 → 9.4 | Snapshots/client/s, 9.3 → 9.4 |
| ------------: | -----------------: | ---------------------: | ----------------------: | ----------------------------: |
|            10 |      29.96 → 29.97 |            2.37 → 1.65 |             6.33 → 4.38 |                 19.97 → 19.98 |
|            25 |      29.99 → 29.95 |            2.44 → 1.85 |            14.83 → 9.39 |                 19.99 → 20.09 |
|            50 |      29.99 → 30.08 |            2.65 → 1.91 |           22.98 → 16.66 |                 20.12 → 20.09 |

### Network and prediction regression

Two independent browser clients exercised ordinary Endless Arena movement, stopping, splitting, parallel pursuit and action delivery during a render pause. The Linux NetEm proxy applied 3.3% random packet loss and directional jitter of up to 16 ms. Each local feedback figure is one observed action. The measured WebSocket RTT includes the actual run’s retransmission and scheduling delays.

| Target RTT ms | Measured RTT ms | Local movement ms | Local split ms, 9.3 → 9.4 | Packet drops / TCP retransmissions | Host-matched pursuit samples |
| ------------: | --------------: | ----------------: | ------------------------: | ---------------------------------: | ---------------------------: |
|            20 |              31 |               3.2 |                 7.5 → 1.8 |                            39 / 24 |                           95 |
|            50 |              62 |               1.1 |                 3.2 → 3.5 |                            34 / 25 |                           97 |
|           100 |             120 |               0.9 |                   7 → 5.7 |                            43 / 28 |                           99 |
|           200 |             407 |               0.6 |                   6.7 → 3 |                            45 / 27 |                           96 |
|           350 |             593 |               4.4 |                 4.5 → 6.8 |                            54 / 25 |                           97 |
|           500 |             602 |               2.9 |                 4.8 → 2.1 |                            49 / 31 |                          117 |

All six profiles converged to the authoritative stopping position. The two browsers recorded zero unsupported apparent contacts across 601 host-matched samples. The 200 ms profile recorded a 5.72-unit p95 reconciliation correction, and the 500 ms profile recorded a 0.29-unit backward step during braking. The render-pause checks completed once per action on the host in every profile.

### Reproducing the checks

Start the local PostgreSQL service with `pnpm db:up`. The suites use isolated schemas, and the kernel network test uses the local NetEm proxy image.

```sh
pnpm test
pnpm test:e2e
pnpm exec tsx tests/performance/team-rooms.ts
pnpm load:arena --seconds=8
pnpm profile:latency --netem 20 50 100 200 350 500
```
