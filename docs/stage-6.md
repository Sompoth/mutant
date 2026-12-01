# Stage 6 · Dynamic world events

Golden Rain and Black Hole run in the public arena and the local sandbox. Both hosts use the same seeded event scheduler, collision rules and mass ledger. [Stage 6 roadmap](../DEVELOPMENT_PLAN.md)

## Life balance and ability switching

| Form     | Ability       | Peak group mass to unlock |
| -------- | ------------- | ------------------------: |
| Predator | Rapid Dash    |                       150 |
| Titan    | Energy Shield |                       300 |
| Phantom  | Phase Shift   |                       500 |

Unlocks follow the highest total mass reached across all living cells this life. The first unlock opens the chooser. **Switch ability** reopens it, including cards for higher tiers and their requirements. Equipping a form also equips its passives. A switch costs no mass and requires the previous active effect to have ended. Every form uses the same outstanding cooldown deadline. A successful new cast starts that ability’s normal cooldown. Death and respawn reset the unlock track. A valid reconnect recovers the living owner's existing track.

Ordinary metabolism now consumes 0.2% of group mass per second down to a group floor of 10. At 40 starting mass with no pickups, a minute leaves 35.47. Each cell above 240 also loses 0.4% of its excess per second before species modifiers. These two rates are one-third of their Stage 5 values. [Balance configuration](../packages/game-config/src/index.ts)

## Schedule and geography

The host advances all deadlines in simulation ticks at 30 Hz. An independent seeded random stream selects the first event, time and region. The two event types then alternate. Each announcement schedules the next one 180–300 seconds ahead. A single controller per arena prevents overlap.

| Phase     | Player-visible behavior                                                           |
| --------- | --------------------------------------------------------------------------------- |
| Scheduled | The room has a deadline for the next announcement.                                |
| Announced | A 15-second warning identifies the event and its region on the minimap and field. |
| Active    | The announced area produces gold or applies gravity.                              |
| Ending    | The same rules continue for the last 5 seconds of active time.                    |
| Completed | Effects stop immediately. Players see a personal summary for 6 seconds.           |
| Cooldown  | A 20-second quiet period precedes the remaining wait until the next announcement. |

A region fits inside the arena with a further 120-unit margin. Black Hole placement excludes spawn-protected organisms. Joining and respawning also exclude the announced or active pull zone. If all 24 candidates conflict, the scheduler retries after 20 seconds. Development triggers can skip the ordinary waiting period. [Event configuration](../packages/game-config/src/world-events.ts)

## Golden Rain

The region is a disk of radius 620. Active time is 45 seconds including the ending phase. Each second the host can create four ownerless drops at points sampled uniformly across the disk. Each drop contributes 6 mass, three times an ordinary nutrient. Drops expire after 18 seconds. A region holds up to 64 live drops and creates up to 160 in total, for a maximum of 960 introduced mass.

The regular consumption pass awards each collected drop once. A shielded organism can collect it. A phased organism passes through it. Permanent food replenishment uses its own population count. Expiry, completion and cancellation remove all outstanding event drops from the spatial hash and account for their mass. The individual summary counts only successful collections and their actual mass.

## Black Hole

The pull radius is 700 and the danger radius is 170. Active time is 30 seconds including the ending phase. With distance `d` from the center and tick duration `dt`, inward speed increases by `160 × (1 − d / 700) × dt` inside the outer circle. The speed cap is 110 world units/second. An organism also has a cap at 55% of its mass- and form-adjusted steering speed. At the center and at the outer boundary the field adds zero displacement. Each displacement is limited by remaining distance and arena bounds.

1. Advance the event clock. Resolve player input, abilities, splitting and ejection. Integrate ordinary steering, dashes and impulses.
2. Add the inward displacement to each unprotected cell. In the core, drain 1.8% of its current mass per second, capped by the living group's remaining mass above 10. Then apply ordinary excess decay and update the spatial index.
3. Apply gravity to nearby nutrients. Integrate ordinary pellet motion and gravity before swept pellet–hazard collisions. The field moves food and pellets without changing their mass. Hazards continue with their existing impulses.
4. Resolve ordinary consumption, update peak mass and charge the scheduled metabolic tick. Environmental drain contributes to the existing decay ledger. Expiry and cancellation clear stored pull speeds immediately.

Shield and Phase Shift retain their ordinary PvP behavior and both feel gravity and core drain. Dash and split retain their displacement and can help escape. Fresh spawn protection exempts the organism from both field effects. A player's exposure increases once per tick when any unprotected cell is in the field. The summary includes only this exposure and mass the core actually drained.

## Presentation, AI and room authority

A banner, countdown, minimap ring and field markings show the event regardless of distance. Gold diamonds, the pink danger boundary and the dark center remain visible in reduced motion. The setting also removes field animation. Each event has separate warning and activation tones using the existing effects volume. Farmers approach advertised gold and pursue visible food. Hunters patrol event regions and react to visible prey. Survivors avoid the anomaly from the warning onward. All reactions use the existing staggered decision budget. Bots wait for a ready ability before changing an equipped form. Each bot builds its own input when regrouping, so an equipment decision applies only to that owner.

Arena wire protocol v3 includes the current public event and absolute deadlines on each snapshot. The room sends each owner only its own interaction totals. Newly visible nutrients arrive in full. Subsequent movement sends just the ID and position through normal visibility filtering, including the last position when the pull stops. Clients predict their own steering. The host resolves field forces, food collection and mass changes. Rejoining recovers the current phase, temporary bodies within range and the saved owner's totals. Leaving permanently discards that owner's records.

