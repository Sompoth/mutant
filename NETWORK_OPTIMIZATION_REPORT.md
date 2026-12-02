# MUTANT.IO multiplayer synchronization

## Independent gameplay loops

This local protocol 10 stage follows the interaction prediction and absorption audit on the `interaction-prediction` worktree based on `43290e6`. The protocol 9 worktree, including the collision repairs, supplied the before measurements. Earlier releases and deployment records below are historical.

| Owner                 | Schedule and behavior                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Client render         | Pixi samples the latest presentation state and fractional owner and projectile positions on animation frames.                                                                                                                                                                                                                                                                                                       |
| Client prediction     | A monotonic timer advances shared 30 Hz movement, cooldowns, predictive contacts, projectile travel and interaction expiry. Catch-up is limited to five steps.                                                                                                                                                                                                                                                      |
| Client transmission   | Movement flushes independently every 100 ms and on steering edges. Eligible split, eject, ability, counter and purchase inputs flush inside their input handler, in sequence with earlier commands. One upcoming prediction step can be used early. Up to three additional simultaneous edges can be transmitted ahead of their individual fixed steps. The host consumes at most one new input per owner per tick. |
| Server simulation     | A dedicated 30 Hz deadline supplies elapsed time to the deterministic fixed-step simulation and services the Colyseus lifecycle clock.                                                                                                                                                                                                                                                                              |
| State synchronization | Each 20 Hz deadline samples the latest completed tick for each writable seat. Late wakes skip obsolete delivery slots. The separate 500 ms standings timer sends changed rankings, subscriber counts or a fresh seat's first standings.                                                                                                                                                                             |
| Remote presentation   | Packet arrivals, a separate playout timer and render samples share a monotonic timestamp. Repeated reads cannot advance it twice. Arrival jitter sets a 55–240 ms interpolation delay. Extrapolation is limited to 75 ms.                                                                                                                                                                                           |

A spatial hash query intersects disc bounds with each seat’s area of interest. The room filters concealed owners and their positional events before encoding. Owned cells stay in interest. Static food and hazards and settled cells are sent on entry and when changed. Re-entry restores a complete entity. Visible cosmetics are sent on change or re-entry. The per-batch tuple cache reuses the same public entity representation across eligible seats.

The wire retains full coordinate and mass precision. Food, hazards, pellets and cells use typed MessagePack rows. Owner fields and world-event state can be carried forward only from an accepted frame on the same stream. Empty event, removal, form and shield lists decode as empty for the current tick. Snapshots carry a monotonic host timestamp, simulation tick and latest applied input sequence. Reconnects and respawns receive a full baseline. Existing tabs and hosts require a matching protocol version.

Both sides bound queued inputs at 48 steps. Above 64 KiB of buffered WebSocket data, the server defers state construction and the client defers control transmission. Recovery uses the last successfully sent state. Unsent intentions older than the 1.6-second prediction window trigger a fresh connection. A socket above 1 MiB or continuously above the soft threshold for three seconds is closed. F3 distinguishes socket pressure from a gap in snapshot delivery. Neither metric infers packet loss from RTT alone.

### Local benchmark method

Two independent Chromium 159.0.8154.6 contexts ran the Pixi client with ANGLE/Vulkan SwiftShader. Browser measurements use the game WebSocket and the same move, brake, idle and split sequence. Mean and p95 payloads count serialized Colyseus messages. Browser throughput is decimal kB/s and excludes transport headers. The room load harness measures aggregate socket I/O in KiB/s. Each before/after pair uses the same scenario on the Windows host.

The ordered shaper introduces reproducible jitter and recovery stalls. A separate run uses a local Linux TCP relay and `tc netem` with 3.3% configured packet loss. The kernel counts dropped packets and TCP retransmissions. TCP can deliver multiple snapshots together after recovery, so an observed delivery rate or an individual gap can differ from the 20 Hz send target.

The seeded dense interest fixture had 6,496 entities and 50 overlapping subscriber views. The largest initial view contained 730 bodies and the average complete baseline was 19,435 bytes. Across 300 stationary passes, repeated body rows fell from 15,000 to zero. The quiet encoded gameplay delta was 24 bytes before the room added its timestamp and counters. Across identical moving bodies, all 50 encoded frames fell from 202,895 to 191,682 bytes (486,896 bytes with object encoding). The p95 time to construct 50 quiet interest views went from 7.36 to 10.72 ms on these runs. This timing excludes serialization and socket writes.

### Ordered jitter and interaction regression

