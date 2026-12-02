# Stage 2 · Graphics, animation and game feel

Select **Play sandbox** to enter the local arena. The emerald player has swept fins and a directional eye, practice opponents carry violet sails and hazards have radial amber spines. Small oval nutrients and diamond-shaped ejected pellets remain distinguishable on every preset. [Play controls and settings](../README.md#play-the-local-sandbox)

## Art and game feedback

Figures 1, 3 and 6 of the Codex prompt guide informed the HUD placement, translucent membranes, visible nuclei and open play area. The new habitat and three-specimen atlas were generated specifically for MUTANT.IO. Both WebP files ship with the client. The background and suspended particles move at different depths, with region tints for Primordial Basin, Glass Shoals and Violet Shelf. A double line marks the edge of the playable world. [Asset origins and permitted use](asset-register.md)

The local session reads a list of completed actions after every fixed simulation tick. Feeding draws a particle into the moving cell. Split stretches the parent, merge draws the absorbed sibling inward and successful respawn sends a ring from the new cell. Hazard fracture and death scatter fragments. Substantial impacts can move the drawing by up to 3.5 screen pixels. Collision detection, the input target and the follow camera use simulation coordinates throughout. [Presentation architecture](architecture.md#presentation-outcomes)

The HUD samples living owners about five times a second. It shows mass, local rank, leaders, current region, life state, action cooldowns, contacts and the camera footprint. Each split piece carries a compact mass label. The local arena displays **Ping N/A**. The observation panel can show the round-trip time of the HTTP health check. The ability slot is locked until the evolution stage.

## Player settings

| Preset         | Maximum device pixel ratio | Ambient motes | Maximum transient particles | Organism animation                              |
| -------------- | -------------------------- | ------------- | --------------------------- | ----------------------------------------------- |
| Low            | 1                          | 0             | 12                          | Breathing and directional stretch               |
| Medium         | 1.5                        | 15            | 44                          | Adds membrane, fin and eye deformation on WebGL |
| High (default) | 2                          | 32            | 80                          | Adds short movement trails, 60 Hz membrane      |
| Ultra          | 2.5                        | 48            | 112                         | Up to 120 Hz membrane and counter effects       |

The display and camera follow the browser refresh rate. The preset caps backing density. Under sustained slow frames the client trials a smaller backing store and restores clarity when the change provides negligible benefit. High and Ultra preserve at least one backing pixel per CSS pixel when available. Each cell’s mass, hit radius and cursor target use the same simulation coordinates at every preset. [Current browser measurements](../RENDERING_PERFORMANCE_REPORT.md)

Motion defaults to the operating system preference and responds to changes while the arena is running. Reduced motion suppresses parallax, deformation, trails, shake and action bursts. Labels, mass, cooldowns, notifications and the life summary still communicate the outcome.

The browser synthesizes eight action sounds and a slowly modulated ambient chord. Music starts at 0% and effects at 55%. Playing or adjusting a sound control unlocks audio. Each slider controls its own output, and backgrounding the tab suspends playback. Settings persist on the same browser when local storage is available. [Settings and controls](../README.md#display-and-sound)

## Verification

The tested revision is the commit that adds this report. Run `git log -1 --diff-filter=A --format=%H -- docs/stage-2.md` to print it.

- `pnpm build`, `pnpm typecheck`, `pnpm lint` and `pnpm format:check` passed. Vite transformed 778 modules and copied both WebP assets into `apps/client/dist/biome`.
- `pnpm test` passed 50 checks across eight Vitest files. Coverage includes deterministic replay, mass accounting, rejected actions, event order, multiple fixed steps per frame, standings and preference recovery.
- `pnpm test:e2e` passed 20 desktop and touch-emulated Chromium cases. The tests steered, released input, split, merged, ejected mass, triggered a hazard and respawned twice in the same arena. They checked viewport fit after resize and rotation, system motion changes, persisted settings, keyboard focus and independent non-silent signals on the two audio outputs. The mobile seed reset remained visible in the compact footer.
- The running development client at `127.0.0.1:5173` returned HTTP 200 for `/health` with protocol version 1 and for the new specimen atlas. Production profiling reached the same health contract through its isolated preview.

The browser suite captures the observation field, settings, active arena, a split and the death summary at 1920 × 1080, 1366 × 768 and 390 × 844. The mobile run uses a 2× device pixel ratio and touch input. Screenshots are written beneath `test-results/presentation-captures*/` by `pnpm test:e2e`. The inspected captures show the player clear of the desktop HUD and mobile touch controls in active play.

## Performance

`pnpm profile:client` builds and serves the production client with a real health endpoint on temporary loopback ports. It drives the seeded arena to the right for four seconds after the renderer has reported its first FPS reading. Renderer FPS counts Pixi frames over their measured elapsed time. Browser FPS and the 95th-percentile frame interval come from `requestAnimationFrame`. The test also checks that the production interface hides development controls.

The test machine ran Windows, Node 20.18.0 and Chromium 159.0.8154.6 on an Intel Core i7-13700. The production run on High used the NVIDIA GeForce GTX 1050 through ANGLE / Direct3D 11. An initial run at 1366 × 768 measured 60 browser FPS and 58.5 renderer FPS. Pixi truncates frame intervals to whole milliseconds when applying its rate limit. Accepting 16 ms intervals recovered the missed refreshes.

| Viewport    | Pixel ratio | GPU renderer FPS | Browser FPS | 95th-percentile interval |
| ----------- | ----------- | ---------------- | ----------- | ------------------------ |
| 1366 × 768  | 1           | 60.0             | 60.0        | 16.8 ms                  |
| 1920 × 1080 | 1           | 60.0             | 60.0        | 16.8 ms                  |
| 390 × 844   | 2           | 60.0             | 60.0        | 16.8 ms                  |

The Playwright headless shell used SwiftShader software WebGL. A baseline run on the Stage 1 production bundle used the same seed, movement, viewports and four-second browser sampling window. The Stage 2 renderer uses a shared atlas for organisms, a second atlas for nutrients and effects, pooled transient sprites and spatial culling.

| Viewport    | Stage 1 browser FPS | High browser FPS | High renderer FPS | High 95th-percentile interval | Low renderer FPS | Low 95th-percentile interval |
| ----------- | ------------------- | ---------------- | ----------------- | ----------------------------- | ---------------- | ---------------------------- |
| 1366 × 768  | 16.6                | 33.6             | 33.6              | 33.4 ms                       | 33.4             | 49.9 ms                      |
| 1920 × 1080 | 9.3                 | 17.6             | 17.6              | 66.7 ms                       | 19.1             | 66.7 ms                      |
| 390 × 844   | 15.6                | 28.8             | 28.9              | 50.0 ms                       | 60.0             | 16.7 ms                      |

At the portrait viewport, Low draws at 390 × 844 backing pixels and High at 780 × 1688. To reproduce the software runs on the built client, run `pnpm exec tsx tests/performance/profile.ts --software` and `pnpm exec tsx tests/performance/profile.ts --software --low`.

These are short local runs on one machine. The portrait run exercises a touch-emulated layout on the same desktop adapter. Physical mobile devices, other browser engines and sustained thermal behavior still need measurement.

## Files and next stage

| Area                        | Changed files                                                                                                                                                                                                   |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Client rendering and art    | `apps/client/src/rendering/{arena-view,atmosphere,feedback,field,specimens,surface}.ts`, `assets/biome/{primordial-basin,specimens}.webp`                                                                       |
| Session, audio and input    | `apps/client/src/game/{arena-hud,local-session,preferences}.ts`, `audio/arena-audio.ts`, `input/arena-input.ts` (paths relative to `apps/client/src/` after the first entry)                                    |
| Shell and HUD               | `apps/client/index.html`, `apps/client/src/main.tsx`, `apps/client/src/ui/{App,Diagnostics,Icons,Sandbox,Settings,Survey}.tsx`, `ui/{presentation.css,useObservation.ts}`                                       |
| Simulation and tests        | `packages/simulation/src/{arena,events,index}.ts`, `packages/simulation/test/events.test.ts`, `apps/client/src/game/presentation.test.ts`, `tests/browser/presentation.spec.ts`, `tests/performance/profile.ts` |
| Workspace and documentation | `package.json`, `README.md`, `AGENTS.md`, `DEVELOPMENT_PLAN.md`, `docs/{architecture,asset-register,stage-2}.md`                                                                                                |

Stage 3 introduces authoritative multiplayer rooms, input reconciliation and remote interpolation. [Development plan](../DEVELOPMENT_PLAN.md)
