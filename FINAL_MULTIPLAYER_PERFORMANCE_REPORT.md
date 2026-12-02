# MUTANT.IO final multiplayer responsiveness verification

Local verification on December 2, 2026 used two independent browser guests in the same authoritative room. The reference is the completed protocol 11 gameplay, collision, network and rendering checkpoint `1a874ac4ca339f3e0536fc9978fdf7f9b369d5bb`. After owner approval, revision `332c9013e7df14547826426fef310b9075e8a354` went live on the existing Hetzner server on December 2. The deployed game uses protocol 11, a 30 Hz simulation and a 20 Hz snapshot deadline. On the public service, two 25-seat rooms held 50 guests for one minute with the receivers split between the workstation and VPS. Two 64-second runs placing all 50 on the same WAN route lost 18 and 16 sockets. The production section includes receiver-side and host measurements for both outcomes.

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

The candidate had zero tick overruns in all five windows. At 50 clients, complete batch p95 fell from 21.23 to 19.91 ms, while outbound increased from 2090.1 to 2431.67 kB/s. Short, live AI workloads vary with visibility and movement. The production tables give separate measurements from the existing VPS at its configured room limits.

One actual 50-seat F3 sample showed 60 FPS, 16.7 ms frame time, 1 ms WebSocket RTT, 0.4 ms jitter, 29.8 server ticks/s, 1.53 ms tick work and 19.7 arriving snapshots/s. It showed 88.7/0.9 kB/s in/out, two pending inputs, zero pending interactions, 0.0 world units of correction, zero underruns, zero buffered socket bytes and 28 visible entities. Its prediction counters showed nine confirmed and one rejected.

A separate **60.04-second, 50-client** candidate run delivered **20.00 snapshots/s to every seat**. The server completed 1,802 ticks at 30.01 Hz with zero overruns. Tick p95 was 2.68 ms, batch p95 12.24 ms and event-loop delay p95 15.84 ms. It used 26.44% of one core, ended at 141.92 MiB RSS and transferred 44.31 kB/s in and 2,353.56 kB/s out. Both browsers averaged 60.00 FPS. Their 1% lows were 56.29 and 56.60 FPS, frame p95s were 17.0 and 17.1 ms, and both recorded zero long tasks. The room ended with 50 owners and 6,955 entities.

## Remaining limitations

- The impaired profiles include one scripted run per build per RTT and random TCP retransmissions. At 500 ms configured RTT, the candidate movement sample measured a 555 ms application round trip and a 389.53 ms maximum snapshot arrival gap. The largest observed lead of food disappearance over the sampled drawn contact was 80.7 ms. The prediction uses the fixed-step cell pose while the probe checks the presented pose. Predicted feedback can continue through a delivery gap. Enemy absorption, death and respawn await host decisions.
- The capacity process ran on the workstation with one room. Up to two guests rendered concurrently on the same GTX 1050. The other seats used independent SDK sockets. The seeded room used the normal game server without a durable progression adapter during load measurement. The database-backed regression suite exercises progression separately. The production capacity run used password-protected guest rooms backed by the live PostgreSQL service.
- The browser suite covers desktop and touch viewports. Physical mobile hardware was unavailable. The previous WebKit iPhone 13 profile measured 37.4 FPS with a 32 ms p95 frame interval on Windows. The 60 FPS figure applies to the desktop adapter. [Rendering report](RENDERING_PERFORMANCE_REPORT.md)

## Regression and release gate

The candidate passed workspace lint, strict TypeScript checking and the production build. Vitest passed **372/372** across 30 files, including deterministic rules, PostgreSQL integration, two- and three-client socket authority, visibility, lifecycle and reconciliation. Playwright passed **59** desktop/touch cases in **10.0 minutes**. Its one intentional skip covers a mouse-only test on the touch project. Both viewport projects exercised the public F3 toggle and count, remote movement, absorption, merge, death, respawn, reconnect and split-cell cursor or touch-heading ejection.

