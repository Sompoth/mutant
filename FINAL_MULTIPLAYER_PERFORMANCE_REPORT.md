# MUTANT.IO final multiplayer responsiveness verification

Local verification on December 2, 2026 used two independent browser guests in the same authoritative room. The reference is the completed protocol 11 gameplay, collision, network and rendering checkpoint `1a874ac4ca339f3e0536fc9978fdf7f9b369d5bb`. The runtime and verification candidate is `332c9013e7df14547826426fef310b9075e8a354`. It keeps protocol 11, with a 30 Hz simulation and a 20 Hz snapshot deadline. Deployment and public runtime verification require owner approval.

## What changed

| Finding                                                                                                                                                                     | Repair and verification                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F3 had no visible entity count. The replicated world includes off-camera bodies.                                                                                            | Pixi publishes the count of submitted food, pellets, cells and hazards after visibility and camera culling. It includes drawn predictions and excludes labels, particles and merge afterimages. The existing HUD subscription samples the count. A browser test adds one visible and one distant food item and checks the change.                                                                                          |
| Unavailable socket, jitter, skipped-frame and correction samples could appear as zero. Snapshot-driven rate windows also froze during delivery gaps.                        | F3 uses a dash for missing samples and preserves measured zeros. Elapsed browser time drives accepted snapshots/s and WebSocket payload bytes/s through a silent interval. A new socket starts a new meter.                                                                                                                                                                                                                |
| The input counter omitted immediately transmitted actions waiting for their next prediction step. The interpolation delay label suggested a measured queue depth.           | The input count includes queued future steps that the host has yet to acknowledge. F3 labels the adaptive interpolation target and separately counts actual playout underruns.                                                                                                                                                                                                                                             |
| Earlier absorption failures had two causes. Owner prediction and rival interpolation could show a false overlap, and an endpoint-only search could miss eligible crossings. | The previous stages aligned common motion for close rivals and added swept authoritative contact with individual mass, guard and lifecycle checks. The competitive rewind setting is zero. The final matrix repeats the contested pickup and split-child kill over real sockets. [Collision audit](ABSORPTION_AUDIT.md)                                                                                                    |
| Earlier ejection, contact, ability and counter feedback waited for a network round trip. Split cells could eject parallel pellets.                                          | The retained shared predictor uses bounded pending actions and provisional mass. Each eligible cell aims at the cursor. The host confirms costs and outcomes. The render, prediction, input, server and playout clocks retain their independent schedules. [Interaction stage](INTERACTION_PREDICTION_REPORT.md) · [Networking stage](NETWORK_OPTIMIZATION_REPORT.md) · [Rendering stage](RENDERING_PERFORMANCE_REPORT.md) |

F3 and its touch button are optional in multiplayer. Frame time uses elapsed Pixi frame intervals. RTT uses an application ping/pong on the gameplay WebSocket. Jitter compares arrival and monotonic host send intervals. The host measures its completed tick rate and the mean work per tick. Correction is the largest matched owner-cell displacement during the latest reconciliation. The socket queue reads the native buffered byte count. The server alone grants mass, kills and defensive effects. [Client meter](apps/client/src/network/connection-metrics.ts) · [Session](apps/client/src/network/online-session.ts) · [Room timing](apps/server/src/arena-room.ts)

## Two browsers under impairment

The six specified RTTs are configured round trips. A local Linux `tc netem` TCP proxy applied half the target delay on each direction, with jitter of `min(16 ms, 0.12 × target RTT)` and 3.3% random packet loss at the proxy egress. Each guest had its own Chromium context, socket, input stream, prediction history and seat. The server placed the initial fixtures. The guests used the regular controls. The interaction runs used Chromium 159.0.8154.6 with ANGLE SwiftShader. The capacity runs below used full Chromium with hardware acceleration. [Impairment fixture](tests/performance/netem-link.ts) · [Interaction probe](tests/performance/interaction-latency.ts) · [Lifecycle probe](tests/performance/final-lifecycle.ts)

The following cells show **reference → candidate** for the same render-loop probe. Both builds already included gameplay prediction. Each row is one two-guest scenario per build. Loss and OS scheduling varied between samples. Part of the reference interaction run overlapped a separate probe smoke test and workspace checks. Use the paired values as observations of responsiveness.

