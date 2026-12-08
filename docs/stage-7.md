# Stage 7 · Lobby, invitations and per-life ability packs

The cycle key and ability shop described here have since been replaced by one key per ability: Q, W, E and R. Left click ejects and right click also splits. [Current controls](../README.md#evolution)

## Guest journey

Quick Play joins or starts a public arena. The browser lists live public rooms, configured regions, connected humans, living bots, human capacity and availability. The lobby total includes public and private participants. Private arenas appear only to guests who have their invitation. The region is optional. Lobby counts refresh every four seconds. The game measures a seated player's round-trip time over the room socket.

Create a private arena with 2–50 human seats, optional AI, an event frequency and an optional password. Standard events use the ordinary three-to-five-minute schedule. Frequent halves the interval. Off disables the scheduler. AI fills toward the room's population target and yields space as humans arrive. The room settings remain fixed for its lifetime.

In **Room & invite**, share the link with a friend. It contains only a six-character room code. A guest supplies a nickname and any password before joining. Private rooms use a bounded process-local registry, keyed password digests and single-use 30-second admissions bound to their room. The server assigns the host seat when it consumes the creation grant. A dropped socket retains its seat during the reconnection window. When the host permanently leaves, the earliest remaining seat inherits the role. When the final reservation ends, Colyseus disposes the arena and the invitation expires. Restarting the server also expires invitations.

**Quick messages** offers Hello, Regroup and Good game. Each living sender can signal once every three seconds to nearby visible peers. Stealth suppresses signals. The HUD keeps at most three, each for four seconds. The mute setting, nickname, preferred steering, contrast, motion, graphics and separate audio levels are saved on that browser.

## Abilities and replay

Peak mass determines eligibility. Purchase requires enough current mass to retain the metabolic floor of 10. The fixed-step host removes the price proportionally from all owned cells and records the sink in the arena mass ledger. Packs can each be bought once per life. Switching and activation use existing charges. E cycles available purchased packs in registry order. Q activates. W ejects in pointer mode and F ejects with WASD. Touch players have equivalent buttons. [Pack prices, charges and durations](../README.md#evolution)

Spiky deflects duels and divides one eligible rival cell per rival per activation. The split obeys minimum mass, the owner cell cap and spawn, shield and stealth protection. The rival retains its mass. After any pack expires the organism returns to its normal movement, appearance and interactions. Cooldowns persist across switching. A valid reconnect retains purchases and remaining charges.

The life summary records ticks survived, peak mass, food, cells consumed, entire opponents defeated, partial cell losses, best rank and last equipped evolution. Play again respawns in the same room with a short spawn shield. Returning to the lobby keeps guest preferences. The Stage 8 economy owns future coin rewards.

The local tutorial uses a nutrient ring and the same input, purchase, split, merge and activation rules as a game. A one-second practice merge timer shortens the regroup exercise. Players can skip to the lobby at any point.

## Implementation map

| Area                          | Main files                                                                                                                                                           |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pack rules and simulation     | `packages/game-config/src/evolution.ts`, `packages/simulation/src/arena.ts`, `entities.ts`, `evolution.ts`, `movement.ts`, `world-events.ts`                         |
| Room discovery and admission  | `packages/shared/src/lobby.ts`, `packages/shared/src/multiplayer.ts`, `apps/server/src/lobby.ts`, `arena-room.ts`, `server.ts`                                       |
| Guest and arena UI            | `apps/client/src/ui/Lobby.tsx`, `FieldDialog.tsx`, `RoomTools.tsx`, `Evolution.tsx`, `Sandbox.tsx`, `Settings.tsx`                                                   |
| Input, training and rendering | `apps/client/src/game/`, `input/arena-input.ts`, `network/lobby.ts`, `network/online-session.ts`, `rendering/arena-view.ts`, `rendering/field.ts`                    |
| Verification                  | `apps/server/test/lobby.test.ts`, `packages/simulation/test/evolution.test.ts`, `tests/browser/lobby.spec.ts`, updated simulation, replication and browser scenarios |

## Verification

The project uses Vitest for simulation rules and room admission and Playwright for independent desktop and touch-emulated guest journeys. The browser suite captures the lobby, play and death at 1366 × 768, 1920 × 1080 and 390 × 844. Run `pnpm test` and `pnpm test:e2e` from the repository root.

Vitest passed 137 tests across 17 files. These include one-use room admissions, forged host flags, expired codes, message limits and stealth, pack prices, use exhaustion, deterministic expiry, rank ties and partial cell loss. The production build, strict TypeScript checks, ESLint and Docker Compose configuration validation passed.

The final Playwright run passed all 42 desktop and touch-emulated Chromium scenarios in 10.6 minutes. The two targeted mobile sandbox regression scenarios also passed. Independent Chromium sessions exercised private creation, rejected passwords, full rooms, invitation sharing, host transfer, signal delivery, mute, reconnect and replay. In the local tutorial, browser input drove the specimen through an actual split, merge, purchase and cast. A mobile test exposed the life summary covering the sandbox's open Lab tools. The sidebar now raises an explicitly opened tool panel and a regression check verifies that Reset arena is reachable over a death summary.

### Local measurements

On a Windows machine with an Intel Core i7-13700 and Node 20.18.0, `pnpm load:arena` ran three 15-second samples with the authoritative room and real SDK guests sharing a process over loopback.

| Guest sockets | Living AI at end | Simulation ticks/s | Snapshots/client/s | Tick p95 |
| ------------: | ---------------: | -----------------: | -----------------: | -------: |
|            10 |               30 |              30.00 |              20.00 |  1.80 ms |
|            25 |               15 |              29.97 |              20.05 |  1.90 ms |
|            50 |                0 |              30.01 |              20.03 |  1.90 ms |

The seed-1701 bot workload advanced 27,000 ticks with 40 bot seats. It recorded 554 activations, including 103 Spiky casts, and zero mass-balance error at the reported precision. The event workload completed 120 cycles and finished with zero event drops, moving items or participant records.

Production Chromium 159 used WebGL through ANGLE/Direct3D 11 on a GeForce GTX 1050. High quality averaged 60 renderer FPS at 1366 × 768, 1920 × 1080 and touch-emulated 390 × 844. Browser frame times at p95 were 16.9, 16.8 and 16.8 ms respectively. Each sample covered about four seconds of local steering.

### Limits

Rooms and invitation grants live in one server process. Devices need a reachable shared origin to use the same invitation. Room admission throttling uses the connecting address, so guests behind one reverse proxy share its request budget. Rankings, load and renderer measurements above reflect local hardware. Physical phones and Internet latency are separate playtest conditions. Pack prices and charge counts are initial balance settings. Persistent guest progression and purchased cosmetics belong to the optional Stage 8 experiment.