An early Vitest run concurrent with benchmarks and compilation had six timing-sensitive failures. The complete isolated run passed without changing those tests. The first capacity collector failed to serialize a helper into Playwright. Moving aggregation to the Node driver and retaining raw browser samples fixed the collector. The capacity tables use the successful reruns.

The locally exported server and edge images both report Linux/amd64 and OCI revision `332c9013e7df14547826426fef310b9075e8a354`. All five release manifest entries passed independent SHA-256 verification, including the 103.5 MiB image archive.

An isolated loopback HTTPS rehearsal ran the packaged Linux images with Caddy, a fresh PostgreSQL database and secure cookies. Two independent guest identities confirmed a counter cast and recovered the reserved owner over WSS. The SDK measured 30.02 ticks/s and 19.95 snapshots/s. Separate desktop and touch Chromium guests joined the same private room, observed each other's movement and split, read all fourteen required F3 fields and finished with zero page errors. The packaged browser check also exercised sandbox death and respawn. Its headless HUD samples during capture read 27 and 31 FPS, 39 and 31 ms RTT, 20.0 and 20.2 snapshots/s, and 21 and 25 visible entities respectively. The hardware-rendered frame distributions are recorded in the capacity table.

All six standard verification commands passed, including `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` and `pnpm test:e2e`. The full matrix, fairness rerun, 15-second paired loads, 60-second peak load and packaged HTTPS rehearsal supplement those gates. The post-deployment local regression rerun passed all 372 Vitest cases in 10.20 seconds. The field-verification sources also passed lint, strict TypeScript and a fresh workspace build.

Before the switch, the release marker read over the existing SSH alias `mutant-server` was `43290e639417e3c42c9fb87064a2988b6b745108` (protocol 9). The local tag `rollback/final-multiplayer-v9` points to that revision. On the server, SHA-256 verification passed for the retained image archive, Compose file, activation script, backup script and environment example. The candidate has the same database migrations and progression adapter. The running server reported a 0 ms rewind cap, 25 guests per room and two active rooms.

The approved cutover began with zero active rooms and zero connected humans. The PostgreSQL dump and pending-receipt archive in `/opt/mutant-io/backups/20261202T123955Z-10Xmpf` both passed checksum verification. The staged five-file manifest matched the workstation copy. The new game container started December 2 at 04:40:16 Pacific and the edge at 04:40:22. Both image tags and the active marker identified `332c901`. Caddy, PostgreSQL and the game passed their health checks. The rollout used the existing VPS, volumes and DNS. The previous release remains under `/opt/mutant-io/releases/43290e639417e3c42c9fb87064a2988b6b745108`. Its retained activation script restores the previous images and Compose definition. The rollback procedure includes a readiness check and a two-guest join and reconnect. [Deployment and backup procedure](docs/deployment.md) · [Production browser check](tests/deployment/browser.ts)

## Production verification on December 2

Two independent Chromium 159 guests used the public HTTPS and WSS endpoints. The 1366 × 768 desktop and 390 × 844 touch-emulated guest shared a private invitation and read every required F3 field. The touch guest saw the desktop guest move and split. An incorrect room password was rejected. The browser smoke reported two secure WebSockets and zero page errors. Its headless capture read 18 and 16 FPS, 637 and 712 ms RTT, 19.0 and 18.9 snapshots/s, and 18 and 25 visible entities respectively. The graphics-accelerated timing runs below use separate Chromium sessions. The SDK public-room smoke also confirmed distinct guest cookies, a Reveal Dust cast and reconnection to the original seat. [Public browser check](tests/deployment/browser.ts) · [Public guest check](tests/deployment/online.ts)

A separate Chromium desktop / WebKit 27.2 touch pair observed movement and each other’s split over WSS. The touch guest used the iPhone 13 profile on Windows. Across 204 Pixi frames over six seconds it averaged 33.96 FPS, with 21.28 FPS at the 1% low and a 40.0 ms p95 frame interval. WebKit exposed the renderer string `Apple GPU` and did not expose the Long Tasks API. Both guests exercised sandbox death and respawn. There were zero page-level runtime errors. WebKit reported one caught WebSocket constructor exception from the SDK’s Node-headers feature detection. A separate local two-engine control reproduced that diagnostic with zero window errors or unhandled rejections and a successfully opened fallback socket. The field check records it separately. Physical iPhone performance remains unmeasured. [Cross-engine field check](tests/deployment/browser.ts)