| Target RTT (ms) | Ping (ms) | First motion / visible split (ms) | Mean snapshot before → after (B) | Download before → after (kB/s) | Arrival gap p95 (ms) | Ordered stalls |
| --------------- | --------- | --------------------------------- | -------------------------------- | ------------------------------ | -------------------- | -------------- |
| 20              | 39        | 2.9 / 3.2                         | 314.06 → 144.38                  | 7.08 → 3.09                    | 84.13                | 15             |
| 100             | 123       | 1.4 / 5.9                         | 325.75 → 136.98                  | 3.58 → 2.87                    | 88.7                 | 17             |
| 200             | 231       | 3 / 3.7                           | 310.69 → 132.15                  | 5.97 → 2.74                    | 88.48                | 19             |
| 350             | 425       | 4.8 / 5.9                         | 314.64 → 129.43                  | 6.66 → 2.72                    | 84.94                | 25             |
| 500             | 538       | 2.4 / 4.7                         | 313.44 → 122.05                  | 6.82 → 2.54                    | 82.61                | 29             |

All five cases reached the authoritative stop position, split and merged on both clients, consumed food and an opponent, and respawned. Both screens stayed outside the absorption threshold in every matched parallel-pursuit sample. During a separate 275 ms pause in rendering, all four discrete inputs reached the native WebSocket in their originating event handler. Prediction issued nine control steps at every RTT, and the remote clock advanced in all five cases. Each host recorded exactly one split, ejection, ability activation and counter activation.

The interaction profile also ran both guests at all five settings. Food, pellet pickup, provisional growth and hazard fracture appeared in the contact frame. Ejection, abilities, counter-tools and first held ejection appeared on the next rendered frame. All 37 held-eject previews matched a host pellet. An intermediate build moved a free pellet back 1.96 world units when another action consumed an owner prediction step early. Projectile rendering now samples the fixed-step fraction independently of the owner’s early action. In the ordered workload the final maximum backward travel was zero on both screens. Each split-child scenario produced one authoritative absorption. [Interaction harness](tests/performance/interaction-latency.ts) · [Absorption policy and fairness fixtures](ABSORPTION_AUDIT.md)

### Measured TCP packet loss

| Target / measured RTT (ms) | Snapshot mean / p95 (B) | Download / upload (kB/s) | Received Hz | Jitter p95 (ms) | Arrival gap p95 / max (ms) | Kernel drops / retransmits |
| -------------------------- | ----------------------- | ------------------------ | ----------- | --------------- | -------------------------- | -------------------------- |
| 20 / 69                    | 141.02 / 222            | 3.06 / 0.64              | 19.92       | 25.66           | 91.37 / 110.66             | 43 / 29                    |
| 100 / 152                  | 136.57 / 222            | 2.97 / 0.59              | 20.05       | 28.15           | 133.64 / 146.75            | 38 / 27                    |
| 200 / 244                  | 138.93 / 222            | 2.91 / 0.56              | 19.96       | 34.29           | 99.9 / 218.64              | 36 / 23                    |
| 350 / 364                  | 127.86 / 223            | 2.78 / 0.54              | 19.92       | 34.43           | 83.12 / 270.83             | 39 / 21                    |
| 500 / 590                  | 136.64 / 223            | 2.95 / 0.51              | 20.04       | 52.18           | 133.2 / 360.42             | 64 / 29                    |

The paired runs below compare the same input sequence before and after this stage. The application ping is one completed WebSocket round trip. Jitter is the p95 of the client’s smoothed absolute difference between arrival and host-send gaps. The before runs at 100 and 350 ms recorded respectively 29 and 44 kernel drops, 16 and 20 TCP retransmissions, and p95 arrival gaps of 99.07 and 106.99 ms. Loss timing varies between runs.

| Target RTT (ms) | Mean snapshot (B) | Snapshot p95 (B) | Download (kB/s) | Upload (kB/s) | Split key to socket (ms) | Split key to first draw (ms) |
| --------------- | ----------------- | ---------------- | --------------- | ------------- | ------------------------ | ---------------------------- |
| 100             | 313.94 → 136.57   | 378 → 222        | 6.39 → 2.97     | 0.49 → 0.59   | 19 → 2.2                 | 19.5 → 2.9                   |
| 350             | 318.38 → 127.86   | 379 → 223        | 6.56 → 2.78     | 0.45 → 0.54   | 3.1 → 1.7                | 3.2 → 2.1                    |

