# Stage 9.1 · Competitive game modes

The table below records the original framework presets. The current best-of-three Ranked Duel and its separate AI practice mode are documented in [Stage 9.2](stage-9-2.md).

## Mode registry

`packages/game-config/src/modes.ts` owns the seven immutable presets. Dimensions are square world units. Food density is ordinary nutrients per million square world units. The existing pickup and event populations have separate accounting. Capacity counts human seats, including reconnect reservations.

| Mode            | Players                     |   Side | Starting mass | Time       | Teams        | Evolution and abilities | Hazards | Food density |
| --------------- | --------------------------- | -----: | ------------: | ---------- | ------------ | ----------------------- | ------: | -----------: |
| Endless Arena   | 1–50 by default             | 12,000 |            40 | Continuous | Solo         | Enabled                 |      64 |       44.44… |
| Private Arena   | 1 to host-selected capacity | 12,000 |            40 | Continuous | Solo         | Enabled                 |      64 |       44.44… |
| Practice        | 1 plus local dummies        | 12,000 |            40 | Continuous | Solo         | Enabled                 |      64 |       44.44… |
| Ranked Duel     | 2                           |  2,400 |            64 | 2 min      | 1v1          | Disabled                |       4 |           42 |
| Duo Battle      | 4                           |  3,600 |            64 | 3 min      | 2v2          | Enabled                 |       8 |           42 |
| Ranked Survival | 4–12                        |  5,200 |            48 | 5 min      | Free-for-all | Enabled                 |      20 |           36 |
| Team Wars       | 6                           |  4,400 |            64 | 4 min      | 3v3          | Enabled                 |      12 |           42 |

Endless retains immediate entry, room AI, normal events, respawn and public-life progression. The host configures private capacity, AI, event frequency, protection and optional spectating through the existing admission flow. Private life history uses the existing private receipt policy. Practice remains local. The four finite presets run one regulation round with human seats, elimination, spectator access disabled, world events off and zero currency or XP rewards. Duel and Survival declare rating eligibility. Teams are assigned in admitted owner order, alternating sides so every team has the configured size. Teammates share protection from hostile absorption, spikes, disruption, knockback and reveal. The ordinary rival mass ratio, depth, swept-contact and historical eligibility rules still resolve opposing contacts.

## Admission and feature flags

Set the server-only `COMPETITIVE_PREVIEW_MODES` to a comma-separated list of finite IDs on a local development host. For example, `COMPETITIVE_PREVIEW_MODES=ranked-duel,duo-battle` enables two buttons in **Public rooms**. Restart the local server to apply the change. The empty default registers zero finite room types. Production disables these registrations even if the variable is supplied. A host whose configured room capacity is below a mode's quorum omits that mode.

All multiplayer modes use the same Colyseus room implementation and the same room budget. Quick Play continues to join the Endless type. Private admissions still require their one-use grants. Each enabled finite mode has a distinct matchmaking type. Admission checks the requested mode, match protocol and existing arena join contract. The server chooses the preset. The room rechecks admission after asynchronous credential lookup, rejects duplicate bound accounts and locks the roster at countdown. The lobby advertises enabled _modes_. Its ordinary public room list excludes competitive room IDs. Account presence retains the existing privacy filter. A private spectator grant requires an opted-in private room.

## Authoritative clock and result

| Phase          | Transition                                                                                                                                                                                                                             |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Waiting        | The room reserves seats. A quorum of connected, transport-ready players can confirm.                                                                                                                                                   |
| Ready          | Each seat explicitly confirms. A new member or interrupted connection invalidates an incomplete roster. The assembly window is 120 seconds from room creation.                                                                         |
| Countdown      | Unanimous readiness starts three seconds. Withdrawal returns to confirmation. A disconnected seat returns the roster to waiting.                                                                                                       |
| Active         | The room advances the ordinary fixed-step simulation. Inputs received before activation are discarded. An interrupted player retains their vulnerable cells for the existing reconnect window. Permanent departure forfeits that seat. |
| Round complete | The room freezes gameplay after a full tick. The last living side wins. At regulation expiry the greatest summed living side mass wins at the existing ranking precision. Equal leading scores draw.                                   |
| Match complete | After two seconds the server advances to match completion.                                                                                                                                                                             |
| Results        | One second later the results window opens for 12 seconds. The client can leave or continue reading its final scoreboard.                                                                                                               |
| Cleanup        | The room disconnects remaining seats and releases timers, subscriptions, entities, indices, history and its directory entry. Abandoned matchmaking also expires.                                                                       |