| Target RTT (ms) | Food disappearance (ms) | Hazard split (ms) | First ejection (ms) | Ability start (ms) | Held shots shown / accepted, candidate |
| --------------- | ----------------------- | ----------------- | ------------------- | ------------------ | -------------------------------------- |
| 20              | 0.0 → -80.7             | 0.0 → 0.0         | 3.3 → 2.4           | 3.8 → 1.1          | 8 / 8                                  |
| 50              | -27.4 → 0.0             | 0.0 → 24.1        | 5.3 → 3.4           | 4.5 → 1.4          | 7 / 7                                  |
| 100             | 0.0 → -42.5             | 0.0 → 44.8        | 9.5 → 5.6           | 5.5 → 6.7          | 8 / 8                                  |
| 200             | -52.0 → 0.0             | 0.0 → 0.0         | 12.3 → 2.8          | 7.0 → 3.1          | 8 / 8                                  |
| 350             | 0.0 → -48.1             | -67.7 → 0.0       | 2.8 → 9.5           | 2.6 → 1.8          | 8 / 8                                  |
| 500             | 0.0 → 0.0               | 0.0 → 0.0         | 5.1 → 9.6           | 2.2 → 8.2          | 7 / 7                                  |

The same reference and candidate probe also sampled the first render callback that had observed the host result. These confirmation times are in milliseconds.

| Target RTT (ms) | Food confirmation | Fracture confirmation | Ejection confirmation | Ability confirmation |
| --------------- | ----------------- | --------------------- | --------------------- | -------------------- |
| 20              | 118.1 → 169.4     | 125.4 → 127.0         | 100.1 → 77.2          | 143.0 → 138.1        |
| 50              | 199.8 → 100.7     | 140.7 → 139.5         | 192.5 → 150.7         | 166.2 → 135.9        |
| 100             | 260.7 → 187.0     | 272.3 → 272.0         | 186.5 → 193.5         | 244.8 → 212.0        |
| 200             | 359.6 → 333.2     | 875.9 → 471.9         | 494.0 → 316.8         | 345.0 → 333.8        |
| 350             | 475.5 → 492.8     | 441.3 → 428.4         | 457.0 → 731.4         | 428.0 → 499.9        |
| 500             | 837.9 → 677.7     | 661.5 → 610.3         | 669.6 → 679.4         | 635.3 → 648.5        |

Local feedback and authority are separate measurements. An input uses the browser input timestamp. A pickup or fracture uses the first frame at the contact threshold. Zero means the cue was already present on that sampled frame. A negative value means the prediction preceded the sampled geometric contact. Each browser uses a monotonic clock for both its draw callback and its accepted host receipt. The victim's attack-to-death measurement aligns the two browser time origins on this workstation. These measurements end in the browser and exclude monitor scanout and input-device latency.

**Candidate local feedback / authority confirmation, in milliseconds.** Movement uses guest A during the contested approach. Manual split, fracture, ejection and ability draw times use the post-culling Pixi callback. Food and pellet growth use the first draw-state sample with provisional mass.

| RTT (ms) | Movement    | Food growth   | Pellet growth | Manual split | Hazard split | Ejection    | Ability     |
| -------- | ----------- | ------------- | ------------- | ------------ | ------------ | ----------- | ----------- |
| 20       | 0.6 / 150.3 | -80.7 / 169.1 | -22.7 / 128.9 | 1.9 / 100.2  | 1.8 / 126.7  | 2.5 / 76.7  | 6.8 / 137.9 |
| 50       | 1.6 / 195.7 | 0.0 / 100.4   | 0.0 / 221.1   | 2.0 / 123.2  | 25.8 / 139.2 | 3.6 / 149.8 | 2.5 / 135.6 |
| 100      | 1.2 / 293.7 | -42.5 / 186.7 | -32.3 / 192.2 | 1.7 / 135.4  | 47.0 / 271.6 | 5.8 / 193.0 | 8.3 / 211.4 |
| 200      | 0.7 / 304.2 | 0.0 / 332.9   | 0.0 / 310.8   | 2.4 / 267.8  | 1.9 / 471.6  | 3.1 / 316.3 | 4.8 / 333.5 |
| 350      | 0.7 / 529.2 | -48.1 / 492.2 | -61.5 / 470.0 | 3.2 / 426.6  | 4.3 / 426.5  | 9.9 / 726.8 | 7.8 / 498.5 |
| 500      | 0.6 / 641.6 | 0.0 / 651.6   | 0.0 / 591.0   | 3.6 / 597.0  | 10.9 / 609.9 | 9.8 / 678.8 | 9.4 / 643.1 |

