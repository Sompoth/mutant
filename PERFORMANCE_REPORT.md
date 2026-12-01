# Stage 9 performance and usability report

**50 simultaneous human SDK guests met the 25 ms p95 simulation target in the measured arena.** At 50 guests the room processed 29.70 ticks/s and published 21.03 snapshots/s per client over a 25-second sample. The 100-guest stretch completed with all guests connected, but snapshot batches took 371.60 ms at p95 and delivery fell to 2.88 snapshots/s. An isolated repeat improved to 13.24 snapshots/s, still below the 20 Hz target. Keep 100 seats out of deployment. The 50-seat sample also used substantial bandwidth and nearly the entire 50 ms snapshot interval at p95. Public capacity requires a deployment-specific test.

## Environment and reproduction

Windows 10.0.26200, Intel Core i7-13700, 16 logical processors visible to Node, 31.7 GiB RAM, Node 20.18.0, pnpm 10.30.3. Browser runs used Chromium 159.0.8154.6 and NVIDIA GeForce GTX 1050 through ANGLE/D3D11. Phone measurements use a touch viewport on the desktop GPU. The workloads run locally on a development machine shared with other verification processes. Results include scheduler variance.

```sh
pnpm install --frozen-lockfile
pnpm db:up
pnpm load:arena '--counts=10,25,50,100' --seconds=25 --event=golden-rain
pnpm soak:arena
pnpm profile:interest
pnpm profile:network
pnpm profile:client --event=golden-rain
pnpm profile:client --event=golden-rain --timing-only
pnpm profile:client --low
pnpm profile:bots
pnpm profile:events
```

## Room processing and traffic

Each count uses an ephemeral room and independent Colyseus SDK guests on real loopback sockets. The arena uses seed 1701, 6,400 ordinary food, 64 hazards, normal bots filling toward 40 participants and Golden Rain at measurement start. Every third guest receives fixture mass sufficient to exercise purchases. Guests then submit ordinary steering, split, eject, purchase, ability and tool inputs. Confirmed actions at 50 guests included 2,091 feeds, 246 splits, 181 merges, 59 cell consumptions, 13 ability starts and 376 counter-tool casts. Newly joined guests cluster near established players. Counts above the default cap apply only to the benchmark room.

| Guests | Bot seats at start/end | Ticks/s | Tick p50 / p95 / p99 / max (ms) | Ticks over 33.33 ms | Snapshot batch p95 (ms) | Snapshots/s/guest |
| -----: | ---------------------: | ------: | ------------------------------- | ------------------: | ----------------------: | ----------------: |
|     10 |                  30/30 |   30.03 | 1.54 / 4.23 / 10.01 / 19.86     |                   0 |                   18.51 |             20.03 |
|     25 |                  15/15 |   29.91 | 1.38 / 4.24 / 14.69 / 33.63     |                   1 |                   35.63 |             20.27 |
|     50 |                    0/0 |   29.70 | 2.43 / 6.11 / 9.95 / 20.91      |                   0 |                   48.64 |             21.03 |
|    100 |                    2/1 |   14.17 | 8.44 / 29.34 / 42.20 / 132.21   |                  11 |                  371.60 |              2.88 |

| Guests | Inputs/s | In / out (KiB/s) | Process CPU (cores) | Loop delay p95 (ms) | RSS start → end (MiB) | End heap (MiB) |
| -----: | -------: | ---------------- | ------------------: | ------------------: | --------------------- | -------------: |
|     10 |      300 | 26 / 961         |                0.32 |               35.88 | 146.4 → 138.6         |           33.6 |
|     25 |      741 | 65 / 3949        |                0.41 |               47.68 | 183.8 → 194.2         |           44.1 |
|     50 |     1475 | 127 / 14644      |                0.98 |               70.84 | 231.5 → 252.7         |          138.7 |
|    100 |     1400 | 124 / 4099       |                0.76 |              577.24 | 264.1 → 276.3         |          109.3 |

