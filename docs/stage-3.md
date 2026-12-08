# Stage 3 · Public multiplayer arenas

Choose **Play online** in two browser tabs to join a public room. The footer identifies the room, connected guest count and WebSocket round-trip time. The local sandbox remains available for seeded practice and lab tools.

## Authority and delivery

- Each Colyseus room owns an independent seeded `Arena`, its entity IDs, the spatial index, accepted inputs and its clock. The local runner hosts the same 30 Hz rules. A room starts with 6,400 food and 64 hazards. Safe arrivals first try the vicinity of an existing guest, then bounded candidates across the map. An exhausted search declines the spawn and allows a retry.
- `public_arena` uses version 11 of the application contract. The browser submits a version and optional nickname to `joinOrCreate`, subscribes to room messages and sends `ready`. The server responds with a private baseline. The default capacity is 50, including reserved seats. Colyseus creates additional rooms as needed.
- A client sends positive, increasing input sequences with a bounded target, unit-length direction or neutral steering, plus optional split and eject flags. Each firing cell aims from its own center to the shared world cursor. Keyboard steering can supply a separate bounded cursor point on eject commands. Touch and direction-only inputs use the owner’s facing. A 2 KiB incoming WebSocket limit, a 66-message-per-second token bucket and a 48-command queue bound input work. The queue matches the client’s unacknowledged input window so one ordered recovery burst retains the ticks between action edges. Unknown fields, non-finite coordinates and stale sequences are ignored. The connection determines the owner. Each tick executes one input per guest. During delivery gaps the host briefly holds the last steering and then brakes. A late command without an action acknowledges an already simulated held tick when a newer consecutive command is available (protocol 15). Later held ticks continue the newest acknowledged steering. Action edges keep their own ticks, and the newest command always runs. The client uses the same rule for replay. A retired command's view tick still travels to the next step the host runs, so an absorption claimed on it is still judged.
- Each private `frame` carries the server tick, last processed sequence, local life state, visible bodies, explicit removals, shield indicators and confirmed nearby action receipts. Snapshots have an independent 20 Hz wall-clock deadline. Food and resting hazards are sent on interest entry and when changed. Own cells stay in interest even outside the group view. Settled geometry can be omitted after it is confirmed. A square query around the mass-weighted group adds a margin for motion, group spread and camera zoom. Each subscription remembers its own visible IDs. A fresh baseline replaces that history.
- A separate 500 ms clock sends changed room-wide standings. They contain living guest IDs, display names, total masses and the connected count. Nearby minimap contacts and action positions come from the private view. Future stealth must filter bodies **and positional receipts** here before serialization. The public standings message contains no coordinates.
- The browser reuses the shared movement rules for its own cells. Applying a snapshot restores authoritative physics and replays unacknowledged inputs. Cosmetic offsets decay separately from physics, and large corrections snap. History stops at 48 inputs during a stall. Remote bodies retain up to 16 samples and adapt their playout delay between 55 and 240 ms. Extrapolation stops at 75 ms. During a close pursuit, the renderer checks proximity at both the snapshot and displayed poses. It carries the bounded component of local replay shared with a moving rival. The unified prediction manager gives local feedback for interactions while the server confirms mass, topology, defenses and death. Eligible discrete actions flush immediately, including when a render frame is delayed.
- The game measures room RTT by echoing one nonce each second on the gameplay WebSocket. The observation shell measures a separate HTTP health request. The SDK and server use the Colyseus 0.16 protocol. Browser SDK 0.16.22 supports the server’s schema 3 dependency, core 0.16.26 and WS transport 0.16.5. [Colyseus 0.16 client](https://0-16-x.docs.colyseus.io/client)

## Lives and reconnects

The server sanitizes guest nicknames and binds ownership to a reserved Colyseus session. Guests can share a display name. Spawn protection lasts three seconds by default, covers both sides of player consumption and ends on a split or eject request. A shield ring and countdown show its duration. Respawn retains the room and guest identity and resets the life statistics.

During a disconnect, steering stops and cells remain in play. A bearer reconnection token held by the running tab can recover the same seat for 12 seconds by default. A reconnect receives a fresh baseline, including any death that happened while away. Deliberate leave or expiry removes the guest’s cells. Refreshing the page creates a fresh session. After room loss, the HUD offers **Join new arena** and **Return to field**. Rooms live in server memory.

Set `ROOM_CAPACITY`, `SNAPSHOT_HZ`, `SPAWN_PROTECTION_SECONDS`, `RECONNECT_SECONDS` or the server-only `LAG_COMPENSATION_MS` (0–1000 ms, default 1000) to override defaults. Setting the server-only `ABSORPTION_LAG_COMPENSATION_ENABLED=false` disables rival rewind even with a positive cap. Setting it to `true` uses the configured cap. The server advertises its reconnect window in each baseline. The Vite and nginx proxies serve both matchmaking HTTP and WebSocket upgrades under `/arena-net/` on the page’s origin.

The local host and public rooms use same-tick swept contact for rival cells. [Collision diagnostics, processing order and rewind comparison](../ABSORPTION_AUDIT.md)

## Gameplay tuning

| Interaction     | Rule in both modes                                                                                                                                                                                                                                             |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Eat a hazard    | A cell of mass 64 or more absorbs all stored mass, fractures into available cell slots and removes that hazard. A fresh 20-mass hazard spawns at a seeded random location at least 600 world units away.                                                       |
| Shoot a hazard  | A swept pellet hit transfers its four mass and pushes the first hazard struck along the shot direction. The hazard slows under drag and stays inside the arena.                                                                                                |
| Eject range     | A clear shot travels about 400 world units from its release point.                                                                                                                                                                                             |
| Split and merge | Merge eligibility begins after `10 + 0.28 × √parentMass` seconds, rounded up to whole ticks. Siblings must then overlap deeply. The renderer grows a new lobe from its parent and folds the retiring lobe into the survivor. Reduced motion uses steady poses. |
| Input           | Quick taps can queue across cooldowns for half a second. Hold the left mouse button to eject repeatedly. Right click and Space split. Leaving the window or opening a text field clears held actions.                                                          |

## Verification

The two-browser fixture uses independent guest contexts, real matchmaking and real WebSockets. A test-owned seeded room supplies a short food trail and places the opponent in a known approach lane. Browser input drives movement, consumption, splitting, merging and respawn. In the observed match, eight pellets took one guest from 40 to 56 mass. Both guests saw the split and recombination. After contact, the survivor reached 96 and the opponent respawned at 40. The fixture cut a live socket and verified control of the same cell after reconnect. It also shut down the server, brought up a fresh one on the same port and checked that the guest could enter a new room from the recovery screen. SDK integration tests cover duplicate names, private ownership, capacity rollover, invalid and expired tokens and departed-cell cleanup.

Two real SDK guests also observed one ejected pellet push and feed the same hazard. Its displayed mass increased from 20 to 24. The shooter then ate it, reached 124 total mass across four cells, and both subscribers removed the old hazard. The server created one replacement outside the relocation radius.

The frozen pnpm installation, strict type checks, lint, formatting and production build passed. Vitest passed 76 tests across 11 files. Playwright passed all 22 desktop and mobile Chromium cases in 5.7 minutes. Both production images built successfully. Through nginx on an isolated Compose port, two Chromium 159.0.8154.6 guests joined one room and observed an authoritative split.

The prediction test schedules ordered snapshot deliveries one to four simulation ticks late with varying gaps, then interrupts delivery until history fills. It verifies input replay, stop position, bounded remote interpolation and an authoritative mass correction. Separate interest tests move the camera group across a region boundary and check eviction and receipt filtering. These checks model delay at the message layer. They do not profile physical mobile radios, Internet routing or TCP retransmission.

## Headless load

Run `pnpm load:arena` for 15 seconds of steady traffic per population after a warm-up. Each run fills one real public room with SDK clients, sends steering and periodic actions, and respawns guests who die. Tick percentiles time simulation and event collection. Snapshot generation, serialization and client decoding also contribute to process CPU, event-loop delay and memory. Bandwidth comes from the server TCP sockets, including framing, on loopback. The server and generator share a process.

Measured on Windows build 26200, Node 20.18.0, Intel Core i7-13700, 16 logical CPUs visible to Node and 31.7 GiB RAM. The arena is 12,000 × 12,000 units, or about 22 food per million square units. Each row is a separate room with 3,200 food and 64 hazards. Populations are measured at the end of the sample.

| Guests | Seconds | Cells / pellets | Simulation Hz | Frames / guest / s | Inputs / s | Tick p50 / p95 / max (ms) |
| -----: | ------: | --------------: | ------------: | -----------------: | ---------: | ------------------------: |
|     10 |   15.00 |         13 / 64 |         30.00 |              20.07 |     300.65 |        0.18 / 0.48 / 0.80 |
|     25 |   15.01 |        41 / 146 |         30.11 |              20.05 |     751.03 |        0.26 / 1.10 / 8.16 |
|     50 |   15.02 |        76 / 278 |         30.03 |              20.04 |   1,500.51 |       0.64 / 1.83 / 15.56 |

| Guests |  In / out (KiB/s) | RSS start → end (MiB) | Heap used at end (MiB) | Event-loop p95 (ms) | CPU cores used |
| -----: | ----------------: | --------------------: | ---------------------: | ------------------: | -------------: |
|     10 |    25.96 / 707.87 |        93.65 → 101.27 |                  27.91 |               23.76 |           0.18 |
|     25 |  64.84 / 1,755.01 |       105.95 → 112.71 |                  27.88 |               30.28 |           0.29 |
|     50 | 129.54 / 4,996.22 |       118.07 → 119.26 |                  25.30 |               46.73 |           0.59 |

All three rooms retained their guests and sustained their target average rates. At 50 guests, aggregate outbound traffic reached 4.88 MiB/s and event-loop p95 was 46.73 ms with a 10 ms monitoring resolution. The short loopback workload represents moving guests with occasional splits and ejections. Sustained crowded combat, Internet latency and production capacity still need separate measurements.
