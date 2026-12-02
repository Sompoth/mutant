# Rendering performance and game feel

## Reproduction

The December 1, 2026 baseline was the local protocol 10 client after the networking and absorption stages. The candidate uses protocol 11. Both runs served a production Vite bundle and an authoritative server on ephemeral loopback ports. The host ran Windows on an Intel Core i7-13700 with a GeForce GTX 1050. Full Chromium 159.0.8154.6 reported ANGLE / Direct3D 11. Playwright WebKit 27.2 used the iPhone 13 touch profile. Its masked adapter string was “Apple GPU”. Both phone profiles ran on Windows. Physical Android and iOS devices were unavailable.

The seeded public arena starts with 6,400 food and 64 hazards. The workload adds 20 nearby opponents, gives the owner 640 mass, starts Golden Rain, drives movement and a manual split, holds eject and activates an ability and all three counter-tools. Scheduled contacts exercise feeding and hazard fracture. Each run requires confirmed events for all eight interaction classes. The game draws the regular arena, controls, leaderboard and HUD throughout. [Browser workload](tests/performance/profile.ts)

Eight-second timing runs use the actual Pixi callback on the document timeline, with a separate browser animation-frame clock as a cross-check. Average FPS is the number of positive frame intervals divided by their duration. The 1% low is the reciprocal of the mean of the slowest 1% of intervals. The p95 and longest interval are in milliseconds. Chromium reports native Long Tasks of at least 50 ms. On WebKit, a 20 ms timer records lateness of at least 50 ms because this engine lacks the Long Tasks API. The two stall measures have different meanings.

Separate four-second runs use the Chromium DevTools performance counters, V8 GC trace, sampled allocations, WebGL calls, disjoint GPU queries and the React commit hook. Draw-call averages use the sampled renderer frame counter, which can straddle the edge of the trace window. GPU timing samples cover individual draws. Texture bytes estimate base-level RGBA storage and exclude mipmaps and driver allocations. The instrumented windows and short workloads have run-to-run variance. [Measurement probes](tests/performance/browser-probe.ts)

## Browser results

Each pair gives the previous networking-stage build followed by the corrected rendering build. Both used the High preset. The touch profiles used a 2× device scale factor.

| Browser and CSS viewport | Mean FPS    | 1% low FPS  | p95 frame (ms) | Longest frame (ms) | Stalls ≥50 ms |
| ------------------------ | ----------- | ----------- | -------------- | ------------------ | ------------- |
| Chromium 1366 × 768      | 60 → 60     | 58.8 → 59.2 | 16.8 → 16.8    | 17.1 → 16.9        | 0 → 0         |
| Chromium 1920 × 1080     | 60 → 60     | 59.2 → 58.9 | 16.8 → 16.8    | 17 → 17.2          | 0 → 0         |
| Chromium touch 390 × 844 | 60 → 60     | 59.2 → 57.8 | 16.8 → 17      | 16.9 → 17.5        | 0 → 0         |
| WebKit touch 390 × 844   | 41.1 → 37.4 | 28.2 → 22.6 | 33 → 32        | 36 → 47            | 0 → 0 (timer) |

Chromium sustained 60 FPS on the measured desktop adapter. The 1080p p95 was 16.8 ms in both builds. The WebKit phone-profile samples were slower. The two original runs averaged 38.8 and 41.1 FPS. Two corrected runs averaged 37.7 and 37.4 FPS. Maximum WebKit timer lateness in the tabulated runs was 42 and 35 ms.

For a separate control, the corrected gameplay client was built with the eight archived renderer modules from `43290e6`. Those WebKit runs averaged 37.4 and 42.1 FPS around the candidate run. Forcing canvas layer promotion produced 37.3 FPS and caching media-query reads produced 37.2 FPS. The candidate trace measured 2 ms p95 for the scene callback and 2 ms p95 for the rest of Pixi submission. WebKit completed the real socket workload in every sample and reported one caught Colyseus SDK WebSocket constructor probe per join. This Windows WebKit profile fell short of 60 FPS.

At 1080p with browser frame limiting and GPU vsync disabled, the previous ticker delivered 55 callbacks/s and the corrected ticker delivered 765.7. The respective 1% lows were 41.9 and 162.5 FPS and p95 intervals were 21.7 and 2.1 ms. The longest uncapped interval was 71.8 ms with zero reported Long Tasks. This measures offscreen render throughput. Physical high-refresh presentation remains unverified.