For counters the second value is the first render sample that observed confirmation. All 18 activations appeared on the first scheduled feedback frame and produced one cue each. Kernel counters cover the entire candidate interaction run at that RTT.

| RTT (ms) | Disruptor   | Reveal Dust | Repulse Wave | Kernel drops / TCP retransmissions |
| -------- | ----------- | ----------- | ------------ | ---------------------------------- |
| 20       | 2.4 / 151.9 | 1.3 / 118.3 | 1.0 / 124.7  | 114 / 63                           |
| 50       | 1.9 / 143.6 | 5.6 / 159.9 | 0.9 / 125.7  | 109 / 66                           |
| 100      | 1.7 / 152.4 | 1.2 / 225.6 | 0.9 / 261.6  | 140 / 89                           |
| 200      | 3.4 / 291.6 | 7.3 / 319.2 | 5.3 / 356.1  | 136 / 75                           |
| 350      | 9.9 / 640.5 | 9.0 / 528.2 | 2.7 / 428.7  | 166 / 100                          |
| 500      | 7.3 / 776.8 | 9.7 / 731.8 | 7.3 / 667.9  | 186 / 78                           |

The merge fixture brings the cells together with their merge time elapsed. Its clock starts immediately before placement. The ordinary browser regression also waits for the natural merge. Absorption and death are timed from the attacker's manual split. Respawn starts at the victim's **Play again** click. Reconnect starts immediately before cutting only the victim's established server socket and ends at the fresh baseline and the first restored draw. Both guests check the room, owner and new-life cell identities. Braking measures the first draw or host sample below 85% of pre-release speed. Settling measures the drawn position within half a world unit of the final host position on consecutive samples.

**Candidate local draw / authority confirmation, in milliseconds.**

| RTT (ms) | Brake onset, A | Settled stop, A | Enemy absorbed, A | Death panel, B | Merge         | Respawn         | Reconnect       |
| -------- | -------------- | --------------- | ----------------- | -------------- | ------------- | --------------- | --------------- |
| 20       | 25.5 / 136.6   | 349.3 / 266.1   | 101.4 / 100.2     | 110.8 / 98.0   | 90.7 / 87.1   | 87.9 / 77.2     | 808.0 / 798.6   |
| 50       | 40.9 / 208.8   | 238.4 / 295.2   | 124.0 / 123.2     | 128.5 / 117.5  | 90.3 / 88.3   | 154.6 / 133.9   | 1142.1 / 1126.1 |
| 100      | 31.1 / 321.0   | 299.7 / 429.3   | 136.1 / 135.4     | 166.0 / 147.1  | 142.2 / 139.8 | 220.6 / 210.9   | 2985.6 / 2971.7 |
| 200      | 36.9 / 351.2   | 354.1 / 447.7   | 268.8 / 267.8     | 295.2 / 280.0  | 200.8 / 199.1 | 271.9 / 261.3   | 3879.8 / 3858.8 |
| 350      | 36.2 / 582.7   | 206.0 / 904.3   | 427.3 / 426.6     | 681.9 / 652.8  | 237.3 / 231.1 | 540.1 / 525.7   | 3817.1 / 3803.2 |
| 500      | 30.3 / 944.4   | 1308.4 / 989.4  | 597.7 / 597.0     | 646.5 / 614.0  | 373.0 / 371.8 | 1021.7 / 1004.7 | 4374.7 / 4357.3 |

All six reconnects restored the reserved cell and owner in 0.81–4.37 s. A preliminary concurrent 50 ms smoke run took 10.77 s to draw the restored seat. At 500 ms target RTT, the two clients began braking in 29.9–30.3 ms. Their final draw positions took 1.07–1.31 s to reach the settled host positions. After release, the host must receive the brake input and the client can still be easing a reconciliation offset with its 90 ms decay constant. The victim saw the death panel 11.0–32.5 ms after receiving the authoritative death across the six profiles.

## Transport and reconciliation

