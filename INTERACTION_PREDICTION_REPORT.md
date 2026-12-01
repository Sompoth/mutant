# Interaction prediction and enemy absorption

Online players saw their own movement and manual splits immediately but waited for the server for every other interaction. At the reported 354 ms RTT, food vanished after the cell had passed it, and hazard splits, ejections, abilities and counter-tools appeared late. A cell that visibly covered a smaller rival sometimes did not absorb it. This change predicts those interactions locally for presentation, keeps every outcome on the server, and adds bounded server-side lag compensation for rival absorption.

**Status:** implemented and verified locally. **Not yet deployed.** Production activation awaits owner approval. [Deployment](#deployment-and-rollback)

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

| Interaction      | Immediate local result                                                                                                                                                                                       | Confirmation                                                                                               | Rejection                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Food and pellets | Removed from the drawn index; `feed` animation and sound; provisional radius growth. Stale frames cannot redraw a claimed body.                                                                              | Host `feed` receipt for that body. The receipt is not replayed; mass arrives in the same frame.            | Another owner's receipt, or no receipt within 0.3 s of simulated steps: body redrawn, growth removed. |
| Hazard fracture  | Hazard hidden; `fracture` effect; draw-only pieces from the shared rule with deterministic IDs. Pieces replay with unacknowledged inputs and match host cells by birth position, so the camera stays steady. | Host `fracture` receipt.                                                                                   | Same grace deadline; hazard redrawn, pieces withdrawn.                                                |
| Ejection         | Projectile with the host's start pose, velocity, drag and walls; −4 provisional mass; `eject` effect; cooldown overlay for held ejection. Handles every eligible cell, including predicted pieces.           | Host `eject` receipt at the acknowledged sequence. The projectile blends into the host pellet over 300 ms. | Acknowledged without a receipt: projectile and mass loss withdrawn.                                   |
| Abilities        | `ability-start` effect, active form, charge and cooldown overlay at the predicted host tick. Dash movement replays from that tick, so the intended 0.1 s windup is added only once.                          | Host `ability-start` receipt.                                                                              | Acknowledged without a receipt; the host's failure notice is shown.                                   |
| Counter-tools    | Wave and Dust pulses and the Disruptor's banked path drawn at once; charge and cooldown overlay.                                                                                                             | Host `tool` receipt. Disruptions of a shield or carapace are announced only from the receipt.              | Acknowledged without a receipt.                                                                       |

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
- **Network-model limits.** Kernel `netem` loss was not measured because the workstation runs Windows; loss is modelled by the ordered proxy's stalls. Results are single runs from headless Chromium on one workstation. Physical devices and other browsers were not measured.
- **Protocol v9 is required on both sides.** Open v8 tabs must reload after activation, and a game-process restart ends in-memory matches.

## Deployment and rollback

Nothing has been deployed. The local tag `rollback/interaction-prediction-v8` points to the live release `0598e00ddadcb92e0299b7f6db2baea22bff5a54`, whose bundle exists locally and on the host. The change has no database migration. After approval, the [runbook](docs/deployment.md) applies:

1. Commit.
2. Build with `deploy/build-release.ps1`.
3. Transfer the bundle.
4. Run `backup.sh`.
5. Run `activate.sh`.

Then verify two live clients at https://playmutant.io. Rolling back means running `0598e00`'s `activate.sh` against the same database and volumes. The VPS size, DNS and firewall are untouched.
