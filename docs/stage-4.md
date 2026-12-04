# Stage 4 · Intelligent AI opponents

Public rooms simulate the five opponent personalities alongside connected guests. Choose **Play online** to meet them. The offline sandbox still supports repeatable drills with its practice dummies.

## Movement and decisions

The server gives each bot an ordinary player and writes steering, split and eject intentions before the shared 30 Hz arena step. Each decision queries a single spatial-index region and filters it to an 810-unit circle and the standard visibility predicate. An opponent's shield, individual cell mass and proximity determine whether it can be hunted or poses a threat. This limits what a bot knows even when the room leaderboard includes distant guests.

Bots see rival cells as a connected player does: `botConfig.perceptionDelaySeconds` (0.2 s, six ticks) behind the host. A guest sees rivals through a network trip and an interpolation buffer, so a bot without this delay reacted to a pursuer before the pursuer's own screen showed the chase. The bot's own cells, food and hazards stay current, like a player's predicted cell. A rival cell born after the viewed tick is not yet visible. Each bot input carries that viewed tick as its `view`, so host lag compensation treats bot and human attackers identically. [Perception](../apps/server/src/bots/perception.ts)

A bot prefers nearby productive food patches, including eligible pellets. It follows a seeded waypoint when it has no target. Target persistence favors a recently observed body, and the next decision drops it if it disappears, leaves view or becomes unsafe. Between decisions the bot follows the last observed steering point. Split and eject intentions fire once.

| Personality | Typical behavior                                                                                            |
| ----------- | ----------------------------------------------------------------------------------------------------------- |
| Hunter      | Pursues edible cells and takes more split opportunities.                                                    |
| Survivor    | Reacts early to predators, including a threat that could split, and favors escape routes with room to turn. |
| Farmer      | Favors productive nutrient patches and typically stays on a feeding target.                                 |
| Trickster   | Can maneuver behind a hazard and fire into it when an eligible rival is on the other side.                  |
| Opportunist | Switches between pursuit, accurate split attacks and aligned hazard shots.                                  |

Bots pass over unreachable food at the boundary, check hazard obstructions, regroup separated or merge-ready siblings, and steer away from trapped corners. Before a split attack, the leading cell checks its post-split mass, cooldown, available slots, attack distance, hazard line and nearby rivals that could eat the new cell. Difficulty changes reaction time, aim error and willingness to split. Every difficulty uses the same spawn mass and simulation.

## Population, identity and visibility

`ROOM_POPULATION_TARGET` defaults to 40 and is capped by `ROOM_CAPACITY` (default 50). Set the target to 0 to run human-only rooms. `BOT_DIFFICULTY` defaults to `normal` and also accepts `easy` and `hard`. Restart the server after changing its environment.

- Each reserved human seat reduces the desired AI count by one, including during reconnect grace. AI never occupy a Colyseus guest seat.
- Every five ticks, the manager can add one bot, recover one dead bot or retire one excess bot. A dead bot waits three seconds before a rebirth attempt. A failed search waits before retrying so other slots can recover.
- Up to two initial bots can spawn near a guest life when nearby opposition is scarce. The other spawns sample the whole arena. Bots that wander away do not trigger a continuous stream of replacements near that guest.
- Retirement prefers dead slots, then rotates through living candidates away from humans and recent encounters. Occupancy can temporarily exceed the requested target during a fight or fall below it during respawn. Decisions run on staggered personality timers with a ceiling of eight fresh decisions per tick.
- Standings report connected humans and living AI separately. Labels identify AI on the field, radar and leaderboard. The death summary distinguishes human and AI cells consumed during that life.
- In development, **AI diagnostics** subscribes to at most six visible AI. It shows the personality, difficulty and current activity for each. Hidden positions, targets and decisions stay on the server. The production server disables the inspector.

## Mass and rebirth

At the end of each full second of life, normal metabolism removes 0.6% of current total mass with a floor of 10. Loss is proportional across the organism's cells. An organism already below the floor keeps its current mass. The extra 1.2% per second on each cell's excess above 240 still applies every tick. Eating transfers and replacement food remain accounted for separately.

The last cell to die supplies the death point. Human and bot respawns draw up to 32 seeded candidates from the whole arena, reject points within 2,400 units of that death and apply the usual border, live-cell and hazard clearance. If the search fails, the owner stays dead and can retry. Initial online guest spawns still try to place new arrivals near other guests. Respawn preserves identity and the arena clock and resets life statistics. The same rules apply to the offline sandbox.

## Reproduce the measurements

`pnpm profile:bots` runs the accelerated, server-side AI workload. Use `pnpm profile:bots --seed=1701 --seconds=900` to specify the seed and simulated duration. It prints a trajectory digest, completed-life durations, counts of interactions, sampled activities, final entity counts and tick timings. `pnpm load:arena` starts independent SDK connections on loopback, warms each room under its normal AI policy and measures 15 seconds of driven traffic at each human count.

## Recorded bot-only run

Seed 1701, normal difficulty, zero humans, 40 AI slots, 15 simulated minutes and 27,000 ticks. The recorded run took 6.71 wall-clock seconds on Windows 10.0.26200, Node 20.18.0, Intel Core i7-13700, 16 visible logical CPUs and 31.7 GiB RAM. Each tick sample includes AI decisions and the simulation step. This workload runs without rendering or sockets.