### Render work during the four-second traces

| Chromium viewport        | Draws/frame | Texture uploads | React commits | Sampled allocation (MiB) | Collections | Main-thread task time (ms) |
| ------------------------ | ----------- | --------------- | ------------- | ------------------------ | ----------- | -------------------------- |
| Chromium 1366 × 768      | 7.7 → 5     | 98 → 5          | 39 → 36       | 219.24 → 105.7           | 31 → 21     | 851.8 → 787                |
| Chromium 1920 × 1080     | 7.8 → 4.9   | 100 → 5         | 37 → 38       | 231.5 → 107.7            | 30 → 22     | 900.7 → 674.7              |
| Chromium touch 390 × 844 | 7.9 → 4.8   | 90 → 6          | 37 → 38       | 214.18 → 115.82          | 31 → 23     | 837.2 → 710.5              |

At 1080p, base-level texture storage went from 12.3 to 12.23 MiB. Both recorded 10 startup shader compile/link calls and zero during sampling. GC occupied 17.2 → 11.7 ms with longest pauses of 3.37 → 2.44 ms. Script time was 681.8 → 471.5 ms and layout was 12.6 → 12.5 ms. Sampled GPU draw p95 was 0.341 → 0.121 ms from 19 and 12 valid draws.

The corrected sample created 33 organism views and reused 6 over the life of that scene. It drew up to 191 of roughly 1358 admitted entities, with a peak of 39 live particles. The original traced peak was 234 drawn and 38 particles. Both traces recorded 36 authoritative ejections. The new trace measured 1.2 ms p95 in scene update, 1.3 ms p95 in submission and 0 backing-store dimension writes.

The final instrumented run also measured callback phases and backing-store changes. With identical probes and current gameplay, the archived renderer control recorded 900 ms of main-thread tasks, 211.76 MiB of sampled allocations, 8 draws/frame and 105 texture uploads at 1080p. The paired candidate recorded 674.7 ms, 107.7 MiB, 4.9 draws/frame and 5 uploads.

### Preset checks

Rows use Chromium unless labeled WebKit.

| Graphics preset and viewport | End DPR | Mean FPS | 1% low FPS | p95 frame (ms) | Long tasks |
| ---------------------------- | ------- | -------- | ---------- | -------------- | ---------- |
| Low, 390 × 844               | 1       | 60       | 59         | 16.8           | 0          |
| Medium, 390 × 844            | 1.5     | 60       | 58.8       | 16.9           | 0          |
| High, 390 × 844              | 2       | 60       | 57.8       | 17             | 0          |
| Ultra, 1920 × 1080           | 1       | 60       | 59.2       | 16.8           | 0          |
| WebKit Low, 390 × 844        | 1       | 34.1     | 22.4       | 33             | 0 (timer)  |
| WebKit Medium, 390 × 844     | 1.5     | 32.6     | 21.1       | 36             | 0 (timer)  |

Run `pnpm profile:client --effects --timing-only` for the three viewport timings. After a build, run `pnpm exec tsx tests/performance/profile.ts --effects` for the traces. Select `--webkit` for the phone WebKit run, or `--1080p --uncapped` for the throughput run.

## Implementation