All four samples had zero unexpected disconnects. CPU, loop delay and memory include the server and every SDK client in the same Node process. TCP byte totals cover all guests. Simulation timing excludes snapshot generation. Snapshot timing includes visibility, serialization, enqueueing to sockets and any standings work due that batch. Interval catch-up and sample boundaries can put measured delivery slightly above 20 Hz. Sending fewer frames under saturation also lowers measured outbound throughput.

**Isolated stretch repeat.** After the browser suite and other benchmarks finished, 100 guests ran alone for 25.08 seconds. The simulation held 29.87 Hz, with 6.49 ms p95 tick processing and zero tick overruns. Snapshot batches took 54.95 ms at p95. Guests received 13.24 snapshots/s and aggregate outbound traffic reached 29,381 KiB/s. All 100 stayed connected. Snapshot distribution and available bandwidth still limit this crowded case.

## Snapshot improvements

The first crowded run exposed fan-out as a limiting cost. At 50 guests it delivered 6.24 snapshots/s under competing local workloads. The final seeded run delivered 21.03. The populations and scheduler load differed, so the paired packet-size measurement below gives the cleaner comparison.

- Subscribers now collect spatial candidates directly into alternating interest maps. Simulation collision queries retain their deterministic ID order. A stationary hazard is transmitted on entry, when moving, when it stops and on a fresh baseline.
- The server packs frequently repeated cell fields into a lossless tuple after applying the recipient's visibility rules. Recipients using the same underlying cell share its encoded row within one snapshot batch. A 50-subscriber paired test encoded identical visible states with the actual Colyseus serializer. The object form consumed **484,996 bytes** and the tuple form consumed **214,796 bytes**, a **55.7% reduction** for this fixture.
- In the clustered interest fixture, 250 complete batches after 50 warm-ups took 17.80 ms median and 42.18 ms p95. The initial implementation measured 34.35 ms median and 79.97 ms p95 under other concurrent work. These times cover visibility and frame construction. [Interest benchmark](tests/performance/interest.ts)

### Counter-tool inventory

The three private charge counts added 38 bytes per subscriber in the 50-subscriber fixture. One batch measured 486,896 bytes with object cells and 216,696 with tuple cells. Over 250 batches, frame construction took 4.93 ms median and 7.66 ms p95. [Interest benchmark](tests/performance/interest.ts)

With refills enabled, 25 loopback SDK guests and 15 bot seats ran for 15.01 seconds on seed 1701. The host advanced at 29.91 ticks/s, with 1.11 ms p95 simulation time and 9.64 ms p95 snapshot batches. Guests received 20.05 frames/s each, and all 25 stayed connected. [Room workload](tests/performance/arena-load.ts)

## Browser rendering and allocation

Each sample follows movement for approximately four seconds after the renderer starts. Online high runs use one independent game client, no bots, active Golden Rain and a wave cast. Local low runs use the full seeded sandbox with practice dummies. Desktop DPR is 1. The 390 × 844 viewport uses device DPR 2 and the preset's renderer cap. “Resident” counts the local world or received replica. “Drawn” is peak admitted food/pellets and organism views, including the render margin.

| Scene       | Viewport    | Resident / drawn | Renderer FPS | Browser p95 frame (ms) | Draw calls/frame | Live / pooled particles, peak | GPU draw p95 (ms) |
| ----------- | ----------- | ---------------: | -----------: | ---------------------: | ---------------: | ----------------------------: | ----------------: |
| Online high | 1366 × 768  |         394 / 76 |         57.8 |                   22.3 |              4.7 |                           5/6 |             0.067 |
| Online high | 1920 × 1080 |        394 / 104 |         58.2 |                   19.3 |              5.1 |                           5/5 |             0.159 |
| Online high | 390 × 844   |         396 / 84 |         56.5 |                   22.7 |              4.4 |                           5/6 |             0.076 |
| Local low   | 1366 × 768  |       6516 / 114 |         59.5 |                   16.9 |              1.0 |                         12/12 |              0.08 |
| Local low   | 1920 × 1080 |       6516 / 162 |         58.5 |                   18.8 |              1.0 |                         12/12 |             0.144 |
| Local low   | 390 × 844   |       6516 / 126 |         57.2 |                   20.2 |              1.0 |                         12/12 |             0.094 |