A separate two-browser movement and pursuit run measured actual application RTT, payloads and arrival intervals on the WebSocket. **Reference → candidate** values use the same small two-guest scene. The jitter statistic samples F3’s smoothed arrival deviation during movement. The network byte rates count Colyseus payloads.

| Target RTT (ms) | Observed WS RTT (ms) | Arrival jitter p95 (ms) | Snapshots/s   | Mean payload (B) | Arrival gap p95 (ms) | RX / TX kB/s, candidate |
| --------------- | -------------------- | ----------------------- | ------------- | ---------------- | -------------------- | ----------------------- |
| 20              | 35 → 53              | 17.8 → 21.5             | 20.07 → 20.09 | 142.1 → 144.6    | 81.3 → 113.6         | 3.15 / 0.63             |
| 50              | 85 → 94              | 11.4 → 19.0             | 20.30 → 19.83 | 144.4 → 140.8    | 88.0 → 131.5         | 2.96 / 0.58             |
| 100             | 122 → 127            | 23.4 → 29.9             | 19.31 → 19.81 | 138.0 → 139.6    | 125.4 → 124.2        | 2.92 / 0.66             |
| 200             | 249 → 255            | 32.3 → 29.5             | 19.72 → 19.93 | 134.1 → 138.6    | 88.5 → 85.8          | 3 / 0.56                |
| 350             | 389 → 357            | 56.1 → 49.2             | 19.97 → 20.11 | 141.1 → 138.9    | 89.2 → 85.3          | 3.03 / 0.54             |
| 500             | 651 → 555            | 54.0 → 41.7             | 18.91 → 19.90 | 131.2 → 133.8    | 162.3 → 138.8        | 2.89 / 0.53             |

The second table pairs reference and candidate first movement and split presentation. The remaining columns are candidate observations. Socket queue maxima and correction p95 use sampled telemetry. A sampled zero can coexist with a brief measurable correction outside that window.

| RTT (ms) | First motion (ms) | First split (ms) | Pending input max | Correction p95 (units) | Underruns | Largest arrival gap (ms) | Largest observed client / server queue (B) |
| -------- | ----------------- | ---------------- | ----------------- | ---------------------- | --------- | ------------------------ | ------------------------------------------ |
| 20       | 4.9 → 3.3         | 1.9 → 5.0        | 6                 | 0                      | 1         | 130.65                   | 0 / 0                                      |
| 50       | 4.2 → 1.0         | 8.0 → 10.0       | 6                 | 0                      | 1         | 164.8                    | 0 / 0                                      |
| 100      | 0.7 → 1.2         | 2.0 → 6.8        | 9                 | 0                      | 1         | 170.47                   | 0 / 0                                      |
| 200      | 2.1 → 0.8         | 7.1 → 6.8        | 13                | 0                      | 2         | 193.47                   | 68 / 0                                     |
| 350      | 0.7 → 0.8         | 6.8 → 6.7        | 21                | 0                      | 0         | 282.17                   | 0 / 0                                      |
| 500      | 0.9 → 7.4         | 2.9 → 8.8        | 30                | 0                      | 1         | 389.53                   | 0 / 0                                      |

Across 422 drawn pursuit samples aligned to their authoritative ticks, neither browser showed a false eligible overlap. Both builds settled at zero braking error in the isolated movement scenario. All four discrete actions reached the host once per profile when rendering was deliberately paused. The fixed-step predictor advanced 9–10 times and the remote playout clock also advanced during those pauses. [Transport fixture](tests/performance/browser-network.ts)

## Prediction integrity and competitive outcomes