| Measure                  | Observed                                                                                                               |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Population after filling | 35–40 living AI at one-second samples, 40 alive at the end                                                             |
| Survival                 | 94 deaths, 94 respawns, median completed life 158.8 s, longest completed life 875.5 s                                  |
| Interactions             | 24,449 feed receipts, 314 enemy cells absorbed, 202 split receipts, 901 merges, 312 hazard fractures and 16 ejections  |
| Entities                 | 57 living cells at the end, 86 at the highest one-second sample, 3,200 food, 64 hazards and 0 loose pellets at the end |
| Mass                     | Peak organism mass 1,425.56, 52,186.97 lost to decay, total mass ledger reconciled within 0.00001                      |
| AI work                  | 104,313 decisions, maximum 8 per tick                                                                                  |
| Tick time                | p50 0.199 ms, p95 0.535 ms, p99 0.986 ms, max 2.921 ms                                                                 |
| Process RSS              | 78.8 MiB initially and 151.8 MiB at the end                                                                            |

Two runs produced the same trajectory digest, `3f5cca241ff43de96040c2d9a8b25aea8ff24acf034006d2127e1f37108b628e`. Feed receipts include collected pellets. The longest still-living organism survived 896.0 s.

## Recorded public-room load

The same machine hosted the server and Node SDK clients in one process. Each row covers 15 seconds after population warm-up, in a 12,000 × 12,000 arena with 3,200 nutrients and 64 hazards. Guest counts come from live connections. AI counts are living organisms at the end of the sample. The corresponding AI seat counts at the start and end were 30 → 30, 15 → 15, 1 → 0. Guests steered, split, ejected and requested respawn over real WebSockets.

| Human guests | Living AI | Final cells, human / AI | Pellets | Simulation Hz | Frames per guest/s | Tick p50 / p95 / max, ms |
| -----------: | --------: | ----------------------: | ------: | ------------: | -----------------: | -----------------------: |
|           10 |        30 |                 11 / 41 |      54 |         30.06 |              20.06 |       0.42 / 1.00 / 2.67 |
|           25 |        15 |                 28 / 21 |     123 |         30.00 |              20.00 |       0.35 / 0.86 / 1.62 |
|           50 |         0 |                  66 / 0 |     244 |         30.03 |              19.98 |       0.37 / 1.00 / 2.96 |

| Human guests | Inputs/s | Server receive / send, KiB/s | Process RSS start → end, MiB | Event-loop p95, ms | CPU cores |
| -----------: | -------: | ---------------------------: | ---------------------------: | -----------------: | --------: |
|           10 |   299.82 |               26.00 / 594.06 |              113.42 → 107.20 |              21.77 |      0.12 |
|           25 |   746.78 |             64.42 / 1,926.18 |              109.99 → 112.53 |              25.30 |      0.20 |
|           50 | 1,496.56 |            128.99 / 4,354.66 |              116.36 → 116.95 |              33.41 |      0.39 |

Tick times include decision-making, simulation and receipt collection. The event loop also handled snapshot encoding, sockets and SDK decoding. These are short loopback measurements. Internet latency, physical mobile devices and sustained production capacity still need dedicated playtests.

## Browser playtest

In the initial desktop and mobile sessions, roaming bots repeatedly opened new nearby spawn slots. The idle guest was absorbed after four and five seconds. The revised manager limits nearby introductions to two per guest life, starts the rotation with Farmer and Survivor, and distributes subsequent additions across the arena. The repeat desktop session showed moving AI, a living guest at mass 38 and a population of one human and 39 AI. An idle guest can still be absorbed shortly after the standard three-second shield ends. The inspector's scrollable list also fits a narrow screen. Playwright captures both the live arena and its decision panel under `test-results/`.

A second issue appeared in the seeded run. Bots sometimes kept aiming at food beyond their turning point at a wall. After filtering targets by reachable contact distance, the same 15-minute seed spent 80 sampled bot-seconds in boundary recovery, compared with 874 in the earlier run.

Two independent Chromium 159.0.8154.6 guests joined the same production room through nginx on a separate Docker Compose port. Both saw the same human count and AI-labelled standings. A production SDK client explicitly requested diagnostics and received 33 gameplay frames with zero diagnostic messages.

## Verification

The production build, strict TypeScript checks, lint and formatting passed. Vitest passed all 88 tests in 13 files. Playwright passed all 24 browser cases in 5.5 minutes across desktop and mobile Chromium emulation. The suite exercised far-away respawns through the offline and multiplayer interfaces, preservation of room and owner identity across reconnection, moving AI in a one-human room, and separate human and AI statistics. Independent SDK tests covered visibility, ordinary control inputs and gradual replacement as humans joined and left. The production smoke test exercised two independent guests through nginx.

The implementation builds on `64d5c26`. Run `git log -1 --format=%H --diff-filter=A -- docs/stage-4.md` to identify the verified Stage 4 commit.

The current field is rectangular. Circular and oval variants are recorded in the roadmap with shared spawning, movement, AI navigation, camera and minimap work. [Development plan](../DEVELOPMENT_PLAN.md)