| Scene       | Viewport    | Texture estimate (MiB) | React commits | Sampled allocations (MiB) | End heap (MiB) | GC events / total ms | Socket decode + dispatch p95 (ms) |
| ----------- | ----------- | ---------------------: | ------------: | ------------------------: | -------------: | -------------------: | --------------------------------: |
| Online high | 1366 × 768  |                   9.08 |            21 |                     102.8 |           12.3 |            26 / 55.6 |                               1.1 |
| Online high | 1920 × 1080 |                   9.09 |            20 |                     113.8 |             11 |            28 / 31.8 |                               0.7 |
| Online high | 390 × 844   |                   9.14 |            21 |                      90.3 |           12.2 |            27 / 48.3 |                               0.9 |
| Local low   | 1366 × 768  |                   9.09 |            20 |                      23.9 |           14.5 |                7 / 7 |                                 — |
| Local low   | 1920 × 1080 |                   9.09 |            21 |                      29.0 |           16.8 |              7 / 8.1 |                                 — |
| Local low   | 390 × 844   |                   9.09 |            20 |                      23.9 |           11.7 |             8 / 19.1 |                                 — |

An additional eight-second active-event run with WebGL hooks, heap sampling and tracing disabled measured **59.0 / 57.9 / 57.8 renderer FPS** at 1366 × 768, 1920 × 1080 and 390 × 844. Corresponding browser p95 frame intervals were **17.0 / 21.9 / 22.4 ms**. The pre-change high-quality offline field measured 60.0 FPS and 16.8 ms p95 at all three viewports for four seconds. These are different scenes. After the competing suites finished, the same active-event scene measured **59.9 / 60.0 / 60.0 renderer FPS** over eight seconds per viewport, with **16.8 ms p95** at all three sizes. The same desktop GPU powered each viewport.

The probe counts WebGL draw calls and base-level 2D texture allocations as RGBA8 equivalents. Driver copies, mipmaps, depth buffers and swap-chain memory are outside the estimate. Ten compile/link calls took at most 0.4 ms of measured CPU dispatch per viewport. Timer queries sampled individual GPU draws, 10–12 online and two in each low-quality sample. React’s commit hook recorded about five updates per second. Heap allocation sampling and GC tracing add instrumentation overhead. Network measurements time the browser's entire WebSocket callback, including decode and application. Instrumented high-preset desktop samples approached the 60 Hz target and showed occasional longer frames. No physical phone or thermal endurance measurement was available.

## Network quality

Two SDK peers share a real loopback room. A deterministic ordered delivery queue inserts half of each stated **round-trip delay** in each direction with independent ±20% jitter. The moving peer runs the production prediction and reconciliation code. It steers, casts Repulse Wave, releases steering and receives its confirmation. The other peer enters stealth. Its fixture then leaves interest while hidden. The connection is interrupted and rejoined using the SDK token and a fresh baseline. The injected delay is at application delivery; reconnect uses the real loopback transport after the scripted interruption.

| Simulated RTT | Confirmed tool latency (ms) | Server travel after release (world units) | Maximum raw correction (units) | Largest smoothing step (units) |
| ------------: | --------------------------: | ----------------------------------------: | -----------------------------: | -----------------------------: |
|         30 ms |                      172.21 |                                     30.91 |                           7.83 |                           2.81 |
|         80 ms |                      241.18 |                                     38.75 |                           7.83 |                           2.81 |
|        150 ms |                      312.71 |                                     54.42 |                           7.83 |                           3.55 |
|        250 ms |                      351.15 |                                     62.26 |                           7.83 |                           2.81 |