- Across **11,317** accepted owner snapshots matched to the same host tick, the largest measured owned-mass discrepancy was **0**. The maximum absolute world mass-ledger residual over all measured simulation ticks was 2.84e-13 mass units. The ledger includes fixture adjustments, spawning, spending, decay, expiry and departures.
- In six contested-food runs both clients steered for the same item. The host awarded it to one player each time. Both received its removal. Across all 12 browser histories, there were zero duplicate IDs within accepted body rows, zero duplicate drawn owner cell IDs, zero unsettled predictions or inputs at the end, and zero final position or provisional mass error. These are finite runtime observations.
- Across the six fractures the largest displacement of the camera from the rendered mass-weighted owner group was 0.2 world units.
- The split child absorbed its opponent once in every profile. The victim disappeared on the host, respawned with a new cell ID and retained that new cell when reconnecting. The real-socket regression suite also submits a client-authored consumption claim and checks that only a later eligible host contact awards the kill. [Authority regression](apps/server/test/lag-compensation.test.ts)
- The host charged all **46** held-ejection launches shown by the sender. The longest interval between local launches was 211.3 ms. The six programs scheduled all 48 isolated Web Audio cues exactly once.
- Food and pellet feedback appeared by the sampled local contact in all six runs. Hazard splitting took at most two rendered frames. The three counter-tools, ability and first held shot each responded in one feedback frame. A 44.8 ms two-frame hazard response occurred under software rendering at 100 ms target RTT. Local frame count and local elapsed time describe different parts of the experience.

The deterministic fairness rerun compared 0, 50, 100, 150 and 250 ms rewind caps. It recorded **0 unsupported kills in 320 pursuits**. At every cap, the expected hunter won all 24 stationary, moving, split and contested trials per scenario. Escaping and defended targets each survived all 24 trials, giving **720 scenario outcomes** in total. A separate three-client socket regression swaps the 20 ms and 500 ms attackers. [Fairness workload](tests/performance/absorption.ts)

## Local capacity and rendering

A fresh dedicated Node 20.18.0 server process hosted each 15-second loopback sample on Windows 10.0.26200, Intel Core i7-13700, 31.7 GiB RAM. Each seeded public world began with 6,400 food and 64 hazards. Ordinary room AI and its retirement schedule remained active. At one seat the driver used one real browser. At higher counts it used two separate browser contexts and enough independent SDK sockets to reach the stated occupancy. Each occupied a seat in the same room. Browser movement, split and eject and SDK steering, split, eject, casts and respawns went through ordinary inputs. Both reference and candidate rendered the compiled client with F3 open at 1440 × 900. [Capacity driver](tests/performance/final-capacity.ts) · [Isolated host](tests/performance/capacity-host.ts)

**Reference → candidate.** CPU is process CPU time divided by elapsed time, with 100% equal to one fully occupied logical core. RSS and heap are end-of-window samples. Tick work and complete snapshot-batch work are timed separately. Event-loop delay uses the Node histogram at requested 1 ms resolution and includes Windows timer scheduling.

| Clients | CPU (% of one core) | RSS (MiB)       | Heap used (MiB) | Tick Hz       | Tick p95 (ms) | Snapshot batch p95 (ms) | Event-loop delay p95 (ms) |
| ------- | ------------------- | --------------- | --------------- | ------------- | ------------- | ----------------------- | ------------------------- |
| 1       | 14.52 → 13.27       | 104.93 → 104.48 | 26.90 → 23.11   | 30.00 → 30.06 | 2.46 → 2.53   | 1.48 → 1.53             | 16.18 → 16.04             |
| 2       | 19.70 → 8.70        | 107.00 → 98.05  | 23.25 → 23.48   | 30.01 → 29.96 | 2.64 → 2.73   | 2.71 → 2.59             | 16.16 → 16.02             |
| 10      | 21.98 → 17.86       | 101.12 → 102.11 | 26.10 → 27.29   | 30.00 → 30.05 | 2.57 → 2.20   | 6.59 → 6.83             | 15.90 → 15.97             |
| 25      | 31.27 → 25.24       | 119.87 → 107.11 | 23.37 → 26.64   | 29.98 → 30.04 | 2.27 → 2.30   | 11.75 → 11.34           | 16.06 → 15.90             |
| 50      | 41.99 → 44.00       | 160.21 → 161.00 | 81.39 → 43.44   | 29.93 → 30.09 | 2.83 → 3.03   | 21.23 → 19.91           | 17.29 → 19.51             |

Every connected seat received snapshots. Inbound and outbound are decimal kB/s from the host’s TCP socket byte counters for the entire room. Per-seat delivery counts actual received messages. The number of entities and AI at the end can vary with join timing.