A second pair on the public site ate 15 food and exposed a 561 ms F3 RTT. After ejection and splitting, F3 showed 18 confirmed predictions, one rejection, zero pending and 0.0 units of correction. Smoothed confirmation was 706 ms. In an independent private-room verification, two SDK guests activated Reveal Dust together. Both received each cast once. The host assigned a pellet ID, and its owner later ate that exact pellet. An attacker with 68.43 mass before the approach consumed the opponent's last cell. Both seats saw exactly one matching consume event. The opponent received one death and respawned with its original owner and a fresh cell ID. The attacker earned Predator, activated Rapid Dash, split, merged after cooldown and reached a hazard that fractured it into four cells. The 58.51-second run recorded 44 food and one kill. The clients used ordinary inputs throughout. [Live interaction check](tests/deployment/interactions.ts) · [Authority and lifecycle check](tests/deployment/authority-life.ts)

Twelve unshaped WSS pings from the workstation measured 312.5 ms minimum, 335.6 ms median and 980.9 ms maximum. Across 234 native WAN snapshot intervals the median was 45.1 ms, p95 was 284.9 ms and the maximum was 848.7 ms. The prior release had 87.95 MiB RSS with zero rooms just before cutover. Its last 600 simulation and snapshot work samples had p95s of 0.861 and 0.597 ms. There was no matched public load sweep before cutover. The paired before/after workload measurements above used the local reference and candidate. [WAN sampler](tests/deployment/link-sample.ts)

### Public browsers under added delay, jitter and loss

Each row used a fresh pair of independent guests and one private room. A workstation-only TCP relay carried the real TLS connection and added the stated round-trip delay, one-way jitter of 12% of that value capped at 16 ms, and 3.3% random packet loss on the relay interface. The existing Internet route contributed additional latency. F3 sampled application RTT and arrival rates independently of the individual action receipts. [Browser probe](tests/deployment/browser-profiles.ts) · [Impairment settings](tests/performance/netem-link.ts)

| Added RTT (ms) | F3 RTT (ms) | Eject draw / receipt (ms) | Split draw / receipt (ms) | Dust stock / receipt (ms) | Dust audio scheduled (ms) | Same-owner reconnect (s) |
| -------------- | ----------- | ------------------------- | ------------------------- | ------------------------- | ------------------------- | ------------------------ |
| 20             | 447         | 8.6 / 407.4               | 13.4 / 363.2              | 48.9 / 366.4              | 0.9                       | 4.12                     |
| 50             | 373         | 10.9 / 435.3              | 4.8 / 435.5               | 41.8 / 418.6              | 0.7                       | 3.92                     |
| 100            | 426         | 6.0 / 540.4               | 7.8 / 470.7               | 23.7 / 452.3              | 0.7                       | 2.83                     |
| 200            | 788         | 8.0 / 603.4               | 12.9 / 706.9              | 29.8 / 564.3              | 0.4                       | 6.32                     |
| 350            | 874         | 13.0 / 782.9              | 6.7 / 927.1               | 20.0 / 1038.5             | 0.4                       | 5.27                     |
| 500            | 2773        | 11.7 / 901.4              | 14.1 / 948.3              | 30.3 / 926.6              | 0.4                       | 7.60                     |

The input clock started at the browser key event. Draw measures the first Pixi callback with the action’s burst after a particle-free interval. Dust stock measures the first sampled frame showing the spent charge. Audio measures Web Audio scheduling. The host receipt is the arrival of the action’s sequenced WSS event on the acting browser. The second browser independently received each of the 18 action events exactly once. Ejection and split appeared on frame one in every profile, and dust stock changed by frame two. All six interrupted guests recovered the same owner in the same room.

