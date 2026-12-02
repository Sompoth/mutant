# Interaction prediction and enemy absorption

Online players saw their own movement and manual splits immediately but waited for the server for every other interaction. At the reported 354 ms RTT, food vanished after the cell had passed it, and hazard splits, ejections, abilities and counter-tools appeared late. A cell that visibly covered a smaller rival sometimes did not absorb it. This change predicts those interactions locally for presentation, keeps every outcome on the server, and adds bounded server-side lag compensation for rival absorption.

The local gameplay interaction stage and the subsequent absorption audit record the current worktree. The audit updates the earlier collision findings and rewind default. [Interaction stage](#local-gameplay-interaction-stage) · [Enemy absorption audit](ABSORPTION_AUDIT.md)

**Previous release:** deployed to https://playmutant.io on December 1, 2026 as revision `bc1bf6f70ed5b08fb40b80cd9c80d0da404d664f` (protocol 9) with owner approval, and verified with live guests. [Deployment](#deployment-and-rollback)

## Root causes

| Symptom                                      | Cause in the code                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Movement and manual split were responsive    | `ArenaReplica` replayed unacknowledged inputs through the shared movement rules. `SplitPreview` drew provisional split descendants. Nothing else was predicted.                                                                                                                                                                                            |
| Food disappeared late                        | Food was removed only when a snapshot listed it in `removed`. The predicted cell runs ahead of the host by about RTT/2 plus input queueing, so it crossed the food a full round trip before the removal arrived.                                                                                                                                           |
| Hazard split, ejection, abilities and tools  | Each became visible only through the host's event and snapshot. Local animation and sound were driven by `frame.events`, so feedback waited for the round trip.                                                                                                                                                                                            |
| Hazard split could not be predicted          | The host chose the fracture angle with `arena.random()`. A client cannot reproduce the arena's random stream.                                                                                                                                                                                                                                              |
| A visibly larger cell did not absorb a rival | The rule itself was correct. On screen, the owner's cell is predicted ahead of the host while rivals are interpolated 55–240 ms behind it. The host compares both at the same tick. At 354 ms RTT the drawn gap can exceed a small cell's radius. Organism stretch and event pulses can also draw a body up to about 5.5% wider than its collision radius. |
| Sandbox was unaffected                       | The local session is its own host, so every outcome is immediate.                                                                                                                                                                                                                                                                                          |

The baseline rule was re-verified with tests. An attacker cell needs at least 1.25 × the target cell's mass, using individual cell mass, and the target centre must be within `attacker radius − 0.35 × target radius`. Spawn protection, Titan's 1.2 defender ratio while shielded, and dueling blocks apply. Thresholds were not loosened. Spatial-hash queries, the mass-descending processing order and tunnelling showed no fault: per-tick travel is far below a cell radius.

## Changes

### Shared simulation

- [`absorption.ts`](packages/simulation/src/absorption.ts) holds the only absorption rule. `absorptionVerdict` returns the exact rejection reason, ratios, distance and reach. `Arena.interact`, client prediction and the diagnostics overlay all call it. `hazardPieces` is the shared hazard rule.
- Hazard pieces now launch along the cell's travel direction, or away from the hazard when the cell is at rest, instead of at a random angle. Piece count, equal masses, impulse and the 16-cell cap are unchanged. This is the one intentional gameplay change: it makes fractures predictable.
- `traceDisruptor` and `toolOrigin` are pure functions, so a client can draw the same banked Disruptor path. Only the host applies hits and defence cancellation.

### Server lag compensation for rival absorption

- Clients send `view`: the host tick of the remote poses on screen when each input was produced. Protocol **v9**: `view` is validated as a non-negative safe integer, carried once per control batch and advanced per step. v8 clients are refused.
- With `lagCompensationTicks > 0`, the arena records every cell's pose at the end of each tick for a bounded window. It records whether the owner was shielded, phased or dueling-blocked at that tick.
- Only when the current check fails on distance, the host evaluates the same rule against the rival's pose at the attacker's view tick. The view is clamped to the window and never later than the previous tick. It also uses the larger of the historical and current radius. All other current checks still apply first: mass ratio, both owners' protection, defensive abilities and phase. It is refused when:
  - the rival no longer touches the attacker (escaped),
  - the historical pose was taken while the rival was shielded or defending, or
  - the defence has been raised since.
- The removal is immediate and recorded once, so a rival cannot be consumed twice. `lagCompensatedAbsorptions` counts these cases.
- The window comes from `LAG_COMPENSATION_MS`: server-only, default 250, range 0–500, 0 disables. At 30 ticks/s, 250 ms floors to 7 ticks (233 ms). It is configurable for fairness tuning. Bots send no view and are never rewound for.

### Client interaction prediction

[`interactions.ts`](apps/client/src/network/interactions.ts) is a bounded registry: 64 entries, oldest evicted with rollback. Each entry has a monotonic action ID, its input sequence and predicted tick, a claim-once target, provisional visual mass, a confirmation deadline, and a 3-second wall-clock timeout. [`replica.ts`](apps/client/src/network/replica.ts) uses it during the same predicted step that moves the owner. All checks call the shared rules with host-confirmed mass; provisional growth never grants eligibility.

| Interaction      | Immediate local result                                                                                                                                                                                       | Confirmation                                                                                                                                           | Rejection                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Food and pellets | Removed from the drawn index; `feed` animation and sound; provisional radius growth. Stale frames cannot redraw a claimed body.                                                                              | Host `feed` receipt for that body. The receipt is not replayed; mass arrives in the same frame.                                                        | Another owner's receipt, or no receipt within 0.3 s of simulated steps: body redrawn, growth removed. |
| Hazard fracture  | Hazard hidden; `fracture` effect; draw-only pieces from the shared rule with deterministic IDs. Pieces replay with unacknowledged inputs and match host cells by birth position, so the camera stays steady. | Host `fracture` receipt.                                                                                                                               | Same grace deadline; hazard redrawn, pieces withdrawn.                                                |
| Ejection         | Projectile with the host's start pose, velocity, drag and walls; −4 provisional mass; `eject` effect; cooldown overlay for held ejection. Handles every eligible cell, including predicted pieces.           | Host `eject` receipt at the acknowledged sequence. The original v9 release blended into the host pellet over 300 ms. See the ejection follow-up below. | Acknowledged without a receipt: projectile and mass loss withdrawn.                                   |
| Abilities        | `ability-start` effect, active form, charge and cooldown overlay at the predicted host tick. Dash movement replays from that tick, so the intended 0.1 s windup is added only once.                          | Host `ability-start` receipt.                                                                                                                          | Acknowledged without a receipt; the host's failure notice is shown.                                   |
| Counter-tools    | Wave and Dust pulses and the Disruptor's banked path drawn at once; charge and cooldown overlay.                                                                                                             | Host `tool` receipt. Disruptions of a shield or carapace are announced only from the receipt.                                                          | Acknowledged without a receipt.                                                                       |

Predicted state lives only in the registry, the draw-only preview and the owner's own cooldown fields, which are reapplied over each authoritative owner state. A fresh baseline, reconnect or death clears it. The client never grants mass, rewards, kills, protection, immunity or effects on rivals. F3 now shows pending predictions, smoothed confirmation delay and confirmed/rejected counts.

### Collision diagnostics (development only)

**Collision diagnostics** in the arena sidebar exists only in development builds. It draws drawn and host poses for the owner's cells and the six nearest rivals, the absorption reach and the line between host centres. Labels show the mass ratio against the required ratio, both radii, centre distance against reach, the drawn-to-host gap, both spawn-shield timers, and the exact rejection reason in each direction.

## Measurements

[`pnpm profile:interactions`](tests/performance/interaction-latency.ts) drives two independent headless Chromium clients through the real Colyseus server and Vite client over the ordered TCP proxy, with seeded jitter of ±min(16 ms, 12% of RTT) and a head-of-line loss-recovery stall every 32 segments per direction. "Shown" is measured from the decisive moment to visible feedback; "host" is measured to the arrival of the authoritative result:

- **Food and hazard:** from the first rendered frame where the drawn cell covers the food or touches the hazard.
- **Eject and counter-tool:** from the key press.
- **Ability:** from the `Q` key press.

The same script ran against a worktree of the previously committed source (`1a5b8cf`, protocol 8, equivalent to the live `0598e00` client and server code for these paths). Single run per setting, Windows 11 workstation, loopback server.

**Time to visible feedback, before → after (ms):**

| RTT (ms) | Food         | Hazard split | Eject        | Ability      | Counter-tool |
| -------: | ------------ | ------------ | ------------ | ------------ | ------------ |
|       20 | 121.9 → 21.5 | 137.5 → 48.0 | 203.2 → 24.4 | 149.7 → 19.9 | 181.8 → 32.1 |
|       50 | 204.8 → 17.1 | 190.3 → 24.8 | 226.0 → 27.7 | 217.4 → 24.6 | 175.0 → 26.9 |
|      100 | 230.1 → 0.0  | 269.7 → 49.4 | 272.5 → 24.6 | 333.4 → 45.5 | 245.2 → 23.0 |
|      150 | 232.8 → 26.5 | 267.5 → 23.7 | 249.9 → 21.7 | 283.5 → 25.9 | 271.2 → 43.1 |
|      250 | 361.5 → 22.3 | 409.2 → 24.0 | 405.9 → 24.5 | 415.8 → 23.1 | 406.8 → 24.4 |
|      350 | 514.7 → 20.5 | 775.5 → 45.0 | 493.4 → 49.3 | 852.5 → 21.5 | 461.9 → 46.0 |
|      500 | 606.9 → 22.9 | 608.3 → 45.3 | 1094 → 24.1  | 616.1 → 22.7 | 872.9 → 45.6 |

Local feedback now takes one to two 33 ms simulation steps plus a render frame and does not grow with RTT. Before, feedback was the authoritative arrival.

**Authoritative confirmation after the change (ms), measured separately:**

| RTT (ms) |  Food | Hazard split | Eject | Ability | Counter-tool |
| -------: | ----: | -----------: | ----: | ------: | -----------: |
|       20 | 112.7 |        147.0 | 214.7 |   138.8 |        283.7 |
|       50 | 204.9 |        184.1 | 151.7 |   180.9 |        262.2 |
|      100 | 259.0 |        258.3 | 188.4 |   349.5 |        272.4 |
|      150 | 305.8 |        308.4 | 256.3 |   307.1 |        307.7 |
|      250 | 428.7 |        449.4 | 322.5 |   399.1 |        644.4 |
|      350 | 427.0 |        802.3 | 492.2 |   470.1 |        551.8 |
|      500 | 588.7 |        625.8 | 630.4 |   638.7 |        649.2 |

Confirmation still follows RTT plus input batching and loss stalls, as expected; the host is unchanged. Every run produced exactly one feedback event per interaction (`feed`, `fracture`, `eject`, `ability-start`, `tool`), with no duplicates from the later receipts and no page errors.

**Movement and manual split** (`pnpm profile:latency`, after the change):

| RTT (ms) | First motion (ms) | Split shown (ms) | Brake backstep | Correction p95 |
| -------: | ----------------: | ---------------: | -------------: | -------------: |
|       20 |               1.4 |              1.9 |              0 |              0 |
|      100 |               2.5 |              1.9 |              0 |           0.01 |
|      350 |               1.7 |              3.1 |              0 |              0 |
|      500 |               1.2 |              4.7 |              0 |              0 |

These match the previous release, with no rubber-banding. Each run also completed merge, food, dash, contact and rival absorption across both clients.

## Regression tests

- [`absorption.test.ts`](packages/simulation/test/absorption.test.ts) covers:
  - the exact 1.25 ratio and reach boundary;
  - individual cell mass after a split;
  - protection expiry and Titan defence;
  - the deterministic hazard angle;
  - lag-compensated absorption with mass accounting and a single `consume` receipt;
  - no rewind without a window or view, or after an escape;
  - clamping of old views;
  - no rewind into a shielded pose or past a newly raised defence.
- [`interaction-prediction.test.ts`](apps/server/test/interaction-prediction.test.ts) runs a host `Arena`, `InterestView` and a delayed link against the real replica. It covers:
  - food prediction before the host, hidden through stale frames, confirmed without a second effect or doubled mass;
  - food the host never reached, which is restored;
  - eject shown at once and handed to the host pellet;
  - eject refused by the host cooldown and held, then withdrawn;
  - hazard fracture predicted before the host, settling to four cells without duplicates;
  - ability and counter-tool with no double-spent charges;
  - baseline clearing every pending prediction.
- [`lag-compensation.test.ts`](apps/server/test/lag-compensation.test.ts) uses two independent WebSocket clients: a lagging attacker absorbs the pose it saw exactly once and both clients observe it, and an escaped rival is refused.
- [`interactions.test.ts`](apps/client/src/network/interactions.test.ts) covers claim-once targets, settle-once, the bound with eviction, and spend-only eligibility. The wire tests cover `view` validation, batch encoding and refusal of protocol 8.
- [`config.test.ts`](apps/server/test/config.test.ts) covers `LAG_COMPENSATION_MS` bounds.

## Verification

| Check                                              | Result                                                                                                            |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `pnpm format:check`, `pnpm lint`, `pnpm typecheck` | Passed                                                                                                            |
| `pnpm test`                                        | 220 tests in 29 files passed                                                                                      |
| `pnpm build`                                       | Passed                                                                                                            |
| `pnpm test:e2e`                                    | 55 passed, 1 skipped (mouse steering under touch emulation, skipped by design) across desktop and mobile Chromium |
| `pnpm profile:interactions`                        | Before and after, at 20, 50, 100, 150, 250, 350 and 500 ms RTT                                                    |
| `pnpm profile:latency`                             | After, at 20, 100, 350 and 500 ms RTT                                                                             |

## Remaining limitations

- **Bug 8 is closed only within the compensation window.** At the reported 354 ms RTT, RTT/2 plus the 55–240 ms interpolation buffer can exceed the 233 ms window. The host then uses the oldest pose in the window, which narrows but does not remove the gap. Widening `LAG_COMPENSATION_MS` (up to 500) favours lagging attackers at the expense of their victims and should follow live fairness testing.
- **The victim is never compensated.** A high-latency victim still sees a low-latency attacker slightly behind its true pose. The touching requirement bounds the advantage to cases where the bodies still overlap on the host.
- **Prediction uses the client's copy of the world.** A food contact that diverges from the host is rolled back after up to 0.3 s of simulated steps. Wave pushes, Dust reveals and Disruptor hits on rivals are not predicted; their visuals are.
- **Hazard pieces launch in a new direction.** They now follow the travel direction instead of a random angle.
- **Network model for the original interaction study.** The original food, fracture, ability and counter-tool matrix used the ordered proxy's stalls. The ejection follow-up below also exercised Linux `netem` through Docker Desktop. The runs used headless Chromium on one workstation.
- **Protocol v9 is required on both sides.** Open v8 tabs must reload after activation, and a game-process restart ends in-memory matches.

## Deployment and rollback

The owner approved deployment on December 1, 2026. The release was built on the workstation from commit `bc1bf6f70ed5b08fb40b80cd9c80d0da404d664f` with `deploy/build-release.ps1`. Locally and again on the host, all five bundle checksums and both image revision labels matched. Preflight showed live release `0598e00`, zero connected humans, zero rooms, 69 GB of free disk and 3,090 MiB of available memory. `backup.sh` wrote `/opt/mutant-io/backups/20261201T203351Z-FAYftV`, and its database dump and receipt archive passed checksum verification. `activate.sh` completed with healthy PostgreSQL, server and Caddy containers, and `current-release` now records `bc1bf6f`. There was no database migration. The VPS size, DNS and firewall were not changed.

| Live check                                                             | Result                                                                                                                                                                                                                                |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`, `/health`, `/ready`                                               | HTTP 200                                                                                                                                                                                                                              |
| `tests/deployment/online.ts`                                           | 2 secure guests, separate identities, reconnect, server-confirmed Reveal Dust, 30.06 ticks/s, 20.16 frames/s                                                                                                                          |
| `tests/deployment/browser.ts`                                          | 2 independent Chromium 159 contexts over WSS: private invite, wrong-password refusal, remote movement and split, in-play shop, F3 on desktop and mobile, death and respawn, 0 page errors                                             |
| [`tests/deployment/interactions.ts`](tests/deployment/interactions.ts) | Two guests in a private room without AI at 389 ms WebSocket RTT: 3 nutrients eaten, ejections and a split; F3 reported 5 predictions confirmed, 0 rejected, 0 pending, 588 ms smoothed confirmation, 0.0 correction and 0 page errors |

In the first live attempt, the guest was eaten by an AI after four seconds in a 23-bot public room, before reaching any food. That was ordinary play. The check now uses a private room without AI. Local feedback timing cannot be read from the production bundle, which ships no probe; the workstation matrix above measures it on the same code.

**Rollback:** the tag `rollback/interaction-prediction-v8` points to `0598e00ddadcb92e0299b7f6db2baea22bff5a54`, whose verified bundle remains in `/opt/mutant-io/releases`. Run that release's `activate.sh` and then verify readiness, join and reconnect. Both images change together, because protocols 8 and 9 are incompatible. The schema is unchanged, so the same database and volumes apply. The pre-deployment backup above is available if recovery is ever needed.

## Ejected pellet travel and hazard pushes

A free pellet could visibly reverse when its launch receipt arrived. The firing client advanced a preview at the render frame rate, then attached it to the older, buffered spectator position with a decaying offset. A hazard struck by that pellet did not move on the firing screen until a server update arrived.

The firing client now keeps the same shot through acknowledgement. Both sides use the same fixed-step launch, drag, wall reflection, black-hole pull, swept collision and hazard impulse. The launch tick lets the client advance each newer authoritative sample to the age already on screen. A local hit hides the pellet and moves a draw-only copy of the hazard. The server owns hazard mass and projectile removal. A denied shot or an interception by another player withdraws the provisional impact. Observers interpolate the host stream and use bounded physics extrapolation during short gaps. Protocol 9 accepts the optional launch tick and pellet pull speed. [Shared flight physics](packages/simulation/src/ejection.ts) · [Client reconciliation](apps/client/src/network/ejection-prediction.ts)

### Reproduction and measurements

At 350 ms target RTT on the previous production code, a free shot reversed by 46.1 world units in a single rendered frame. Its hazard started moving 112.7 ms after the browser had already received the moving server position. The interval from the last visible pellet to the first visible hazard movement was 179.1 ms. This baseline used the same two-browser scenario with 80 kernel drops and 45 TCP retransmissions.

In the deterministic fixture, a delayed receipt on the preceding release moved a straight shot backwards by 10.77, 18.61 and 23.33 world units with delays of 6, 11 and 15 simulation ticks. At nine ticks the 11-tick-delay client still showed the hazard at x = 2150 while the host had reached x = 2237.20. The fixed client matches the corresponding host position to four decimal places in each case. The suite also covers 15, 60 and 144 FPS, ricochets, repeat hits, rejection, interception by a rival and black-hole pull. [Regression cases](apps/server/test/interaction-prediction.test.ts)

Two independent Chromium clients played in a local room through Docker Linux `netem` with 16 ms one-way jitter and 3.3% configured packet loss. Both saw the pushed hazard settle within one world unit of its authoritative position, 356.2 units from contact. These are individual runs. The lead measures when motion first appeared on the firing screen relative to the first moving hazard position delivered to that same browser. TCP retransmissions can extend that interval beyond the configured RTT. [Browser fixture](tests/performance/interaction-latency.ts)

| Run                       | Target RTT | Free-shot reverse, firing player / observer (units) | Last visible pellet to visible hazard movement | Local push preceded authoritative update by | Kernel drops / TCP retransmissions |
| ------------------------- | ---------: | --------------------------------------------------: | ---------------------------------------------: | ------------------------------------------: | ---------------------------------: |
| Prior release             |     350 ms |                                          46.1 / 0.1 |                                       179.1 ms |                                   −112.7 ms |                            80 / 45 |
| Fixed, first measurement  |     350 ms |                                               0 / 0 |                                        58.0 ms |                                    547.6 ms |                            88 / 55 |
| Fixed, final verification |     350 ms |                                           0.3 / 0.3 |                                        62.4 ms |                                    986.8 ms |                            92 / 51 |
| Fixed, first measurement  |     500 ms |                                             0 / 0.1 |                                        54.9 ms |                                    864.4 ms |                            81 / 44 |
| Fixed, final verification |     500 ms |                                               0 / 0 |                                        51.6 ms |                                    703.9 ms |                            80 / 49 |

These changes address presentation latency. A contested impact can still be corrected when authority arrives. A second player receives the push over the network. To reproduce the check, run `pnpm profile:interactions 350 500 --netem` with the local netem image, or omit `--netem` to use the ordered TCP delay proxy. Pass `--baseline` to measure older code without enforcing the new responsiveness assertions.

The final packet-loss runs completed with zero browser errors. The first measurements wrote both result rows, then left a loopback socket held by Docker's forwarding process. The fixture now closes each accepted test connection during teardown. All 232 Vitest tests passed with three workers, including the new regressions for both symptoms. Strict type checking, lint, formatting, the production build and the seven-target browser latency regression passed. The latency regression recorded zero brake backstep at every target RTT.

The retained production release is `bc1bf6f`, tagged locally as `rollback/ejection-prediction-v9`. Its live readiness check and all five rollback bundle checksums passed before release preparation.

## Local gameplay interaction stage

The starting checkout was `43290e6`. It already had movement replay, split previews, interaction receipts and shared pellet flight. To reproduce the two remaining timing problems, two Chromium guests played through the ordered loopback proxy at 200 ms target RTT. The camera strayed 872.9 world units from the rendered group when a hazard added mass and split the owner. During a 1.15-second hold of W, the client showed four shots and the host accepted four. The longest visible gap was 434.6 ms in that run and 487.6 ms in an earlier run. The configured cooldown is five simulation ticks, about 167 ms.

The interaction profile now measures the first rendered frame after actual DOM keydown or visible contact. It records food and pellet growth, fracture camera error, each counter-tool, browser Web Audio voices, held launches and host receipts. An eligible 90-mass split child must absorb a 50-mass rival over real sockets, and both players must observe the outcome. [Two-browser fixture](tests/performance/interaction-latency.ts)

The host also had an endpoint-only split collision. A 90-mass child could pass inside the absorption boundary of a 50-mass rival between host samples. The server now checks the closest simultaneous point on an unreflected launch step while the bodies still touch, with the same mass ratio, absorption depth and protection checks. A later mass gain on that tick cannot grant an earlier kill. The regression failed before the change and passed over independent WebSocket clients, including with lag compensation disabled. [Simulation cases](packages/simulation/test/absorption.test.ts) · [Two-client test](apps/server/test/lag-compensation.test.ts)

The caster’s snapshot carries an optional input sequence on split, eject, ability-start and tool receipts. The split receipt links the temporary child to its server ID. A cumulative acknowledgement can therefore reject a first shot and accept a later shot in the same snapshot. The room prioritizes owner receipts in a crowded event batch. Spectators receive public geometry and outcomes. [Interest filtering](apps/server/src/room-snapshot.ts) · [Prediction manager](apps/client/src/network/interactions.ts)

The follow camera now computes its mass-weighted center and extent from the cells being drawn. The renderer places a split child on its gameplay pose immediately. Held eject advances on the owner's predicted clock, and a held pointer fires from initial contact through release or cancellation. Reveal Dust reaches 450 world units from the caster's surface. Repulse Wave marks the cast radius immediately, then draws the crest and wake. The reduced-motion version displays a stationary cue. [Camera and controls](apps/client/src/game/session.ts) · [Counter-tool effects](apps/client/src/rendering/tool-effects.ts)

The client retains the last accepted owner inventory and cell samples for replay, up to 48 input steps and 64 pending interactions. Sixteen slots are reserved for manual division. When speculative contact capacity fills, further outcomes wait for the host. Existing claims stay hidden through older snapshots. Rejection or a three-second timeout restores the host baseline and replays the remaining inputs. A bounded history of presented receipts suppresses late echoes. Provisional pickup growth follows split descendants visually. An ejection debits the detached predicted cell before later split and hazard eligibility checks. [Reconciliation regressions](apps/server/test/interaction-prediction.test.ts)

In the 900-second seeded bot workload, 40 bots finished 27,000 ticks with zero mass balance error and zero protected deaths. They cast Reveal Dust 252 times. The paired 50-subscriber wire-size fixture encoded 202,895 bytes for the same moving frame batch before and after the change. The 250-batch interest-filter p95 was 7.60 ms before and 9.51 ms after. In separate eight-second real-socket runs, p95s were as follows. These short runs varied in room population and activity. [Load fixture](tests/performance/arena-load.ts) · [Wire-size fixture](tests/performance/interest.ts)

| Guests | Tick p95 before / after (ms) | Complete snapshot batch p95 before / after (ms) | Final tick rate (Hz) |
| -----: | ---------------------------: | ----------------------------------------------: | -------------------: |
|     10 |                  1.17 / 1.35 |                                     4.88 / 5.65 |                30.06 |
|     25 |                  0.87 / 0.94 |                                     9.40 / 9.04 |                29.97 |
|     50 |                  0.95 / 1.08 |                                   16.03 / 16.94 |                29.99 |

For the latency profile, provisional growth is the difference between drawn mass and the owner’s host mass on the same frame. At 500 ms a host sample carried about 0.33 mass of metabolic decay in the frame that drew a two-mass pickup. Comparing consecutive drawn frames produced a 1.67 net gain and incorrectly failed the growth check. The revised probe checks the provisional amount independently of the accumulated decay.

A 350 ms run produced seven local launches and five host launches. The host's 12-entry queue could discard intervening steering commands when a TCP stall released a burst, which shortened the interval between otherwise legal ejections. In a 35-step burst over a real WebSocket, the old host acknowledged the stream and accepted just two of seven legal shots. The host now holds up to the client's existing 48 outstanding steps, still applies the five-tick cooldown, and charges each pellet on the host. The browser checks actual host launches after the final shot's input acknowledgement. [Real-room recovery regression](apps/server/test/network-sync.test.ts)

### Final interaction measurements

Two independent headless Chromium 159.0.8154.6 clients used the ordinary guest UI at 900 × 600. The workstation ran Windows 11 on an i7-13700, Node 20.18.0 and ANGLE Vulkan SwiftShader software WebGL. Each target RTT ran once with the ordered proxy's seeded jitter and head-of-line stalls. Frame counts are measured after DOM keydown or rendered contact. Zero means the effect was visible on the contact frame or earlier. Growth is measured on the rendered cell. The host keeps its own mass ledger.

| Target RTT (ms) | Food removal / growth (frames) | Pellet removal / growth (frames) | Hazard split (frames) | Eject (frames) | Ability (frames) | Disruptor / Dust / Wave (frames) | Held shots shown / accepted | Longest held interval (ms) | Maximum fracture camera offset (world units) |
| --------------: | -----------------------------: | -------------------------------: | --------------------: | -------------: | ---------------: | -------------------------------: | --------------------------: | -------------------------: | -------------------------------------------: |
|              20 |                            0/0 |                              0/0 |                     1 |              2 |                1 |                            1/1/1 |                         7/7 |                      173.9 |                                         21.4 |
|             100 |                            0/0 |                              0/0 |                     1 |              1 |                1 |                            2/1/1 |                         7/7 |                      183.6 |                                         21.5 |
|             200 |                            1/1 |                              1/1 |                     2 |              1 |                1 |                            2/1/1 |                         7/7 |                        184 |                                         21.5 |
|             350 |                            0/0 |                              0/0 |                     1 |              1 |                2 |                            1/2/1 |                         7/7 |                      171.3 |                                         21.4 |
|             500 |                            1/1 |                              1/1 |                     2 |              1 |                1 |                            1/2/1 |                         8/8 |                      178.8 |                                         21.5 |

All 36 locally displayed held shots had matching host launches. The isolated contact and activation scenarios scheduled all eight audio cues at each RTT, with one event per action or consumed body. Both clients observed one authoritative split-child absorption per run. Free pellets showed zero backward travel on the firing screen and the observer in these five samples. At 500 ms, ejection appeared in 2.3 ms and its host body arrived after 1,057.2 ms. Hazard fracture appeared 40.4 ms after visible contact and its host update arrived after 1,103.3 ms.

### Movement and manual split regression

| Target RTT (ms) | First local movement (ms) | Manual split visible (ms) | Braking backstep (units) | Position correction p95 (units) |
| --------------: | ------------------------: | ------------------------: | -----------------------: | ------------------------------: |
|              20 |                       1.9 |                      25.6 |                        0 |                               0 |
|             100 |                         2 |                       8.8 |                        0 |                               0 |
|             200 |                       1.3 |                      19.3 |                        0 |                               0 |
|             350 |                       2.2 |                      19.5 |                        0 |                               0 |
|             500 |                       6.4 |                      18.3 |                        0 |                               0 |

The movement profile also exercised remote interpolation, merge, food, dash, rival absorption and respawn at every target. [Movement profile](tests/performance/browser-network.ts)

### Final local checks

| Check                                                            | Result                                                                                                                 |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build` | Passed                                                                                                                 |
| `pnpm test --maxWorkers=3`                                       | 306 passed in 29 files, including real HTTP, WebSocket and PostgreSQL fixtures                                         |
| `pnpm test:e2e`                                                  | 57 passed in 9.3 minutes. The mouse-only steering case is skipped on the touch project by design.                      |
| `pnpm profile:interactions 350 500 20 100 200`                   | Five successful two-browser scenarios, including rendered growth, one cue per interaction and held-shot receipt parity |
| `pnpm profile:latency 20 100 200 350 500`                        | All five movement and manual split scenarios passed                                                                    |

The browser suite captured menu, gameplay and death at 1366 × 768, 1920 × 1080 and 390 × 844. It checked low-graphics counter-tool pixels with full and reduced motion and exercised press, hold, release and touch cancellation. The timing results represent controlled loopback links and software-rendered Chromium on this workstation. This stage was verified locally and has not been deployed.