**Event tools** offers trigger, cancel and inspect in development. A trigger requests an event near the operator. The host chooses a valid position. Inspect returns the current phase and aggregate counts. Triggering requires an available slot. Cancellation executes the same cleanup as natural completion. Production rooms omit the command handler. Room-local event results expire after cooldown. Persistent currency and progression are scheduled separately.

## Implementation and reproduction

| Area                      | Source                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tuning and tiers          | [Event settings](../packages/game-config/src/world-events.ts), [species registry](../packages/game-config/src/evolution.ts)                                                                                                                                                                                                                                    |
| Simulation                | [Scheduler, gravity and individual results](../packages/simulation/src/world-events.ts), [arena step and mass transfers](../packages/simulation/src/arena.ts)                                                                                                                                                                                                  |
| Multiplayer and opponents | [Wire contract](../packages/shared/src/multiplayer.ts), [room authority](../apps/server/src/arena-room.ts), [interest snapshots](../apps/server/src/room-snapshot.ts), [AI decisions](../apps/server/src/bots/brain.ts)                                                                                                                                        |
| Client                    | [Session HUD state](../apps/client/src/game/session.ts), [network replica](../apps/client/src/network/replica.ts), [event HUD and map region](../apps/client/src/ui/WorldEvents.tsx), [ability chooser](../apps/client/src/ui/Evolution.tsx), [field rendering](../apps/client/src/rendering/event-field.ts), [audio](../apps/client/src/audio/arena-audio.ts) |

Run `pnpm dev` and open the sandbox or public arena. In the sandbox, **Lab tools → Player mass** can unlock the three tiers for a playtest. **Event tools** provides the 15-second warning and the same physics used in ordinary scheduled events.

Run `pnpm test` and `pnpm test:e2e` for correctness. Use `pnpm profile:events` for cleanup and `pnpm profile:bots` for the 15-minute AI seed. Both `pnpm load:arena --event=black-hole` and `pnpm profile:client --event=golden-rain` accept either event name for active room and production renderer measurements.

## Verification

The production build, strict type checking, ESLint and formatting passed. Vitest passed all 129 unit and integration tests across 16 files. Playwright passed all 36 desktop and touch-emulated Chromium scenarios in 8.2 minutes, including menu, gameplay and death captures at 1366 × 768, 1920 × 1080 and 390 × 844. The audio check measures real output on each bus and retains enough recent audio to capture a short action cue between rendered frames.

The deterministic suite covers schedule replay, unlock boundaries, cooldowns, forces at the center and edge, escape, abilities, protected spawns, single-credit pickups, mass conservation and repeated cleanup. For every phase of each event, WebSocket tests join a new guest and reconnect a previously connected owner while that guest observes the room. A separate two-client encounter verifies the switched form, retained eligibility after mass loss and original cooldown. Browser tests exercise the desktop controls and an emulated touch viewport, including gold collection, stealth in gravity and private summaries.

`pnpm profile:events` runs 120 alternating cycles with early cancellation and natural completion. It checks retained entities and event bookkeeping after every cycle, and samples the heap after explicit garbage collection.

On Windows with Node 20.18.0, the cleanup workload returned to 96 ordinary nutrients and one organism after each cycle. Peaking at 64 gold drops and 96 tracked pull speeds, it finished with zero event drops, pull speeds and participant records. Post-GC heap samples at cycles 30, 60, 90 and 120 were 5.93, 6.18, 5.93 and 5.91 MiB.

The 40-bot run on seed 1701 advanced 27,000 ticks. It recorded 101 changes of equipped form after the first choice, 1,243 ability activations and zero mass-balance error at the reported precision. The decision budget peaked at eight per tick. A regression test splits a bot, lets it change equipment while regrouping, and verifies that a second idle guest keeps its own form.

On the running development site, two separate v3 guests joined the same room through Vite's WebSocket proxy. Both observed the 15-second announcement, the same four gold drops at activation and their removal after cancellation. The proxied HTTP health endpoint also returned `ok`.

### Active room load

These 15-second loopback samples used real SDK clients and one authoritative room in the same Node process on an Intel Core i7-13700 with 31.7 GiB RAM. Every room had an active Black Hole, 6,400 ordinary nutrients and 64 hazards. The browser suite was stopped during these samples.

| Human clients | Living AI at end | Simulation ticks/s | Snapshots/client/s | Simulation tick p95 | Outbound KiB/s |
| ------------: | ---------------: | -----------------: | -----------------: | ------------------: | -------------: |
|            10 |               30 |              29.98 |              19.98 |             4.29 ms |         546.65 |
|            25 |               15 |              29.93 |              20.00 |             4.33 ms |       1,564.32 |
|            50 |                0 |              29.78 |              17.62 |             5.65 ms |       4,047.46 |

At 50 clients, snapshot delivery fell below the 20 Hz target. Event-loop delay at p95 reached 99.75 ms across the server and 50 SDK subscribers sharing one process. Production capacity under Internet latency needs a separate server and distributed clients.

### Production renderer

Chromium 159.0.8154.6 rendered the production build on High using WebGL through ANGLE and Direct3D 11 on a GeForce GTX 1050. Each sample measured roughly four seconds of steering in a live event.

| Viewport           | Golden Rain renderer FPS | Black Hole renderer FPS |
| ------------------ | -----------------------: | ----------------------: |
| 1366 × 768, DPR 1  |                     59.5 |                    59.2 |
| 1920 × 1080, DPR 1 |                     59.7 |                    60.0 |
| 390 × 844, DPR 2   |                     60.0 |                    60.0 |

Browser frame time at p95 was 16.9 ms in all six samples. The touch viewport used desktop GPU hardware. Physical phone thermals, mobile radios and competitive balance still need playtests.