| Added RTT (ms) | Jitter (ms) | F3 snapshots/s | Buffer underruns | Drops / TCP retransmissions | Average / 1% low FPS | Frame p95 (ms) |
| -------------- | ----------- | -------------- | ---------------- | --------------------------- | -------------------- | -------------- |
| 20             | 24.4        | 25.2           | 10               | 34 / 13                     | 59.9 / 48.9          | 17.2           |
| 50             | 20.2        | 19.7           | 9                | 32 / 19                     | 60.0 / 51.8          | 17.2           |
| 100            | 28.1        | 17.7           | 11               | 23 / 9                      | 60.0 / 56.0          | 17.2           |
| 200            | 35.2        | 14.3           | 26               | 50 / 28                     | 60.0 / 56.3          | 17.0           |
| 350            | 52.6        | 19.7           | 27               | 35 / 17                     | 60.0 / 57.4          | 17.0           |
| 500            | 88.0        | 5.6            | 25               | 63 / 28                     | 60.0 / 56.5          | 17.1           |

The actor rendered on a GTX 1050 through ANGLE Direct3D 11. No browser long task of at least 50 ms was recorded during these six measured gameplay windows. All final panels had zero pending interactions and zero buffered client/server socket bytes. They had 14–35 unacknowledged movement inputs. The six sampled last-frame payloads were 272–318 B. The actor received 1.8–7.3 kB/s and sent 0.2–0.9 kB/s across those panels. The 500 ms profile illustrates the WAN limit. F3 sampled 2,773 ms RTT, 5.6 arriving snapshots/s and 25 interpolation underruns while the game reported 30.0 ticks/s. The split receipt took 948.3 ms and seat recovery took 7.60 s. Server authority and immediate local feedback coexisted with visible delivery gaps.

### Production capacity and delivery

The existing VPS reported three vCPUs and 3.73 GiB RAM. The load used independent SDK WebSockets in password-protected rooms through Caddy. The first four workloads used one room. Fifty occupied seats required two 25-seat rooms. One AI filled the second seat in the one-guest room. At full human occupancy the other windows had zero living AI. Host work percentiles use the service’s rolling 600-sample windows. CPU comes from the game Node process, RSS from its own metrics and bandwidth from the game container’s non-loopback interface. It includes proxy and database traffic. [Host sampler](tests/deployment/host-sample.mjs) · [Guest load driver](tests/deployment/room-check.ts)

| Guests / rooms | Host window (s) | Simulation / batches per second, total | Tick / batch p95 (ms) | Game CPU (% of one core) | Peak RSS (MiB) | Container in / out (kB/s) | Loopback health p95 (ms) |
| -------------- | --------------- | -------------------------------------- | --------------------- | ------------------------ | -------------- | ------------------------- | ------------------------ |
| 1 / 1          | 17.00           | 29.99 / 20.00                          | 0.382 / 0.958         | 3.41                     | 101.96         | 3.65 / 11.82              | 2.35                     |
| 2 / 1          | 17.00           | 29.99 / 20.00                          | 0.307 / 1.077         | 4.59                     | 102.39         | 6.95 / 29.65              | 2.50                     |
| 10 / 1         | 19.00           | 29.99 / 20.00                          | 0.511 / 4.700         | 15.58                    | 108.62         | 33.53 / 169.88            | 5.25                     |
| 25 / 1         | 19.00           | 29.99 / 20.00                          | 0.891 / 10.119        | 28.21                    | 116.19         | 109.99 / 1056.12          | 9.13                     |
| 50 / 2         | 30.01           | 60.05 / 39.99                          | 1.203 / 10.891        | 54.25                    | 129.95         | 212.24 / 1686.55          | 8.00                     |