| Clients | All-seat mean delivery (Hz) | Room in (kB/s) | Room out (kB/s)   | End entities | End owners including AI | Candidate loop max (ms) |
| ------- | --------------------------- | -------------- | ----------------- | ------------ | ----------------------- | ----------------------- |
| 1       | 20.04 → 19.97               | 0.19 → 0.32    | 14.12 → 19.66     | 6522 → 6520  | 40 → 40                 | 20.53                   |
| 2       | 19.98 → 19.99               | 0.88 → 0.92    | 30.22 → 33.92     | 6525 → 6524  | 40 → 40                 | 19.55                   |
| 10      | 20.04 → 20.01               | 8.12 → 8.83    | 260.00 → 273.43   | 6566 → 6570  | 40 → 40                 | 23.46                   |
| 25      | 20.01 → 20.01               | 21.78 → 22.08  | 751.13 → 854.00   | 6660 → 6684  | 40 → 40                 | 28.67                   |
| 50      | 19.62 → 20.03               | 44.14 → 44.45  | 2090.10 → 2431.67 | 6846 → 6852  | 53 → 53                 | 39.12                   |

¹ For two browsers, each column gives the slower measurement or longer duration. Long-task counts sum the browsers. FPS uses actual Pixi frame intervals. The 1% low is the reciprocal of the mean of the slowest 1% of intervals. Chromium reported the NVIDIA GeForce GTX 1050 through ANGLE Direct3D 11.

| Clients | Rendered browsers | Average FPS¹  | 1% low FPS¹   | Frame p95 (ms)¹ | Longest frame (ms) | Long tasks ≥50 ms |
| ------- | ----------------- | ------------- | ------------- | --------------- | ------------------ | ----------------- |
| 1       | 1                 | 60.00 → 60.00 | 54.95 → 53.76 | 17.10 → 17.20   | 22.30 → 22.50      | 0 → 0             |
| 2       | 2                 | 60.00 → 60.00 | 52.03 → 54.38 | 17.20 → 17.10   | 23.40 → 19.40      | 0 → 0             |
| 10      | 2                 | 60.00 → 60.00 | 54.64 → 56.27 | 17.10 → 17.10   | 21.00 → 19.10      | 0 → 0             |
| 25      | 2                 | 60.00 → 60.00 | 56.02 → 56.47 | 17.10 → 17.10   | 18.90 → 19.20      | 0 → 0             |
| 50      | 2                 | 59.94 → 60.00 | 43.46 → 55.19 | 17.30 → 17.20   | 38.20 → 19.50      | 0 → 0             |

The candidate had zero tick overruns in all five windows. At 50 clients, complete batch p95 fell from 21.23 to 19.91 ms, while outbound increased from 2090.1 to 2431.67 kB/s. Short, live AI workloads vary with visibility and movement. These windows establish the tested local capacity. The VPS needs its own measurements.

One actual 50-seat F3 sample showed 60 FPS, 16.7 ms frame time, 1 ms WebSocket RTT, 0.4 ms jitter, 29.8 server ticks/s, 1.53 ms tick work and 19.7 arriving snapshots/s. It showed 88.7/0.9 kB/s in/out, two pending inputs, zero pending interactions, 0.0 world units of correction, zero underruns, zero buffered socket bytes and 28 visible entities. Its prediction counters showed nine confirmed and one rejected.

A separate **60.04-second, 50-client** candidate run delivered **20.00 snapshots/s to every seat**. The server completed 1,802 ticks at 30.01 Hz with zero overruns. Tick p95 was 2.68 ms, batch p95 12.24 ms and event-loop delay p95 15.84 ms. It used 26.44% of one core, ended at 141.92 MiB RSS and transferred 44.31 kB/s in and 2,353.56 kB/s out. Both browsers averaged 60.00 FPS. Their 1% lows were 56.29 and 56.60 FPS, frame p95s were 17.0 and 17.1 ms, and both recorded zero long tasks. The room ended with 50 owners and 6,955 entities.

## Remaining limitations

- The impaired profiles include one scripted run per build per RTT and random TCP retransmissions. At 500 ms configured RTT, the candidate movement sample measured a 555 ms application round trip and a 389.53 ms maximum snapshot arrival gap. The largest observed lead of food disappearance over the sampled drawn contact was 80.7 ms. The prediction uses the fixed-step cell pose while the probe checks the presented pose. Predicted feedback can continue through a delivery gap. Enemy absorption, death and respawn await host decisions.
- The capacity process ran on the workstation with one room. Up to two guests rendered concurrently on the same GTX 1050. The other seats used independent SDK sockets. The seeded room used the normal game server without a durable progression adapter during load measurement. The database-backed regression suite exercises progression separately. VPS capacity remains a production measurement.
- The browser suite covers desktop and touch viewports. Physical mobile hardware was unavailable. The previous WebKit iPhone 13 profile measured 37.4 FPS with a 32 ms p95 frame interval on Windows. The 60 FPS figure applies to the desktop adapter. [Rendering report](RENDERING_PERFORMANCE_REPORT.md)