Download fell by 54% and 58% at these two settings. Immediate controls increased upstream traffic by 0.10 and 0.09 kB/s. At 100 ms the measured p95 arrival gap grew to 133.64 ms. The snapshot rates in the table are delivered averages and include TCP recovery. All five cases settled at the host stop with zero backward travel or unsupported absorption in the matched chase. The paused-render probes sent four actions in at most 1.8 ms each and the host applied each once. [Two-browser workload](tests/performance/browser-network.ts) · [Kernel loss fixture](tests/performance/netem-link.ts)

The full interaction profile used the same kernel relay in a separate two-browser run. Frame counts measure local feedback from contact or input. Zero means the contact and feedback appeared in the same sampled frame.

| Target RTT (ms) | Food / growth (frames) | Hazard fracture (frames) | Pellet / growth (frames) | Held ejections shown / confirmed | Kernel drops / retransmits |
| --------------- | ---------------------- | ------------------------ | ------------------------ | -------------------------------- | -------------------------- |
| 20              | 0 / 0                  | 0                        | 0 / 0                    | 8 / 8                            | 100 / 55                   |
| 100             | 1 / 1                  | 2                        | 0 / 0                    | 8 / 8                            | 93 / 56                    |
| 200             | 0 / 0                  | 0                        | 0 / 0                    | 8 / 8                            | 119 / 75                   |
| 350             | 0 / 0                  | 2                        | 0 / 0                    | 7 / 7                            | 104 / 63                   |
| 500             | 0 / 0                  | 2                        | 0 / 0                    | 8 / 8                            | 136 / 79                   |

Across all five RTTs, single ejection, first held ejection, ability activation and each of the three counter activations appeared on the first rendered frame. The owner saw zero backward pellet travel. The observer’s largest reversal was 0.1 world unit. The host confirmed all 39 held-eject previews and one split-child absorption in each run. Each run also recorded eight audible interaction cues.

### Socket pressure and recovery

Two real SDK guests shared a room. While one socket reported more than 64 KiB buffered, its frames stopped and the other guest received an interest update. Draining the socket delivered the pending change. A separate excursion over 1 MiB and a sustained excursion over 64 KiB for three seconds each closed only the slow connection. Both cases recovered the same owner and visible food on a fresh stream. Client tests exercised the 48-input bound, ordering, stale-input age, hard and sustained pressure, and ordered recovery after pressure interrupted a multi-packet flush. [Room tests](apps/server/test/network-sync.test.ts) · [Client loop tests](apps/client/src/network/client-loops.test.ts)

The independent SDK jitter fixture at 30, 80, 150 and 250 ms RTT also finished each run with zero settled position error, zero stale hidden bodies and a successful reconnect. The local interaction and collision profilers preserve server ownership of effects, kills, rewards and defenses.

### Room load

Node 20.18.0, Windows 11 build 26200, Intel Core i7-13700, 16 logical CPUs, 31.7 GiB RAM. Real SDK clients and the server shared one process on loopback. Each of three rooms ran for eight measured seconds with seed 1701. The room included 6,400 food, 64 hazards and its regular bot population. Movement, actions, active cells and subscriber overlap vary with join and delivery timing.

| Human guests | Simulation Hz | Received frames/s per guest | Tick work p95 (ms) | Complete snapshot batch p95 (ms) | Room outbound (KiB/s) | Overruns / failed connections |
| ------------ | ------------- | --------------------------- | ------------------ | -------------------------------- | --------------------- | ----------------------------- |
| 10           | 29.97 → 29.96 | 19.98 → 19.97               | 1.34 → 1.92        | 5.61 → 5.17                      | 897.07 → 899.35       | 0 / 0                         |
| 25           | 29.99 → 30    | 20.12 → 20                  | 1.2 → 1.52         | 8.56 → 8.69                      | 2064.88 → 1550.42     | 0 / 0                         |
| 50           | 29.94 → 29.99 | 19.96 → 19.99               | 1.81 → 1.54        | 19.41 → 14.64                    | 5044.53 → 4007.79     | 0 / 0                         |

The final rooms delivered 19.97–20.00 frames/s per guest and 29.96–30.00 simulation ticks/s. The 50-guest room used 21% less outbound traffic. The 10-guest run used 0.25% more. The 25-guest p95 batch cost was 0.13 ms higher and the 50-guest cost was 4.77 ms lower. Both before and after recorded zero tick overruns and zero connection failures. Another deadline-paced candidate run delivered 19.84–20.09 frames/s and measured 25.24 ms p95 batch work at 50 guests. The range illustrates the variation in short live-room runs.