- Each eligible split cell computes its own launch vector to the cursor in the shared simulation. Pointer steering reuses its existing target. Keyboard steering carries a separate bounded cursor on the eject action. Direction-only touch input and exact-center launches use the established facing. Host, local sandbox and prediction use the same clearance, mass cost and impulse. [Shared launch geometry](packages/simulation/src/ejection.ts)
- Camera translation takes the mass-weighted center of the local cells at their rendered prediction poses each frame. Zoom retains its 130 ms easing. The Pixi ticker follows the display refresh rate. Simulation, remote playout, transmission and snapshots keep their existing clocks. [Session camera](apps/client/src/game/session.ts)
- The spatial hash fills a reusable camera query. Padding accounts for interpolation, reconciliation and label reach. The renderer tests final visual bounds and includes local predictions and displaced hazards. Nutrients share sprites, with up to 96 spare. A pool retains up to 32 offscreen organism views. Atlas art, membranes, lenses, trails, pellet diamonds and collision cues remain in the scene. [Arena renderer](apps/client/src/rendering/arena-view.ts)
- Each stable name uses one shaped text object. Changing mass uses pooled sprites from a ten-glyph sheet. Golden nutrients share the food and FX atlas. Event outlines and tracer sprites persist across frames. Membrane vertices reuse per-morphology deformation weights. The cloud groups same-style strokes, and tool casts use the arena stencil only when a visible world edge needs clipping. [Specimen labels](apps/client/src/rendering/specimen-label.ts) · [Counter-tool effects](apps/client/src/rendering/tool-effects.ts)
- Particle budgets reserve important action rings when trails would saturate the pool. The HUD samples ordinary state at 5 Hz with immediate updates for discrete changes. Each confirmed eject volley refreshes the HUD mass on its next frame. The individual pellets in a volley and duplicate predicted notices share that publication. Effects and audio consume the same deduplicated feedback events. [Feedback pool](apps/client/src/rendering/feedback.ts)
- Low, Medium, High and Ultra cap backing density at 1, 1.5, 2 and 2.5, ambient motes at 0, 15, 32 and 48, and particles at 12, 44, 80 and 112. Medium, High and Ultra update membrane geometry up to 30, 60 and 120 Hz. All presets present motion at the native rendering cadence. Adaptive resolution trials a lower density after two slow 750 ms windows. An ineffective trial restores the previous density and waits 18 seconds before retrying. High and Ultra preserve at least one backing pixel per CSS pixel when the device provides it. CSS viewport dimensions, pointer coordinates and physical collision radii stay independent of backing resolution. [Graphics presets](apps/client/src/game/preferences.ts) · [Resolution controller](apps/client/src/rendering/adaptive-resolution.ts)

## Gameplay and regression results

Two independent clients exercised the real keyboard, prediction manager and server at all five RTT targets. Linux `netem` applied random 3.3% loss and up to 16 ms of one-way jitter. Across the runs it reported 473 packet drops and 257 TCP retransmissions. At each RTT the server credited the eligible split child with exactly one opponent absorption. Each isolated sequence delivered eight expected audio cues and exactly two feeds, one fracture, one ejection, one ability start and three tool effects. [Two-browser interaction fixture](tests/performance/interaction-latency.ts)

| Target RTT (ms) | Food / growth frames | Pellet / growth frames | Hazard frames | Eject / ability / worst counter frames | Held shown / host | Largest held gap (ms) | Camera error before → after (world units) |
| --------------- | -------------------- | ---------------------- | ------------- | -------------------------------------- | ----------------- | --------------------- | ----------------------------------------- |
| 20              | 0 / 0                | 0 / 0                  | 2             | 1 / 1 / 1                              | 8 / 8             | 197                   | 25.5 → 0                                  |
| 100             | 0 / 0                | 0 / 0                  | 0             | 1 / 1 / 1                              | 7 / 7             | 185.1                 | 43 → 0.1                                  |
| 200             | 0 / 0                | 0 / 0                  | 0             | 1 / 1 / 1                              | 8 / 8             | 194.3                 | 25.2 → 0.1                                |
| 350             | 0 / 0                | 2 / 2                  | 0             | 1 / 1 / 1                              | 7 / 7             | 185.9                 | 24.7 → 0                                  |
| 500             | 0 / 0                | 1 / 1                  | 1             | 1 / 1 / 1                              | 7 / 7             | 194.1                 | 24 → 0                                    |

Positive frame counts measure time from the input or displayed contact to local feedback. Zero includes feedback already visible at contact. In two cases a predicted food pickup preceded the sampled visible contact by 19.8 and 38.3 ms. The server confirmed each pickup. The longest measured delay was two software-rendered frames for one hazard and one pellet pickup. Held samples lasted 1.17–1.18 seconds. All 37 shown launches matched the host count.

The separate ordered-link movement and manual split fixture measured the following transport values. Both observers saw zero false covers in each pursuit. During an intentional 275 ms render pause the separate prediction clock continued taking steps and discrete actions still transmitted. The largest measured braking backstep was 0.24 world unit. [Browser networking fixture](tests/performance/browser-network.ts)