| WAN guests | Room   | Client window (s) | Snapshots/s per guest, mean | Slowest–fastest guest (Hz) | Disconnected |
| ---------- | ------ | ----------------- | --------------------------- | -------------------------- | ------------ |
| 1          | Single | 28.03             | 19.98                       | 19.98–19.98                | 0 / 1        |
| 2          | Single | 28.00             | 19.89                       | 19.89–19.89                | 0 / 2        |
| 10         | Single | 36.04             | 20.00                       | 19.98–20.00                | 0 / 10       |
| 25         | Single | 36.02             | 19.50                       | 18.96–19.63                | 0 / 25       |
| 50         | A      | 64.03             | 16.74                       | 9.73–20.01                 | 9 / 25       |
| 50         | B      | 64.02             | 17.39                       | 10.50–20.04                | 9 / 25       |

All five host windows continuously held the stated number of humans and recorded zero operational HTTP errors or rejected joins during measurement. The aggregate two-room rate corresponds to 30.03 simulation ticks and 20.00 batches per room per second. Over the longer 64-second one-route check, **18 of 50 sockets disconnected**. The 25-seat single-room check finished with all guests connected. The 50-seat workload reached its concurrency target and failed its sustained-delivery assertion.

In the two-user WAN run, the first seat’s paired server / arrival interval p95 was 51.1 / 62.3 ms and the maxima were 52.1 / 454.8 ms. At 50 seats, the first subscribers in rooms A and B measured server-side p95 intervals of 58.9 and 58.1 ms. Corresponding WAN arrivals had p95 intervals of 94.8 and 92.7 ms and maxima of 2.41 and 3.78 s. The largest difference between the latest ticks delivered to seats was 985 ticks in A and 912 in B, including seats whose stream stopped. Client observations and the host tick rate use different clocks.

The first attempt to admit all 50 guests at once hit the ordinary limit of 30 lobby requests per minute from one IP. The reported run spaced each room’s admissions by 5.5 seconds and used the original production limits. The initial one- and two-seat CPU samples had selected the container init process. Those rows were repeated with the Node executable and entry point both checked. The packaged production process exposes tick and snapshot work plus server send timestamps. Direct event-loop delay was measured in the local capacity benchmark. The production loopback column measures an HTTP request and includes handling time.

### Two-source capacity control

The identical SDK workload then used 25 guests from the workstation and 25 through the public TLS endpoint from a temporary client on the VPS. Both rooms still used the game process, Caddy and the live configuration. The temporary client had no mounted data or production credentials, a read-only filesystem, and limits of one CPU and 256 MiB. Both groups paced admissions identically. [Reproducible SDK bundle](tests/deployment/bundle-room-check.mjs)

**All 50 guests stayed connected** during the 60.338 s intersection of their two 70 s measurement windows. Over a 40.01 s host window the two rooms delivered 59.99 ticks/s and 39.99 snapshot batches/s in aggregate. Tick / batch p95 was 1.295 / 10.323 ms, game CPU was 52.56% of one core and peak game RSS was 128.38 MiB. Game-container traffic was 220.59 kB/s in and 1,860.21 kB/s out. The loopback health p95 was 5.91 ms.

| 25-guest source | Snapshots/s on every seat | Disconnected | Generation / arrival p95 (ms) | Longest arrival gap (ms) | Driver event-loop p95 / max (ms) |
| --------------- | ------------------------- | ------------ | ----------------------------- | ------------------------ | -------------------------------- |
| Workstation WAN | 20.01                     | 0 / 25       | 51.8 / 126.4                  | 787.4                    | 22.32 / 25.59                    |
| VPS, public TLS | 19.99                     | 0 / 25       | 52.6 / 53.0                   | 65.4                     | 11.21 / 16.63                    |

In a 48.2 s edge sample, the p95 of the combined kernel send queues for established port-443 connections was 120,818 B. The maximum was 140,378 B in aggregate and 70,198 B on one connection. The edge namespace counted 10 TCP retransmissions. The socket counts include ancillary HTTPS connections. [Edge queue sampler](tests/deployment/edge-queues.mjs)

### Single-route failure reproduction

Restoring both 25-seat groups to the workstation WAN reproduced the failure. **16 of 50 sockets closed abnormally** in the second 64-second test. Both independent SDK processes recorded their actual close codes.

