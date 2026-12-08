# Stage 5 · Evolution and special abilities

This report records the Stage 5 build. Stage 6 introduces tiered unlock masses, switching and slower decay. [Current ability rules](stage-6.md#life-balance-and-ability-switching) The mutation tree has since been removed. Each of the four abilities now has its own key, pack and cooldown. [Current controls](../README.md#evolution)

At 300 total living mass, an organism earns one species choice for that life. Mass can fall below 300 before selection. Every surviving piece shares the form and cooldown. Whole-player death ends the life, and respawn starts a neutral organism. The three choices appear over the running arena. Select a card, then press **Q** or tap the named ability.

| Species  | Passives                                                                                                                                             | Ability                                                                                                                                                                                                                                                   |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Predator | 8% faster movement, 15% stronger voluntary split impulse, 15% faster decay on mass above 240.                                                        | **Rapid Dash** costs 6 mass across the group. A directional marker precedes a 0.3-second burst by 0.1 seconds. Cooldown is 12 seconds from activation.                                                                                                    |
| Titan    | 8% slower movement. An attacker needs 1.50 times a Titan cell's mass. The usual attacker-to-defender ratio is 1.25 and the armor multiplier is 1.20. | **Energy Shield** blocks opponent absorption in both directions for 2.5 seconds. Food, pellets, hazards, sibling merges and metabolism still apply. Cooldown is 20 seconds.                                                                               |
| Phantom  | 5% faster movement and 25% shorter merge timers for newly divided pieces.                                                                            | **Phase Shift** lasts 3 seconds, with an 18-second cooldown. The group passes through rivals, nutrients, pellets and hazards. Normal metabolism and sibling movement continue. A split or ejection attempt reveals the group before that action resolves. |

The registry defines initial targeting, cost, duration, cooldown, cancellation and effects. The fixed-step host debits an ability once. Rapid Dash locks the activation aim and requires at least 16 total mass so the cost preserves the metabolic floor of 10. Each burst step is capped at 600 world units per second and half the piece's radius. A stationary, full-size Predator travels at most 180 burst units in open space. Normal collisions, armor thresholds and arena boundaries apply every tick. All owners' ability inputs are processed before consumption. A shield raised in the same tick as a hostile dash already protects its owner. [Balance registry](../packages/game-config/src/evolution.ts)

## Replication and perception

Arena wire version 2 sends evolution and activation as sequenced intentions. Each owner receives authoritative species, active interval, cooldown and locked aim. Other guests receive species and active effects for visible opponents. Phase removes the hidden owner's cells from their replicas, minimaps and AI diagnostics. Within the subscriber's area of interest, when any living observer cell is within **240 world units** of any phased rival cell, the server sends one boolean. The HUD reads “Nearby distortion.” Direction, coordinates, identity, distance and count are withheld. Public standings still show names and mass. Visibility resumes on the cancellation or expiry tick and the next network frame carries the newly visible body. Disconnect ends an active effect immediately. Reconnection within the reservation keeps the surviving species and cooldown.

Bots choose and activate through ordinary player inputs. Hunters favor Predator, Farmers and Survivors choose Titan, and Tricksters choose Phantom. Opportunists pick Phantom under an immediate threat and Predator otherwise. A visible target can trigger a dash, while defense and escape can trigger shield or phase. The AI drops a phased target on its next decision. Between decisions it can only follow a previously observed heading.

## Food and hazard tuning

The 12,000 × 12,000 field holds 6,400 two-mass food particles, up from 3,200. The local starter patch contains 140 nutrients, up from 70. The world replaces up to eight food particles per tick. Hazards spawn at 20 mass and gain the four mass from each ejected pellet they absorb. With the same stationary shooter, bearings and initial shot distances of 150 and 300, a single hit moved a free hazard **356.23 units** before rest, up from **112.68**. Repeated hits add velocity up to 680 units per second. Walls can shorten travel.

## Measurements

The 15-minute deterministic seed 1701 ran 27,000 ticks with a target of 40 normal bots. There were 67 evolutions. The median time to choose among those lives was **94.17 seconds**. Bots activated 475 dashes, 105 shields and 103 phase shifts. The mass ledger balanced to the reported precision. Tick processing was 0.636 ms at p95 and 0.930 ms at p99 on an i7-13700 running Windows and Node 20.18. This seed measures bot behavior, and human time to first evolution still needs playtesting.

A separate 15-second loopback sample at each room size used independent SDK guests, the public room and its regular bot population. The simulation target was 30 Hz and the snapshot target was 20 Hz.

| Guests | Bot seats at start → end | Simulation Hz | Client frames/s | Tick p95 | Server outbound |
| -----: | -----------------------: | ------------: | --------------: | -------: | --------------: |
|     10 |                  30 → 30 |         29.99 |           19.99 |  1.08 ms |    638.82 KiB/s |
|     25 |                  15 → 15 |         29.98 |           20.05 |  0.85 ms |  2,150.86 KiB/s |
|     50 |                    1 → 0 |         29.91 |           19.98 |  0.81 ms |  4,705.48 KiB/s |

The workload shares one process for the server and its test guests. These figures describe loopback behavior. Production bandwidth, mobile hardware and long-running room capacity need separate measurements.

The production client on High ran the denser seeded practice arena at 60 renderer FPS over each four-second sample, at 1366 × 768, 1920 × 1080 and an emulated 390 × 844 viewport at device pixel ratio 2. Browser frame time at p95 was 16.8 ms in all three runs. Chromium 159.0.8154.6 used WebGL through ANGLE and Direct3D 11 on a GeForce GTX 1050. All samples used the same desktop GPU.

## Playtest observations

Each online scenario used the normal guest UI and a second, independent Colyseus client. The test host placed the first player just below the threshold and supplied two ordinary nutrients. The player chose a form during live play and activated it with Q on desktop or the ability button on touch.

- **Predator** covered more than 130 units during the observed burst. The second guest received the directional start cue, and the server charged exactly six mass. In a separate two-socket encounter, a Titan 180 units ahead received the cue and raised its shield before the larger Predator arrived.
- **Titan** survived direct overlap with an opponent of about 600 mass while the Titan had about 300. Its owner saw a blue shell outline and a countdown. The simulation also verified that shielding suspends eating smaller rivals, allows food collection and permits hazard fracture.
- **Phantom** remained visible as a translucent membrane to its owner. A witness 200 units away lost the body and received a distortion bit. Ejecting restored the body on the next snapshot with the cooldown still running. An independent distant subscriber received neither the body nor the cue. Dropping the owner's socket cancelled the effect, and reconnecting restored the surviving species and original cooldown.
- **Phone layout** testing at 390 × 844 exposed a chooser covering the player's cell. The portrait layout now puts shorter species cards above the center and keeps the joystick and ability controls accessible. The browser suite checks the card panel's actual bounds.

The browser encounters use arranged starting positions to exercise each interaction. Competitive balance, especially dash readability under Internet latency, still needs human matches on physical devices.

The running development site returned a healthy HTTP response, served the WebP atlas and accepted a version-2 guest through its WebSocket proxy. A fresh room's first snapshot contained a neutral player and 361 nearby food particles. The HTTP health contract and the arena wire protocol have independent versions.

## Verification

Vitest passed all 112 tests in 14 files. Playwright passed all 32 desktop and touch-emulated Chromium cases in 5.6 minutes, including online play for each species, offline evolution, insufficient dash mass and the portrait layout check. The suite captured menu, play and death at 1366 × 768, 1920 × 1080 and 390 × 844. The production build, strict type checking, lint and formatting passed.

## Reproduce

Run `pnpm dev` from the workspace root. Choose **Play sandbox**, open **Lab tools**, and set **Player mass** to 300 to try any form. A seeded reset starts another neutral life. For multiplayer, open **Play online** in two tabs and check the room ID on both. Use `pnpm test` for deterministic and socket checks, `pnpm test:e2e` for Chromium, `pnpm profile:bots` for the 15-minute seed, and `pnpm load:arena` for live room samples.