| Target RTT (ms) | Measured WS RTT (ms) | Move / split shown (ms) | Snapshots/s | Mean / p95 snapshot (B) | p95 interval / jitter (ms) | Down / up (kB/s) |
| --------------- | -------------------- | ----------------------- | ----------- | ----------------------- | -------------------------- | ---------------- |
| 20              | 60                   | 0.9 / 1.8               | 19.75       | 143.69 / 222            | 81.06 / 12.03              | 2.93 / 0.64      |
| 100             | 122                  | 0.7 / 2.5               | 20.05       | 141.88 / 277            | 77.78 / 23.32              | 2.97 / 0.53      |
| 200             | 257                  | 2.2 / 1.8               | 20.1        | 148.79 / 222            | 87.86 / 30.26              | 3.11 / 0.57      |
| 350             | 704                  | 1 / 1.8                 | 20.04       | 140.13 / 277            | 84.83 / 53.01              | 2.94 / 0.5       |
| 500             | 532                  | 0.8 / 6.5               | 19.37       | 122.82 / 223            | 82.08 / 49.79              | 2.52 / 0.5       |

The authoritative collision profile repeated 64 parallel pursuits and 24 trials each of stationary, moving, split, contested, escaping and defended opponents at each of the 0, 50, 100, 150 and 250 ms rewind caps. All 320 pursuits yielded zero unsupported kills. The 720 scenario trials matched every expected result, including survival on every escape and defense. Competitive rewind defaults to 0 ms. [Absorption audit](ABSORPTION_AUDIT.md) · [Network architecture and earlier comparisons](NETWORK_OPTIMIZATION_REPORT.md)

### Repository and visual checks

The production build, strict TypeScript, lint, repository formatting, whitespace checks and all 371 Vitest cases in 30 files passed. PostgreSQL was healthy during integration testing. The final Playwright run passed 59 tests in 8.9 minutes. The desktop mouse/window-leave case is intentionally skipped in the touch project. A real browser plus an independent SDK observer verified converging desktop rays during WASD movement and the direction-only touch fallback. [Socket regression](tests/browser/multiplayer.spec.ts)

The first full pass exposed a held-eject HUD regression on both input types. The simulation had debited a second shot to 32 mass while the HUD still showed 36. Its focused regression failed before the fix and passed afterward. Each completed local volley or authoritative online receipt now schedules a single mass publication. At 1080p this allowed 38 React commits over roughly 240 rendered frames during the action burst. An offline mobile fixture was interrupted when the development server reloaded during test editing. The clean full rerun passed it.

The menu, active play, split, settings and death captures were regenerated at 1366 × 768, 1920 × 1080 and 390 × 844. Side-by-side inspection of an early software-rendered capture showed soft labels and membranes on High at a sub-native density. The final High and Ultra floors retain one backing pixel per CSS pixel on a 1× display. The final captures preserve the organism edges, independent mass labels, HUD layout, colored hazard, and the visible dust and wave cues. The browser suite also checks the tool pixels at launch and during travel in full and reduced motion. [Presentation captures](tests/browser/presentation.spec.ts) · [Effect pixel checks](tests/browser/counter-tools.spec.ts)

### Mixed-room load and event cleanup

| Human guests | Living AI at end | Measured simulation Hz | Frames/s per client | Tick p95 (ms) | Complete snapshot batch p95 (ms) | Tick overruns / connection failures |
| ------------ | ---------------- | ---------------------- | ------------------- | ------------- | -------------------------------- | ----------------------------------- |
| 10           | 30               | 29.96                  | 19.97               | 1.79          | 5.48                             | 0 / 0                               |
| 25           | 15               | 29.99                  | 19.99               | 1.83          | 9.48                             | 0 / 0                               |
| 50           | 1                | 29.96                  | 19.98               | 2.14          | 17.7                             | 0 / 0                               |

The seeded real-socket fixture ran for eight seconds per population with 6,400 food and 64 hazards. Its configured simulation and snapshot rates were 30 Hz and 20 Hz. The event lifecycle profile completed all 120 cycles and reached peaks of 64 temporary drops and 96 moving entities. It ended in the scheduled phase with zero live drops, moving event entities or participants. [Room workload](tests/performance/arena-load.ts) · [Event lifecycle fixture](tests/performance/world-events.ts)

All builds, sockets and database checks for this pass ran locally. The v11 client and server require matching wire versions.