A preliminary independent repeating timer delivered only 16.98–17.10 frames/s on this host. Scheduling against monotonic deadlines restored the 20 Hz target without changing the simulation rate. Both deadlines run on the room’s JavaScript thread and can still be delayed by a long callback.

### Reproducing the local measurements

Use the checked-in lockfile and start the local PostgreSQL fixture with `pnpm db:up`. The kernel fixture uses the local relay image built from the repository’s Dockerfile. The workload commands below run from the workspace root. The interest fixture reports the maximum visible view and counts resting bodies. Run the room load separately from the browser workloads.

```sh
pnpm profile:interest
pnpm profile:absorption
pnpm profile:interactions 20 100 200 350 500
pnpm profile:latency 20 100 200 350 500
docker build -t mutant-local-netem -f tests/performance/Dockerfile.netem tests/performance
pnpm exec tsx tests/performance/browser-network.ts --netem 20 100 200 350 500
pnpm profile:interactions 20 100 200 350 500 --netem
pnpm load:arena --seconds=8
```

### Regression results

Vitest passed 360 tests in 30 files, including duplicate actions, replay of acknowledged inputs, privacy, collision guards, repeated ejection, changed standings and cosmetics, and recovery from both slow-socket thresholds. The absorption profile recorded zero unsupported kills in 320 parallel pursuits and the expected results in all 720 stationary, moving, split, contested, escape and defense trials. The competitive rewind default is 0 ms. The seeded bot workload and 120 world-event lifecycle cycles also completed. All temporary drops, moving food and participants were cleared at the end of the event workload.

The first full Playwright pass exposed a race in the offline second-life fixture. Its trace showed one second of spawn protection when the test began its approach and it passed through the dummy. The fixture now waits for the visible shield to expire. The corrected case passed separately on desktop and touch Chromium. The subsequent full Playwright run passed 57 cases in 9.6 minutes. Its desktop-mouse-only case was intentionally skipped on mobile. The suite captured menu, gameplay and death at 1366×768, 1920×1080 and 390×844. Repository formatting, lint, strict typechecking and the production build passed. This stage was exercised entirely locally.

## Production baseline

December 1, 2026. The comparison uses the game from production release `03814ab` (commit `622d735` adds its deployment report) and the protocol 8 candidate. The production host is the existing Hetzner CPX21 in US East.