## Regression and release gate

The candidate passed workspace lint, strict TypeScript checking and the production build. Vitest passed **372/372** across 30 files, including deterministic rules, PostgreSQL integration, two- and three-client socket authority, visibility, lifecycle and reconciliation. Playwright passed **59** desktop/touch cases in **10.0 minutes**. Its one intentional skip covers a mouse-only test on the touch project. Both viewport projects exercised the public F3 toggle and count, remote movement, absorption, merge, death, respawn, reconnect and split-cell cursor or touch-heading ejection.

An early Vitest run concurrent with benchmarks and compilation had six timing-sensitive failures. The complete isolated run passed without changing those tests. The first capacity collector failed to serialize a helper into Playwright. Moving aggregation to the Node driver and retaining raw browser samples fixed the collector. The capacity tables use the successful reruns.

The locally exported server and edge images both report Linux/amd64 and OCI revision `332c9013e7df14547826426fef310b9075e8a354`. All five release manifest entries passed independent SHA-256 verification, including the 103.5 MiB image archive.

An isolated loopback HTTPS rehearsal ran the packaged Linux images with Caddy, a fresh PostgreSQL database and secure cookies. Two independent guest identities confirmed a counter cast and recovered the reserved owner over WSS. The SDK measured 30.02 ticks/s and 19.95 snapshots/s. Separate desktop and touch Chromium guests joined the same private room, observed each other's movement and split, read all fourteen required F3 fields and finished with zero page errors. The packaged browser check also exercised sandbox death and respawn. Its headless HUD samples during capture read 27 and 31 FPS, 39 and 31 ms RTT, 20.0 and 20.2 snapshots/s, and 21 and 25 visible entities respectively. The hardware-rendered frame distributions are recorded in the capacity table. The smoke check runs against workstation loopback. Public verification is pending deployment approval.

All six standard verification commands passed, including `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` and `pnpm test:e2e`. The full matrix, fairness rerun, 15-second paired loads, 60-second peak load and packaged HTTPS rehearsal supplement those gates.

The live marker read over the existing SSH alias `mutant-server` was `43290e639417e3c42c9fb87064a2988b6b745108` (protocol 9). The local tag `rollback/final-multiplayer-v9` points to that revision. On the server, SHA-256 verification passed for the retained image archive, Compose file, activation script, backup script and environment example. The candidate has the same database migrations and progression adapter. The production environment explicitly sets 25 guests per room. The active environment file has no lag-compensation override, so the candidate Compose default is 0 ms.

An approved cutover uses the existing Hetzner host and hostname. Take the private database and pending-receipt backup, activate the checksummed revision, then verify public readiness, secure WebSockets, two independent browsers, reconnect and actual F3 readings. Activation restarts the game process and ends current matches. The prior release's retained `activate.sh` restores its images and Compose definition. Recheck readiness and guest join/reconnect after rollback. [Deployment and backup procedure](docs/deployment.md) · [Production browser check](tests/deployment/browser.ts)

## Reproducing the local measurements

These commands run at the workspace root with dependencies, Playwright browsers and the local netem image installed.

```sh
pnpm db:up
pnpm profile:final 20 50 100 200 350 500
pnpm profile:latency 20 50 100 200 350 500 --netem
pnpm load:multiplayer --counts=1,2,10,25,50 --seconds=15
```

The comparison used the reference client source for the browser probe and its existing production bundle for capacity. To repeat against a reference checkout, set the test-only variables `PROFILE_CLIENT_ROOT` to its client root, `PROFILE_CLIENT_DIST` to its compiled client, `PROFILE_HOST_ROOT` to its server root and `PROFILE_LABEL` to a distinct output name. The candidate uses the current workspace by default. Local JSON outputs retain individual samples and panels under `.tools`.