| Workstation room | Sockets lost / total | Close code | Per-seat snapshots/s, mean | First seat send p95 / longest arrival gap (ms) | Driver CPU (% of one core) | Driver event-loop p95 / max (ms) |
| ---------------- | -------------------- | ---------- | -------------------------- | ---------------------------------------------- | -------------------------- | -------------------------------- |
| A                | 12 / 25              | 1006       | 16.19                      | 51.7 / 3648.0                                  | 6.69                       | 21.68 / 25.87                    |
| B                | 4 / 25               | 1006       | 18.57                      | 53.9 / 3710.9                                  | 7.44                       | 21.15 / 25.43                    |

During 25.01 seconds with all seats present, the game ran at 59.98 ticks/s and 39.99 batches/s across the two rooms, with p95 tick / batch work of 1.205 / 10.145 ms and CPU of 52.71% of one core. The game’s sampled upstream socket queues and reported skipped snapshots were zero. The 56.02 s edge-namespace sample recorded p95 aggregate TCP send queues of 201,659 B, a 244,118 B maximum and 46 retransmissions. The two-source control recorded 10 retransmissions in 48.2 s while sending more game data.

The observed failure is in delivery under single-route fan-out. Moving half the receivers to the near route sustained the same room simulation and 50 seats. The matched timestamp pairs show multi-second gaps beyond the game’s snapshot generation stage. All 16 close codes in the reproduction were 1006, which records loss of the transport without a received close frame. The exact terminating hop and whether the heartbeat expired remain unresolved. These runs establish 25 uninterrupted WAN seats on this route and 50 uninterrupted seats for one minute in the split-route topology. Fifty distinct external access paths and longer soaks remain unmeasured.

### Post-load public verification

After the capacity clients left, a fresh pair of secure public guests joined the same room, received a server-confirmed Reveal Dust cast and restored the original seat over WSS. They measured 19.99 arriving snapshots/s over 8.06 s. The first external curl readiness request after stress timed out after 12.63 s with no bytes received. The repeat measured HTTP 200 with a verified certificate in 1.123 s, and a separate IPv4 request to the application returned HTTP 200 in 1.062 s. The guest check also verified public readiness independently.

Caddy, the game and PostgreSQL all reported healthy. Both running image tags and the release marker matched the approved revision. The operator recorded zero rooms, zero connected humans, zero living AI, zero economy failures and zero receipt retries after the final guests left. Production ledger reconciliation returned **zero mismatches**. Both pre-cutover backup checksums passed again. The temporary load and measurement containers had exited.

## Reproducing the local measurements

These commands run at the workspace root with dependencies, Playwright browsers and the local netem image installed.

```sh
pnpm db:up
pnpm profile:final 20 50 100 200 350 500
pnpm profile:latency 20 50 100 200 350 500 --netem
pnpm load:multiplayer --counts=1,2,10,25,50 --seconds=15
```

The comparison used the reference client source for the browser probe and its existing production bundle for capacity. To repeat against a reference checkout, set the test-only variables `PROFILE_CLIENT_ROOT` to its client root, `PROFILE_CLIENT_DIST` to its compiled client, `PROFILE_HOST_ROOT` to its server root and `PROFILE_LABEL` to a distinct output name. The candidate uses the current workspace by default. Local JSON outputs retain individual samples and panels under `.tools`.

The public verification used the test-only environment variable `PLAYTEST_BASE_URL=https://playmutant.io`. The release fixtures `tests/deployment/online.ts`, `interactions.ts`, `authority-life.ts` and `browser.ts --webkit-touch` run with `pnpm exec tsx`. `browser-profiles.ts 20 50 100 200 350 500` uses the local impairment image. Each full-capacity room used `room-check.ts 25 --seconds=64 --join-interval-ms=5500`. The split-route control used 70 seconds per room. `node tests/deployment/bundle-room-check.mjs` writes the same client as a standalone module under `.tools` for the temporary Linux client. The host sampler reads the game container’s metrics and the edge sampler records numeric TCP queue totals in Caddy’s network namespace.
