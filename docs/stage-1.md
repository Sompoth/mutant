# Stage 1 · Core gameplay simulation

Select **Play sandbox** in the observation field. A teal cell starts at the center of a seeded 12,000 × 12,000 world. Food leads east to a smaller dummy. A larger dummy sits southwest of the starting point and an amber hazard sits north. The default layout starts with 3,200 food particles, 52 practice opponents and 64 hazards. Device controls and local startup commands are in the [README](../README.md).

This report records the original Stage 1 tuning. Both current play modes use the revised tick rate, hazard transfers, merge timers and input buffers. [Current rules](stage-3.md#gameplay-tuning)

## Simulation contract

`Arena.step(inputs)` advances one 50 ms tick. Each owner can provide a direction, a world target or neutral steering, plus split and eject requests. The browser buffers a button press until one simulation tick consumes it. The clock runs at most five ticks per render frame and records discarded whole ticks in **Lab tools → Dropped time**. A sub-tick remainder drives presentation interpolation.

1. Visit owners in creation order. Update aim, process split then eject, move cells, deduct decay and resolve sibling separation or merges. Update the spatial hash after every position or radius change.
2. Move physical pellets, apply drag and remove expired pellets.
3. Visit surviving attackers in descending mass as measured at the start of the interaction pass. Break ties by ascending cell ID. For each attacker, query buckets touching its bounds, deduplicate candidates and visit them in ascending ID order. Remove consumed entities from both the world and the index immediately. Cells created by a hazard can act as attackers on the next tick.
4. Record peak mass and replenish up to four missing food particles. The seed controls placement and hazard launch angles. IDs increase monotonically in a world.

| Rule            | Initial tuning                                                                                                                                                                                                                                                          |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Movement        | A mass-40 cell travels up to 235 units/s. Speed scales by `(40 / mass)^0.22`. Acceleration is 1,050 units/s² and braking is 1,450 units/s². A mouse target has a 10-unit dead zone.                                                                                     |
| Size and eating | Cell radius is `4.8 × √mass`. A cell can absorb an opponent at or above 1.25 times the target cell's mass when center distance is at most `attacker radius − 0.35 × target radius`. Food adds 2 mass.                                                                   |
| Splitting       | Each existing cell of mass 32 or more can divide equally once per action. The new cell receives 430 units/s of launch impulse. The cooldown is 0.45 seconds. Oldest eligible cells receive the available slots up to the 16-cell limit.                                 |
| Merging         | Siblings separate softly during a cooldown of `2.6 + 0.12 × √original mass` seconds. Once both timers expire, they merge within 82% of the sum of their radii. The older cell survives at their mass-weighted center.                                                   |
| Ejection        | Each eligible cell spends 4 mass and retains at least 10. The pellet starts at 380 units/s, slows through drag and expires after 32 seconds. The owner can reclaim it after 1.15 seconds. Other owners can collect it immediately. The action cooldown is 0.22 seconds. |
| Hazards         | A mass-64 or larger cell can fracture into up to four equal pieces. Available ownership slots bound the split. At the cap the contact leaves mass intact. A hazard rearms after 2.5 seconds and a cell must leave before that contact can trigger again.                |
| Decay           | A cell above mass 240 loses 1.2% of its excess per second at the fixed timestep.                                                                                                                                                                                        |

World creation, safe respawn, replenishment and debug spawns introduce mass. Developer mass edits have a separate signed adjustment. The simulation records decay and pellet expiry as sinks. Eating, splitting, merging, hazard fracture and ejection transfer existing mass. A transfer or merge can proceed only when the resulting disc fits inside the world. Tests compare all live mass to these counters. [Balance settings](../packages/game-config/src/index.ts)

Losing the final cell opens a life summary. **Respawn** keeps the tick, other organisms, remaining food and the seed stream. It creates a new mass-40 cell after checking the boundary and clearance from cells and hazards. If all 32 candidates are occupied, the summary stays open for another attempt. **Reset arena** explicitly recreates the seeded layout and resets the tick and mass counters.

## Changed files

| Area                        | Files                                                                                                                                                                                                                                            |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Rules                       | `packages/game-config/src/index.ts` and the simulation package's `src/{arena,entities,fixed-step,index,movement,sandbox,spatial-hash}.ts`.                                                                                                       |
| Client                      | `apps/client/src/game/local-session.ts`, `input/arena-input.ts`, `rendering/{arena-view,field,specimens}.ts`, `ui/{App,Joystick,Sandbox,SandboxTools}.tsx` and `ui/styles.css`. Client paths after the first are relative to `apps/client/src/`. |
| Tests                       | `packages/simulation/test/{arena,replay}.test.ts`, `apps/client/src/game/local-session.test.ts` and `tests/browser/sandbox.spec.ts`.                                                                                                             |
| Workspace and documentation | `apps/client/package.json`, `pnpm-lock.yaml`, `AGENTS.md`, `DEVELOPMENT_PLAN.md`, `README.md` and `docs/{architecture,asset-register,stage-1}.md`. The new dependency links point to existing workspace packages.                                |

## Verification

The tested source is the commit that adds this report. Run `git log -1 --diff-filter=A --format=%H -- docs/stage-1.md` to print its full revision.

- `pnpm install --frozen-lockfile --offline` verified all seven workspace projects. `pnpm format:check`, `pnpm lint`, `pnpm typecheck` and `pnpm build` passed. Vite transformed 769 modules for the production client.
- The root `pnpm dev` command started the client, server and package watchers on isolated loopback ports. Chromium entered the sandbox, received healthy server status through the proxy and split the starting cell with Space.
- `pnpm test` passed 44 Vitest checks covering the simulation, client session, server configuration and real HTTP health. Identical inputs at 30, 60 and 144 render frames/s produced identical simulated entities after 120 ticks.
- `pnpm test:e2e` passed 14 desktop and touch-emulated Chromium cases. They cover mouse and joystick steering, neutral release, eating, splitting, merging, ejection, hazard fracture, editing controls, seeded reset and the observation screen. Two successive deaths and respawns preserved the ticking arena with the health endpoint offline.
- The canvas and document matched the viewport at 1440 × 900 and 390 × 844, including the mobile 2× backing buffer. Resizing to 1024 × 700 and rotating to 844 × 390 preserved player position. The browser suite saves arena, hazard-overlay, death-summary and observation screenshots in `test-results/`.
- A separate 1366 × 768 Chromium 159 check served the production bundle against the compiled Node 20.18.0 server. `/health` returned HTTP 200 and protocol version 1. Eject reduced mass from 40 to 36, split produced two cells, and exit returned to the observation field. Production displayed zero development controls and the browser reported zero page errors.

The browser host is local and each tab owns its own world. Dummies use neutral steering. Browser verification used Chromium with mobile touch emulation. Physical-device performance and cross-browser compatibility remain unmeasured.

The next gate is Stage 2. It covers motion, action feedback, sound controls, reduced motion and graphics presets, with visual checks at the roadmap's desktop and mobile sizes. [Development plan](../DEVELOPMENT_PLAN.md)