A UUID identifies the match independently of its transport room ID. The result contains the mode, result reason, winning side or draw, played ticks, eligibility and per-seat scores. It is built once from host state. The room's optional `onMatchResult` callback receives the same immutable result once, including on a host teardown with surviving participants. A future persistence consumer can enqueue an idempotent write keyed by match ID outside the simulation. This stage keeps results in room and client memory. Preview play never opens public-life receipts or writes ratings, coins or XP. Rating eligibility requires a configured ranked mode and distinct authenticated accounts across the roster. Revoked sessions and guest-only seats are ineligible.

## Transport, prediction and rendering

Finite rooms add a versioned `match-ready` command bound to the match ID and a revisioned `match-state` message. Transport readiness and player confirmation are separate. A reconnecting seat receives the current phase, remaining server ticks, roster and any result. Congested seats receive the latest revision when writable. The HUD derives the displayed countdown from that sample. Only the room starts or ends play.

Arena protocol v13 still carries the existing 20 Hz area-of-interest stream. Match messages add no readiness exchange to an active input. The 30 Hz simulation and the independent client prediction, rendering, input and interpolation loops retain their existing schedules. Both sides use the same arena bounds for steering targets, motion, splitting, pellet and hazard travel, wall bounces and cell-fit checks. The renderer takes its boundary and minimap scale from the active arena. A final authoritative baseline clears pending previews. Eliminated seats receive their own summary and the match outcome. Their gameplay interest area and live standings are closed.

## Extending the framework

For a finite variant that uses the existing victory rule, add its ID to `competitiveModeIds` and its preset to `gameModes`. The room registration, lobby entry, replica and lifecycle use that registry. A different victory rule belongs in the typed victory policy and its host-side evaluator. An incompatible control message or change to how a client interprets a competitive preset requires a match protocol version change. Removing a mode from the server allowlist and restarting the local host closes it to new matches.

## Verification

The server suite covers quorum, readiness withdrawal, roster locks, reconnection, exact timeout ticks, ties, team scoring, friendly contacts, elimination, forfeits, immutable results, unique IDs, economy isolation and cleanup. Socket tests use the ordinary client protocol on ephemeral listeners. Browser tests use independent contexts and the ordinary lobby, keyboard and pointer controls. The duel split probe timestamps pointer contact, the first render with two displayed cells and the first render with two authoritative cells. The impaired link preserves WebSocket ordering and models retransmission stalls.

The December 3 local run used the working tree based on `8aaee28`, Windows 11, Node 20.18.0 and an Intel Core i7-13700. All 484 Vitest cases across 45 files passed, including real PostgreSQL and WebSocket tests. Duel started with two clients, Duo with four, Team Wars with six and Survival with twelve. The simultaneous Endless room continued advancing through the duel's results and disposal. A new duel received a fresh match ID. Both original clients agreed on the prior outcome, and the account's coins, XP, inventory and life statistics matched their pre-match values.

The seeded 40-bot workload completed 9,000 ticks over five simulated minutes with zero reported mass-balance error and zero protected deaths. Across 120 world-event cycles, the final world had 97 ordinary entities, zero event drops, zero moving event objects and zero participants. The production build, strict TypeScript and lint checks passed locally.

### Ranked Duel input timing

Two independent Chromium 159.0.8154.6 contexts joined through the lobby and played over a 200 ms nominal RTT link with seeded jitter and ordered retransmission stalls. The active renderer reported ANGLE Vulkan SwiftShader. Each row is one observed split. Confirmation is the first client render containing two authoritative cells.

| Input and viewport      | Input to first predicted draw | Render frames | Input to confirmed draw | Modeled stream stalls during the measured session |
| ----------------------- | ----------------------------: | ------------: | ----------------------: | ------------------------------------------------: |
| Mouse, 1440 × 900       |                       33.3 ms |             1 |                530.0 ms |                                                 8 |
| Touch, 390 × 844, DPR 2 |                        5.1 ms |             1 |                256.3 ms |                                                 4 |

The probe checked the pointer type that Chromium reported for each contact. The touch profile used desktop device emulation. Earlier click-driven trials recorded 7.8 and 12.1 ms on desktop and 8.2 and 6.0 ms in the mobile-sized viewport. All four also appeared on the first draw. Frame duration and confirmation time varied with rendering and queueing. The spectator regression now compares the selected owner’s position and displayed viewport to the same server response, including when the initial free camera already sits on the player.