The follow-up measured ejected pellet travel and hazard impacts with two browsers under packet loss. [Projectile prediction results](INTERACTION_PREDICTION_REPORT.md#ejected-pellet-travel-and-hazard-pushes)

The operator measured ICMP RTT of 333–379 ms, averaging 354 ms, with one lost reply in 30. At the time of that measurement the server used 4.94% CPU and 79.3 MiB RAM, the host had 3.0 GiB available, CPU idle was 91–99%, and steal and I/O wait were both zero. These measurements give little reason to attribute the observed delay to VPS capacity.

One guest on the original public release sent twelve application pings over the game WSS connection. RTT was 341.6 ms minimum, 430.7 ms median and 854.1 ms maximum. Across 233 inter-snapshot intervals the median was 33.4 ms, p95 was 79.0 ms and the maximum was 784.2 ms. This is a short sample from one route. ICMP and WebSocket probes measure different things. A slow WebSocket sample also includes ordered delivery, scheduling, serialization and processing at both endpoints.

## Findings and changes

| Finding                                                                                                                                                                                                                     | Implementation                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Crossing the canvas boundary cleared the mouse target. Focusing a form control called the same stop handler as ending a life.                                                                                               | Keep the last mouse aim over controls and outside the visible window. Process keyboard releases and touch lift explicitly. End steering on actual page hiding, disconnect or leaving play.                                                                                                                                                                                                                                                                            |
| Owned cells already predicted most ordinary movement. Rendering interpolated a tick behind the predicted pose, a held command could be simulated twice during reconciliation, and a split waited for the server round trip. | Use shared fixed-step movement and a fractional render forecast. The host acknowledges sequenced controls, reports how many matching held steps it simulated across a delivery gap, and validates every action. Replay outstanding inputs once. Rejected or outdated frames cannot replace newer poses. Predicted child cells exist only in the display group. The host supplies confirmed topology and inventory.                                                    |
| Remote presentation had a short fixed buffer and insufficient protection against a burst or gap.                                                                                                                            | Interpolate on the server simulation timeline. Compare differences in local arrival times with differences in server send times to estimate jitter without synchronizing the clocks. Adapt within 55–240 ms, cap extrapolation at 75 ms, and ease small corrections over 90 ms. Rebase large relocations. Removals clear buffered poses, including on consumption, stealth and death.                                                                                 |
| Each simulated step sent a separate control. Per-seat snapshots repeated whole owner records and resting remote cells.                                                                                                      | Send discrete actions and direction changes promptly, batch up to three logical ticks, omit duplicate steering inside a batch, and suppress fully settled idle. Keep rate limits per logical command and at most one new movement step per authoritative tick. Send the entire owner on baseline and changed fields thereafter. Retain spatial visibility filtering, stationary-food/hazard suppression and compact moving-food deltas. Re-entry sends a full entity. |
| A slow socket could accumulate obsolete game frames.                                                                                                                                                                        | Check WebSocket buffered bytes before constructing a delta. Above 64 KiB, defer snapshots and standings while keeping the last successful baseline and bounded event queue. Above 1 MiB, close the slow connection and use normal reconnect/baseline recovery. Queued input and prediction history are bounded.                                                                                                                                                       |
| A single in-flight ping could miss late replies. Transport behavior was hard to distinguish from frame drops.                                                                                                               | Correlate multiple nonce-based WebSocket pings. F3, or the ping button on touch, shows measured frame duration/FPS, RTT, interarrival jitter, server tick frequency/work, snapshot frequency and gap, payload bytes and bandwidth, unacknowledged inputs, reconciliation error, playout delay/underruns, and both socket queues and skipped snapshots. Bandwidth counts Colyseus WebSocket payloads and excludes TCP/TLS overhead.                                    |

A reliable WebSocket cannot deliver later bytes ahead of a lost TCP segment. Snapshot bursts after a gap are consistent with head-of-line blocking. Identifying individual retransmissions on the public path would require packet-level observations. Input prediction changes when motion becomes visible. Server-authoritative collision results, purchases, ability effects, deaths and rewards still take network time. No transport or routing change was made to the VPS.

## Controlled browser comparison

Two independent Chromium browser contexts connect through the real SDK and render the Pixi arena. The shaper covers both directions of the arena connection. It applies half the target RTT per direction, seeded jitter up to ±min(16 ms, 12% of RTT), and one recovery delay for every 32 modeled 1,460-byte segments. Recovery blocks subsequent bytes on the same stream for at least 35 ms or one target RTT. These stalls emulate ordered TCP recovery. The separate Linux netem test drops actual packets.

The harness times keyboard-event capture to the first changed position used for rendering and to the first visible split child. The timings end at application rendering, before monitor scanout. The stop metric is the maximum distance behind the furthest displayed position between key release and the next action. The settled error is measured against the host position before the split. Bandwidth and input rate cover the same move, brake, rest and split sequence. The reported WS RTT is the latest completed application ping in that interval and may exceed the shaping target.

Each session checks first movement, braking, the second browser’s remote movement and split/merge topology, food, dash, cell contact, opponent absorption, death and respawn. The fixture sets starting mass and positions and shortens the merge cooldown to make all seven conditions repeatable. Ordinary play resolves the outcomes. The separate browser regression exercises the full natural merge timer.

Both builds completed all seven scenarios. Values in each pair are original → candidate. These are individual runs and frame alignment affects single-event timings.

| Target RTT (ms) | First motion (ms) | First split (ms) | Backward travel on brake (units) | Largest remote frame step (units) | Control messages/s | Downstream kB/s |
| --------------: | ----------------: | ---------------: | -------------------------------: | --------------------------------: | -----------------: | --------------: |
|              20 |           1.1 → 3 |      212.4 → 1.2 |                            0 → 0 |                        6.6 → 10.1 |         30.2 → 7.6 |     14.17 → 6.7 |
|              50 |         1.1 → 3.5 |      273.7 → 2.8 |                            0 → 0 |                         6.6 → 7.2 |         30.2 → 6.2 |    13.93 → 5.76 |
|             100 |          23 → 1.9 |      291.6 → 1.2 |                            0 → 0 |                         6.6 → 7.2 |         30.2 → 7.2 |    13.95 → 6.53 |
|             150 |        16.2 → 1.6 |        396.4 → 2 |                            0 → 0 |                         6.6 → 7.2 |           30 → 6.8 |     13.9 → 6.38 |
|             250 |         1.3 → 1.2 |      628.8 → 1.8 |                            0 → 0 |                        6.6 → 10.7 |           30 → 6.6 |    14.05 → 6.61 |
|             350 |        20.6 → 1.2 |      834.2 → 1.8 |                            0 → 0 |                        25.2 → 7.2 |         30.1 → 6.5 |    14.06 → 6.42 |
|             500 |           2.1 → 1 |        973.2 → 7 |                         34.3 → 0 |                        36.9 → 7.2 |         29.6 → 6.7 |    14.12 → 6.02 |

At the 350 ms setting, mean snapshot payload fell from 685 to 311 bytes and its p95 from 757 to 378 bytes. Client upstream fell from 1.79 to 0.41 kB/s. Both builds settled at the authoritative stop position for all seven settings. At 500 ms the original displayed 34.3 units of backward travel during braking and the candidate displayed zero. At 20 ms the largest remote per-frame step was 10.1 units on the candidate and 6.6 on the original. These frame-step maxima include browser scheduling.

| Target RTT (ms) | Application RTT sample, old → new (ms) | Snapshot Hz, old → new | Longest gap, old → new (ms) | Pending inputs, peak, old → new | Candidate buffer p95 (ms) | Candidate underruns |
| --------------: | -------------------------------------: | ---------------------: | --------------------------: | ------------------------------: | ------------------------: | ------------------: |
|              20 |                                71 → 81 |            20.3 → 20.4 |                   124 → 110 |                           7 → 5 |                       103 |                   0 |
|              50 |                                62 → 85 |                20 → 18 |                    93 → 116 |                           9 → 8 |                       107 |                   0 |
|             100 |                              130 → 113 |              20 → 20.1 |                   164 → 175 |                          13 → 9 |                       134 |                   2 |
|             150 |                              268 → 202 |              20 → 19.6 |                   218 → 205 |                         17 → 10 |                       152 |                   2 |
|             250 |                              458 → 286 |            20.1 → 20.3 |                   317 → 324 |                         25 → 13 |                       178 |                   2 |
|             350 |                              420 → 395 |            20.2 → 19.9 |                   422 → 432 |                         33 → 17 |                       206 |                   1 |
|             500 |                              690 → 558 |              20.5 → 19 |                   662 → 603 |                         48 → 21 |                       219 |                   1 |

In the 350 ms candidate run, arrival jitter p95 was 51.5 ms, sampled client socket queue peaked at 81 bytes and sampled server queue was zero. The gap still reached 432 ms. The adaptive buffer reported one underrun. The room samples its queue once per second and can miss shorter spikes. Simulation prediction history holds 48 steps (about 1.6 seconds at 30 Hz). A longer interruption can exhaust local prediction, and extrapolation intentionally stops after its 75 ms budget.

### Actual packet loss

A second pass routed both browsers through an isolated Docker Desktop TCP relay. Linux `tc netem` applied half the target RTT, jitter and 3.3% random egress packet loss. The queue discipline counted real drops. `TcpRetransSegs` counted retransmissions on the relay’s TCP endpoints. Each peer maintains its own retransmission counter. An uncongested setup was used for admission. The numbers below cover the shaped part of the test. Every candidate row completed the full two-player scenario, with zero final stop error and zero observed backward travel after release.

| RTT setting (ms) | Measured WS RTT (ms) | First motion (ms) | First split (ms) | Longest snapshot gap (ms) | Dropped packets | Relay retransmissions |
| ---------------: | -------------------: | ----------------: | ---------------: | ------------------------: | --------------: | --------------------: |
|               20 |                   50 |               1.5 |             27.4 |                        93 |              15 |                    10 |
|               50 |                  103 |               2.7 |              2.1 |                       225 |              11 |                     8 |
|              100 |                  107 |               0.9 |              6.6 |                       184 |              31 |                    17 |
|              150 |                  166 |               2.3 |              1.2 |                       196 |              30 |                    17 |
|              250 |                  287 |               1.1 |             21.3 |                       270 |              22 |                    13 |
|              350 |                  386 |                 1 |             25.3 |                       258 |              24 |                    11 |
|              500 |                  564 |               1.3 |             22.1 |                       378 |              32 |                    15 |

At 350 and 500 ms the original release took 775.9 and 984.8 ms to display a split during separate kernel-loss runs. Those runs had 52 and 51 dropped packets. A separate 350 ms candidate run observed 45 drops, 28 retransmissions, 461 ms WebSocket RTT and a 754 ms snapshot gap. The first movement and split appeared in 5.5 and 37.1 ms in that run. Different random loss locations, scheduling and frame alignment change the exact values. No physical RTT reduction is established.

### Room workload and regression coverage

A separate 15-second loopback workload used 25 SDK guests, 15 AI and 6,400 food entities on a Windows i7-13700 workstation. Both runs had zero connection failures and zero simulation ticks over the 33.3 ms budget. Tick p95 was 4.36 → 4.55 ms, snapshot-batch p95 was 55.40 → 36.25 ms, and outbound socket traffic was 2,917 → 2,652 KiB/s. Mean tick frequency was 29.78 → 30.05 Hz. This workload sends 30 single controls per second per guest to stress the server. The separate browser comparison measures the actual browser’s input batching. AI and entity counts during play vary, and these workstation numbers do not establish the VPS’s maximum capacity.

With 50 seat views over a fixed populated area, the candidate’s resting views emitted 15,000 bodies across 300 construction passes versus 782,992 on the original. Both processed 6,496 world entities. One subsequent moving update across all subscribers encoded to 202,895 bytes on the candidate and 216,696 bytes on the original. The additional SDK regression covered 30, 80, 150 and 250 ms plus jitter. All four restored the same guest on reconnect, reached zero settled position error, and removed hidden actors. Server-confirmed tool feedback arrived in 154–340 ms across those runs.

The production workspace build, formatting, lint and strict type checking passed. The release source passed 192 Vitest cases. One subsequent test exercises per-seat backpressure using real SDK sockets and a controlled buffered-byte reading. A healthy observer received a new entity while the slow seat was deferred, the slow seat received it after recovery, and exceeding the hard limit closed only that seat. The full suite including this test passed 193/193 across 25 files both with four workers and using the standard `pnpm test` command (10.86 s). An earlier unrestricted parallel run timed out in a five-second socket fixture while the browser suite was running. Isolated browser fixtures cover all four abilities, in-play purchasing, charge exhaustion and cooldown preservation.

The final desktop and mobile Chromium suite passed 55 tests in 11.5 minutes. The remaining case exercises desktop mouse/window-leave behavior and is deliberately skipped on touch. The suite covered natural split/merge timing, both local and online ability purchases, steering across controls, release while an input has focus, secure authority boundaries, remote opponents, and the full-viewport presentation. The first run exposed two assertions that expected the old focus/hover stop behavior and an unstable capture fixture. The updated assertions exercise deliberate braking, and the capture fixture sets the approach heading explicitly.

## Arena rules and in-play purchases

A cell can absorb another when its mass is at least 1.25 times the individual target’s mass and center distance is at most `attackerRadius − 0.35 × targetRadius`. At 125 versus 100 mass this is approximately 36.9 world units. Spawn protection, phase and defensive ability rules still apply. Combined group mass only affects this contest through the mass of each individual cell.

Open **Ability shop** during play. The first purchase equips the pack. **Refill** buys another bundle even while the ability is active or cooling down. A player can stock an unlocked alternative during an active cast, then equip it afterward. Peak mass unlocks each tier. The purchase charges current mass proportionally across living cells and preserves at least 10 total mass. Rapid Dash costs 12 mass for 3 uses, Energy Shield 20 for 2, Spiky Carapace 28 for 2, and Stealth 36 for 1. Charges remain private to the owner, last for that life and survive reconnect. **E** cycles stocked packs and **Q** uses the equipped ability.

## Reproduction

From the repository root with the locked dependencies and Chromium installed:

```sh
pnpm db:up
pnpm test
pnpm test:e2e
pnpm profile:latency
docker build -t mutant-local-netem -f tests/performance/Dockerfile.netem tests/performance
pnpm exec tsx tests/performance/browser-network.ts --netem 350
pnpm profile:interest
pnpm load:arena --counts=25 --seconds=15
```

For a matched baseline, use an isolated checkout of `622d735`, copy the three browser-network harness files into its `tests/performance` directory, install the frozen lockfile, build the workspace packages, and run `pnpm exec tsx tests/performance/browser-network.ts` there. The harness instruments the browser session at test time through the local Vite server. The release contains no browser QA hook. The optional netem mode uses a loopback-published Docker Desktop relay with a private network namespace. Results are written to `.tools/network-matrix.json` and `.tools/network-netem.json`.

## Release and remaining work

Candidate `0598e00ddadcb92e0299b7f6db2baea22bff5a54` uses protocol 8. The rollback tag `rollback/network-sync-v7` points to `03814ab5a0735e46eccc89495022384f871677b5`. Its on-host bundle under `/opt/mutant-io/releases` passed all five SHA-256 checks, and both running image labels matched the release at preflight. The synchronization change has no database migration. Protocol 7 and 8 require matching client and server versions, so activate the two images together. Existing tabs must reload after activation and a game-process restart ends in-memory matches. The previous release’s activation script restores both images with the same persistent database and volumes. [Deployment runbook](docs/deployment.md)

The candidate archive contains Linux AMD64 server and Caddy images tagged with the full source revision. The exported archive is 108,466,176 bytes. All five manifest entries and both OCI revision labels were independently checked. The loopback production Compose stack started healthy, with only Caddy ports published. Two independent HTTPS Chromium contexts (1366×768 desktop and 390×844 touch, Chromium 159.0.8154.6) verified WSS private admission, rejection of an incorrect room password, split and the diagnostics UI, followed by sandbox death and respawn. Both pages completed without JavaScript errors. The SDK smoke test verified distinct secure guest sessions, reconnect and a server-confirmed Reveal Dust cast at 30.05 ticks/s and 19.97 frames/s. A separate private WSS life ate 59 nutrients, earned peak mass 150.94, bought Rapid Dash, spent a use, and refilled to five uses during the existing cooldown in 27 seconds.

An image rollback was also exercised on the loopback stack. Reverting both images to `03814ab` restored protocol 7 play, and switching both back to `0598e00` restored protocol 8. Two guests and reconnect passed on both sides against the same PostgreSQL volume. In a separate candidate persistence test a guest earned 17 coins, spent 8, equipped Tidal Ink and retained its 9-coin wallet, 48 XP and cosmetic through PostgreSQL and game-process restarts. During the simulated database outage, health returned 200 while readiness and the account API returned 503.

The owner approved public deployment, including the possibility of active players. The final preflight before transfer showed zero connected humans. The prior server stopped once for the switch. A fresh PostgreSQL dump and pending-receipt archive both passed verification in `/opt/mutant-io/backups/20261201T181253Z-SdTvza`. Activation completed at **10:13:05 a.m. Pacific on December 1, 2026**. PostgreSQL continued running on its existing volume. Caddy and the server now report `0598e00` and healthy status. External requests verified trusted TLS 1.3, 200 for the application, health and readiness, HTTP 308 to HTTPS, www 301 to the canonical host preserving path/query, and 404 for public operational metrics. The database and backend have no host port mappings.

The same guest profile read identically before and after activation, including 199 food, three public lives, 73 XP, a 15-coin balance and the equipped Tidal Ink skin. The new live application-ping sample was 344.7 ms minimum, 355.9 ms median and 841.1 ms maximum across twelve replies. In 229 snapshot gaps the median was 34.1 ms, p95 76.5 ms and maximum 503.8 ms. Compare with 430.7 ms median application RTT and a 784.2 ms maximum gap before deployment. Separate short samples over the Internet do not isolate a physical network change.

Two independent production guests joined the same public WSS room, confirmed Reveal Dust and reconnected to the same owner. Over 10.24 s they measured 30.27 authoritative ticks/s and 20.01 snapshots/s. In a password-protected room, separate desktop and touch Chromium clients verified that the observer saw the other player's directional movement and transition to two cells. Both opened the live diagnostics and the desktop player opened the in-play Ability shop. They also exercised sandbox death and respawn from the deployed client. Two secure browser sockets were recorded and the completed run reported zero uncaught page errors. Renderer readiness on this route took 9.91 s on desktop and 14.63 s on emulated mobile. A first browser invocation produced screenshots but returned without a usable success record. The repeated run included explicit observer motion and topology assertions. The captures are under `.tools/stage10/playmutant.io` on the verification workstation.

A separate live private player ate 63 nutrients, reached peak mass 150.95, bought Rapid Dash, spent one use and refilled to five uses. The host preserved the original cooldown. The check took 68 seconds and used only normal inputs and visible entities.

With two connected public guests and 23 living bots, server telemetry showed 94.7 MiB process RSS, 1.156 ms p95 simulation work and 1.191 ms p95 snapshot-batch work. One Docker sample showed 4.51% game-server CPU and 3,102 MiB available host memory. All three containers were healthy and reported zero OOM kills. The 25-guest stress comparison ran on the workstation. The existing hosting plan, DNS and host firewall were preserved.

Collect longer sessions from multiple player routes and report application RTT, action confirmation time and buffer underruns together. Repeat the render measurements on physical phones and record frame-time percentiles, especially during a delivery burst. Packet capture at both ends of a consenting test connection would distinguish retransmission delays from browser scheduling in the longest gaps. The present results support keeping the existing VPS.