All four trajectories finished with zero displayed position error at rest, zero stale entities after authoritative removal, preserved seat identity and empty prediction history on reconnect. Immediate displayed jumps across snapshot application were zero in these trajectories. Release distance includes network transit, tick alignment and normal braking. Each latency is one scripted trajectory. Lossy production links and long mobile radio handovers still require field testing. [Network workload](tests/performance/network-quality.ts)

## Soak and lifecycle

A five-minute workload alternates interrupted/reconnected SDK seats with permanent departure/replacement and continues authentic movement, purchases, tools and respawns. It samples post-GC heap, entity count and owner count every 15 seconds. The independent event lifecycle workload exercised 120 cycles, ended with zero temporary drops, moving-event records and participant entries, and recorded 6.01 MiB of post-GC heap at its last checkpoint. The final protocol ran for **300.03 seconds** with 25 guests and 15 bot seats, ten successful reconnections, nine permanent guest replacements and zero unexpected disconnects. The arena recorded 108 deaths, 995 splits, 935 merges, 93 ability activations and 2,489 tool casts.

| Elapsed (s) | Post-GC heap (MiB) | Entities | Owners |
| ----------: | -----------------: | -------: | -----: |
|       15.70 |              22.71 |    7,035 |     40 |
|       61.64 |              21.93 |    6,831 |     41 |
|      154.85 |              21.67 |    6,922 |     41 |
|      232.39 |              21.52 |    6,893 |     40 |
|      300.03 |              21.87 |    6,822 |     40 |

At the end the room contained 6,400 food, 64 hazards, 278 pellets and 80 cells. Bot retirement follows normal gameplay and some checkpoints briefly counted 41 owners. Process RSS went from 200.11 to 151.34 MiB. The sampled heap showed no sustained upward trend after warm-up. This five-minute window does not establish endurance over hours.

During churn, 8,890 ticks averaged 29.63 Hz. Tick p50/p95/p99 were 6.66/23.02/36.29 ms, with 117 ticks over budget and a 140.04 ms maximum. Snapshot batch p95 was 45.44 ms and clients received 18.75 snapshots/s. The event loop p95 was 87.29 ms. The process used 0.70 CPU cores and 63.80/2,357.02 KiB/s inbound/outbound, including the forced checkpoint collections and all clients.

## Usability and scope

Desktop and touch Chromium exercise the three shortcuts or tap targets, independent cooldowns, viewport fit and the existing ability shop. The tool row has its own space above the action buttons. Disruption reports a confirmed hit, dust outlines revealed Phantoms and the owner sees “Stealth revealed.” Settings contains a touch-accessible description for each tool. The existing menu, settings, ability choice, death and progression tests cover focus, replay, claimable missions and returning to the arena. Representative screenshot sizes are 1366 × 768, 1920 × 1080 and 390 × 844.

The performance gate applies to this local POC workload. Regional latency, the cost of independent network hosts, long-running authenticated database throughput and physical mobile hardware remain deployment and playtest checks. [Balance measurements](BALANCE_LOG.md) · [Security findings](SECURITY_REVIEW.md)

## Verified build

This stage starts from `55b1bd9`. The commit that introduced this report identifies the tested implementation. Run `git log -1 --diff-filter=A --format=%h -- PERFORMANCE_REPORT.md` to resolve it.

- `pnpm install --frozen-lockfile`, formatting, lint, strict type checking and the production build passed.
- `pnpm test` passed 154 tests in 22 files, including independent subscribers observing shield and spike disruption, knockback and the temporary stealth reveal.
- `pnpm test:e2e` passed all 46 Chromium browser tests across desktop and touch projects. The completed run took 10.1 minutes.
- Both Docker image targets built. A temporary nginx container served the production asset over HTTP and omitted a benign query marker from its access log. The development site and its proxied health endpoint also returned HTTP 200.