A preliminary run that overlapped shared-package rebuilds recorded five failures. Subsequent browser suites ran against stable application sources. Full-suite browser traces captured passing final assertions in the mobile reconnect, social party and private spectator cases before browser shutdown exceeded their test deadlines. The reconnect trace contained 42.9 MiB of JPEG filmstrip frames in a 45 MiB archive. Repeating the entire suite with tracing disabled passed 81 cases in 15 minutes. The desktop mouse-leave and keyboard-release case is skipped on mobile. The mobile project now records DOM traces and individual failure screenshots without recording a continuous canvas filmstrip. With these final trace settings, the complete desktop and mobile suite passed all 81 applicable cases in 20.2 minutes, with the same one intentional skip. Both runs used the original gameplay assertions and time limits.

### Two-browser network regression

The existing Endless latency harness ran two independent Chromium clients through a disposable Linux TCP proxy with 3.3% random packet loss and up to 16 ms of configured one-way jitter. Each row is a separate local run. WebSocket RTT is the sampled application ping. The input probe timestamps movement and split rendering separately from network acknowledgement.

| Configured RTT ms | Measured WebSocket RTT ms | Movement draw ms | Split draw ms | Snapshot Hz | Buffer underruns during movement | Dropped packets | TCP retransmissions |
| ----------------: | ------------------------: | ---------------: | ------------: | ----------: | -------------------------------: | --------------: | ------------------: |
|                20 |                       195 |              1.2 |          10.6 |       19.66 |                                0 |              47 |                  24 |
|                50 |                        95 |              3.8 |           7.9 |       19.89 |                                0 |              30 |                  19 |
|               100 |                       220 |              0.7 |          11.1 |       20.52 |                                2 |              34 |                  26 |
|               200 |                       223 |              6.9 |          16.4 |       20.57 |                                2 |              41 |                  28 |
|               350 |                       392 |              1.4 |           3.6 |       20.03 |                                1 |              55 |                  36 |
|               500 |                       911 |              1.8 |           5.6 |       19.61 |                                4 |              69 |                  43 |

All six cases completed. Final stopping error was zero world units for every profile. Across 360 rendered pursuit samples matched to host ticks, neither browser displayed an unsupported contact. The maximum sampled socket queue during movement was 150 bytes on the client and zero bytes on the server. On the 500 ms profile, the observed ping reached 911 ms and four buffer underruns occurred during movement. In every profile the client sent split, eject, ability and counter commands during a 275 ms render pause. The server applied each command on one tick.

### Endless Arena load comparison

An isolated offline checkout of `8aaee28` and the Stage 9.1 working tree ran back-to-back on the same workstation. Each cohort used the existing seed 1701, real loopback WebSocket clients, ordinary bots and eight measured seconds after warmup. The server and SDK clients share a process in this harness.

| Human clients | Baseline tick Hz | Stage 9.1 tick Hz | Tick p95 ms before → after | Snapshot batch p95 ms before → after | Delivered snapshots/client/s before → after |
| ------------: | ---------------: | ----------------: | -------------------------: | -----------------------------------: | ------------------------------------------: |
|            10 |            30.00 |             30.00 |                2.91 → 4.46 |                         7.72 → 14.79 |                               20.00 → 19.88 |
|            25 |            29.82 |             29.95 |                3.79 → 3.61 |                        29.24 → 21.41 |                               19.72 → 19.71 |
|            50 |            29.75 |             29.99 |                7.13 → 3.18 |                        89.66 → 31.42 |                               12.20 → 19.50 |

Every cohort completed with zero connection failures and zero simulation overruns. A separate Stage 9.1 run at 50 seats recorded 30.10 ticks/s, 19.78 snapshots/client/s, a 3.02 ms tick p95 and a 32.93 ms snapshot-batch p95. The earlier 10-seat sample recorded an 8.51 ms snapshot-batch p95. At 50 seats the Stage 9.1 process used 0.72 CPU cores and 230.51 MiB RSS in the paired run. Event-loop delay p95 was 43.88 ms. World activity, visible entities and host scheduling varied across these short samples, so they establish local capacity and timing ranges. Physical mobile devices and the production VPS were outside this verification.

### Reproducing the local checks

Start the existing local PostgreSQL fixture and run these commands from the workspace root. The last command uses the local `mutant-local-netem` test image built from [the network fixture Dockerfile](../tests/performance/Dockerfile.netem).

```sh
pnpm db:up
pnpm test apps/server/test/match-lifecycle.test.ts apps/server/test/competitive-room.test.ts
pnpm test:e2e tests/browser/competitive.spec.ts
pnpm load:arena --seconds=8
pnpm profile:latency --netem 20 50 100 200 350 500
```
