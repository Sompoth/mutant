# MUTANT.IO gameplay expansion

## Audit and measurement population

Measurements were collected on December 2, 2026. The reference is the local rollback tag `rollback/pre-gameplay-expansion` at `a931c61`. Its gameplay code matches the previous deployed release `332c901`. The existing four ability packs, per-life mass purchases, three counter-tools, deterministic simulation, bounded prediction manager, area-of-interest snapshots, single-event scheduler and PostgreSQL receipt ledger supplied the starting point. The expansion keeps those ownership boundaries. [Previous multiplayer verification](FINAL_MULTIPLAYER_PERFORMANCE_REPORT.md)

A read-only production aggregate over the preceding 30 days found 32 consented visit records. All 32 were internal and 19 reached a room. Median visible session time was 17 seconds and the mean was 20.25 seconds. The 87 finalized public life receipts had a median connected duration of 20 seconds and a mean of 135.68 seconds. A public life can end with a voluntary exit. Among lives lasting at least 30 seconds, the median of `(peak mass − 40) × 60 / connected seconds` was 129.73 mass/min. That measures growth to the recorded peak. Twenty-one receipts included at least one equipped form. Old receipts lack ability cast counts and first-evolution timestamps. The aggregate contains no public opt-in retention cohort.

The new nullable receipt fields count host-accepted casts and record seconds to the first successful evolution in each life. They preserve the distinction between old records, a life with zero casts and a life that never evolved. Early net growth, time to evolution and survival through actual elimination are also measured in the paired bot runs below.

## Feature milestones

| Milestone           | Player experience                                                                                                                                                                                                                                                                                                        | Authority and verification                                                                                                                                                                                                                                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bounty hunting      | One dominant human receives a 60-second contract. The board identifies the target even outside its top three. The minimap shows a coarse sector. An active survivor must collect five more nutrients.                                                                                                                    | Three distinct qualifying accounts are required for payouts. The host checks life age, food, identity, connection and the final kill. The marker disappears during concealment. A successful hunter is eligible for 32 XP and 8 coins, a survivor for 16 XP and 4 coins.                                                      |
| Branching evolution | Four root forms lead to three specialists. The live shop exposes the lineage, cost, charges, active time and requirements. HUD and keyboard/touch inputs remain available as the room advances.                                                                                                                          | Host-side peak, parent, current mass, stock and ability timers govern purchases. First acquisition costs mass. An owned, stocked form can be re-equipped that life. Permitted attributes and eligibility use the shared rules.                                                                                                |
| Counterplay         | A dash telegraphs its heading and its charging phase. Repulse Wave interrupts it. Disruptor breaks shell or spikes. Reveal Dust exposes a phase outline and aggressive actions break phase. Local starts, confirmed interruptions, active time and cooldown have distinct cues.                                          | A visual selection or cast cannot spend another owner's stock or authorize damage, absorption or protection. A same-tick counter preserves the spent charge and cooldown.                                                                                                                                                     |
| Arena objectives    | Treasure Vault rewards three actual cache pickups. The Broodheart takes twelve spent-pellet hits and telegraphs a five-second radial knockback. Two hits qualify a living contributor when it falls. Twin Gates move a whole group to a clear opposite exit. Crown Circle requires eight continuous uncontested seconds. | The existing scheduler admits one event, warns for 15 seconds, and rotates all six types. The arena owns temporary food, projectile consumption, clear exits, participation and completion. Public event credit uses the existing 8 XP formula and life payout. Each admitted account earns event credit once per room event. |
| Combat              | Final eliminations advance the life streak. Kills up to seven seconds apart build a multi-kill. Defeating the killer of the previous life marks revenge. A credible sustained pursuit followed by separation earns a Clean Escape. Collection shows personal streak, multi-kill and escape records.                      | Only final elimination receipts advance the chain. An active, independent public match can grant 8 XP and 2 coins for revenge. Duplicate kill/merge/death receipts are suppressed. Persistence excludes same-account eliminations from personal kill records.                                                                 |

The default contract requires three distinct human seats, a leader with at least 240 mass, 30 seconds alive and eight nutrients. Selection runs once a second. Contracts have a 45-second cooldown. Standings refresh every 500 ms. The target marker identifies one of 12 × 12 sectors. When the target becomes concealed, the next update clears the last disclosed sector. The hunter, target and qualifying witnesses must pass the public participation checks for a payout. [Bounty configuration](packages/game-config/src/field.ts)

The transaction that finalizes a public life also inserts its field grants, checks an unordered account-pair key per UTC day, limits survival to once per account/day and caps all field bonuses at four per account/day. Existing daily gameplay caps of 900 XP and 120 coins still apply. Private rooms run the objectives as practice. Durable grants settle on public-life completion. No client message accepts a payout, kill or purchase outcome. Spending in the cosmetic shop cannot improve gameplay. Three collaborating humans with independent accounts can still coordinate genuine play. The limits bound the durable return from such coordination.

## Balance and presentation

| Specialist | Parents and peak mass           | Strength                                                      | Cost of specialization                                                               |
| ---------- | ------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Lancer     | Predator or Spiky, 340          | 1.22× split impulse and an aimed 0.86 s rush                  | 1.30× merge time, 1.18× excess-mass decay, 0.32 s charge window and an 18 s cooldown |
| Bastion    | Titan, Spiky or Phantom, 460    | 1.12× defender mass ratio and a 3.4 s Anchor Shell            | 0.83× movement speed, 0.78× split impulse and a 25 s cooldown                        |
| Wisp       | Predator, Titan or Phantom, 420 | 1.11× movement speed, 0.82× merge time and a 1.55 s Slip Veil | 0.94× defender ratio, 0.83× split impulse and a 15 s cooldown                        |

Distinct colors, proportions and membrane markings reuse the organism atlas and field overlay. Particles, sound and motion continue to respect the selected graphics and motion preferences. The HUD keeps combat messages in the existing notification slot. Boss pulses, committed dashes and the crown's contested state are visible to the players who can respond to them. [Art and audio provenance](docs/asset-register.md)

The ordinary absorption ratio remains 1.25, movement speed scales with mass to the power −0.22, split cooldown is 0.27 seconds, and base merge time is 10 seconds plus 0.28 seconds per square root of mass. Spawn protection retains its three-second default. Metabolism adds 0.15% per second on group mass above 1,200, distributed across all surviving cells in proportion to mass. This charges a 2,000-mass group an extra 1.2 mass/s regardless of how many pieces it has. The simulation records both ordinary and marginal decay in the same mass ledger. [Balance configuration](packages/game-config/src/index.ts)

Bounties, boss HP, territory ownership, combat records and teleports settle on the server. Gate contact and mutation selection get provisional audiovisual cues in the existing prediction ledger. The client retains the host position and equipped form until confirmation. The gates invalidate position history at transit. Unchanged public event descriptions and private objective progress do not transmit repeatedly. [Architecture](docs/architecture.md)

## Paired gameplay measurements

Each run lasted 900 simulated seconds at 30 Hz with 40 normal bots on the same seeded public map. The growth column samples net mass at age 30 seconds. Survival includes only lives ending in elimination. Evolution time includes lives that reached their first form. The arrow pairs the tagged baseline with the expansion.

| Seed | Median growth, mass/min | Median survival, s | Median first evolution, s | Confirmed casts | p95 leader share | Distinct leaders | Longest tenure, s |
| ---- | ----------------------- | ------------------ | ------------------------- | --------------- | ---------------- | ---------------- | ----------------- |
| 1701 | 198.544 → 200.143       | 150.733 → 213.467  | 33.467 → 32.2             | 525 → 663       | 10.6% → 8.4%     | 15 → 20          | 224 → 112         |
| 431  | 199.076 → 192.693       | 129.467 → 157.2    | 31.967 → 32.833           | 481 → 673       | 9.9% → 8.8%      | 16 → 16          | 155 → 240         |
| 7221 | 194.956 → 194.956       | 202.367 → 143.2    | 32.467 → 31.4             | 482 → 673       | 11.8% → 10.1%    | 13 → 17          | 331 → 147         |

The initial expansion seeded at 1701 produced 13.9% p95 leader share. The bot regressions showed a threatened bot buying a specialist instead of firing its ready defense. Giving the ready defense priority brought that seed to 8.4%. In the final three pairs, the median time to evolve stayed near 32 seconds and all six mass ledgers balanced. No protected bot died. Peak dominance declined at the 95th percentile in all three pairs, while seed 431 had a longer single leader tenure. These runs measure bot play and cannot establish a change in human retention. [Reproducible workload](tests/performance/bot-arena.ts)

Within two seconds of a manual split, baseline bots absorbed a rival cell in 204 of 381 split starts (53.5%). Expansion bots did so in 222 of 406 (54.7%). Median elapsed time from split to the next measured merge was 16.90 → 16.77, 17.47 → 17.37 and 17.60 → 16.37 seconds across the three seeds. The bots used Lance Rush 149 times, Anchor Shell 148 times and Slip Veil 298 times. Bastion scored seven final eliminations across the three runs, compared with 33 as Lancer and 49 as Wisp. Form selection and time equipped differed, so those counts describe use and do not establish win rates.

## Two-browser WAN verification

Two independent Chromium contexts joined the same local authoritative room through a disposable Linux `tc netem` TCP proxy. It applied half the requested RTT per direction, jitter up to 16 ms and 3.3% random packet loss. They used the regular shop to specialize and a physical keyboard event to cast. The host arranged a gate away from the players and advanced the announcement timer. Ordinary steering entered it. Both browsers saw the public gate indicator. Each run recorded one gate cue, one authoritative transit and one charge spent. The presentation clock sampled the first drawn ability frame and the first draw containing the server confirmation separately.

| Target RTT (ms) | Browser RTT sample (ms) | Browser jitter (ms) | Local cast (ms / frames) | Confirmed at browser (ms) | Dropped packets / retransmissions |
| --------------- | ----------------------- | ------------------- | ------------------------ | ------------------------- | --------------------------------- |
| 20              | 41                      | 14.1                | 1.7 / 1                  | 102.7                     | 16 / 5                            |
| 50              | 83                      | 15.0                | 1.9 / 1                  | 120                       | 15 / 10                           |
| 100             | 156                     | 29.9                | 2.3 / 1                  | 228.5                     | 21 / 9                            |
| 200             | 233                     | 20.0                | 1.9 / 1                  | 286.7                     | 21 / 13                           |
| 350             | 530                     | 13.8                | 2.7 / 1                  | 490.2                     | 25 / 17                           |
| 500             | 587                     | 46.7                | 2 / 1                    | 564.4                     | 28 / 15                           |

The table uses the isolated final release run. The browser RTT sample includes TCP recovery and host scheduling. An earlier six-profile run alongside the browser suite also displayed all six casts on their first frame, with local feedback at 3.2–22.1 ms and confirmations at 167.9–795.7 ms. Both runs recorded exactly one cue and one host transit per gate entry. [WAN driver](tests/performance/interaction-latency.ts)

The independent movement and collision driver repeated all six paths. The reference column in each response pair comes from the archived protocol-11 run on this workstation. Motion and split timings measure the first visible local response. The other measurements are from the expansion run.

| Target ms | Measured RTT ms | Move ms   | Split ms  | Snapshots/s | Mean snapshot B | p95 jitter ms | Interpolation underruns | Drops / retransmits |
| --------- | --------------- | --------- | --------- | ----------- | --------------- | ------------- | ----------------------- | ------------------- |
| 20        | 40              | 3.3 → 2.9 | 5 → 8.6   | 19.17       | 142.23          | 20.29         | 0                       | 41 / 21             |
| 50        | 85              | 1 → 2.9   | 10 → 8.2  | 19.63       | 136.05          | 18.15         | 1                       | 40 / 25             |
| 100       | 142             | 1.2 → 2.8 | 6.8 → 7   | 19.9        | 139.43          | 25.34         | 1                       | 40 / 25             |
| 200       | 228             | 0.8 → 5.3 | 6.8 → 5.7 | 19.54       | 139.65          | 38.08         | 1                       | 35 / 21             |
| 350       | 393             | 0.8 → 1   | 6.7 → 2.2 | 19.35       | 139.82          | 68.23         | 3                       | 58 / 40             |
| 500       | 589             | 7.4 → 1   | 8.8 → 2.6 | 19.95       | 133             | 62.85         | 3                       | 56 / 33             |

Both guests exercised normal steering, stopping, split, merge, food, ability activation, enemy absorption and respawn. Across 426 matched pursuit draws, both screens showed zero unsupported contacts. Stop backstep and final stop error were zero on all six runs. The worst p95 local correction was 0.06 arena units. Pausing rendering left fixed-step prediction and remote interpolation running in every profile. Each of the four discrete actions reached the host exactly once. Peak observed client send queue was 74 B and server send queue was zero. High-latency runs still showed interpolation underruns. [Movement and collision workload](tests/performance/browser-network.ts)

### Exact mass and lifecycle verification

An early 350 ms run reported a 45.806-unit mass mismatch. The old verifier retained the most recent batch sample for each simulation tick. A fixture may resize a cell between two sends in that tick, and a batch can skip a seat. A controlled example sent masses of 140 and 180 at one tick, producing a 40-unit false discrepancy with the old lookup. The original failed row did not retain its transmission stamp. The revised test pairs each accepted browser receipt with its precise server send timestamp, owner and tick. It compares the ID and mass of every owned cell as well as group mass.

Two independent sockets passed a 131-transmission probe. An additional two-browser run matched **6,246 accepted snapshots** at 100, 350 and 500 ms RTT under kernel-level jitter and loss. All six client histories had zero individual-cell mass error, zero group mass error, zero duplicate body rows or display IDs, and zero pending predictions and inputs at rest. Each simultaneous food contest had exactly one winner. Maximum floating-point error in the authoritative arena mass ledger was 2.274 × 10⁻¹³ units. On each run, the disconnected guest recovered the same seat and cell IDs while the other guest stayed in the room.

| Target RTT ms | Actor + observer receipts | Hazard local / host ms | Eject local / host ms | Ability local / host ms | Split local / host ms | Enemy absorption draw / host ms | Reconnect draw / host ms | Held eject drawn / accepted |
| ------------- | ------------------------- | ---------------------- | --------------------- | ----------------------- | --------------------- | ------------------------------- | ------------------------ | --------------------------- |
| 100           | 820 + 773                 | 4.1 / 245              | 4.9 / 178.7           | 7.5 / 212.9             | 2.1 / 154.9           | 158.2 / 154.9                   | 1206.6 / 1196.2          | 7 / 7                       |
| 350           | 1135 + 1073               | 2.4 / 572.9            | 3.7 / 754.5           | 2.1 / 400               | 2.4 / 439.5           | 440.9 / 439.5                   | 3039.9 / 3031.1          | 8 / 8                       |
| 500           | 1260 + 1185               | 1.5 / 652.9            | 2.8 / 627.6           | 5.7 / 737.3             | 5.5 / 535.4           | 541.3 / 535.4                   | 4076.4 / 4065.5          | 7 / 7                       |

“Host” in this table is the time at which the browser observed the authority’s receipt. The attacker first saw enemy absorption after confirmation on all three paths. Food and pellet growth were already visible by nominal contact. Each manually initiated ejection and cast appeared on its first rendered frame. The three counter-tools produced one audiovisual cue per activation. The 500 ms run recorded 180 dropped packets and 104 TCP retransmissions. [Lifecycle verifier](tests/performance/final-lifecycle.ts)

## Touch browsers and effects

The matched 390 × 844, DPR 2 runs used the high preset and the same active Golden Rain workload on the GTX 1050. The host observed a split, repeated ejections, growth, fracture, ability activation and all three counter-tools on each run. The WebKit port reported its GPU as “Apple GPU” through the browser API.

| Browser                          | Average FPS | 1% low FPS  | p95 frame ms | Longest frame ms | Main-thread measurement                                                                |
| -------------------------------- | ----------- | ----------- | ------------ | ---------------- | -------------------------------------------------------------------------------------- |
| Chromium 159, Pixel 7 emulation  | 60.0 → 60.0 | 59.2 → 59.0 | 16.8 → 16.8  | 16.9 → 17.1      | Zero ≥50 ms long tasks on both runs                                                    |
| WebKit 27.2, iPhone 13 emulation | 32.7 → 30.5 | 18.4 → 12.1 | 45 → 47      | 62 → 92          | Timer fallback counted zero ≥50 ms stalls in both runs, maximum timer delay 35 → 41 ms |

A second matched pair averaged 38.1 FPS on both WebKit builds. The 1% low changed from 22.2 to 25.2 FPS, p95 frames were 33 ms on both, and the longest frame changed from 53 to 46 ms. Neither pair reached 60 FPS on this port. The direction of the 1% low difference varied between pairs. This port lacks the Long Tasks API, so the fallback measures timer scheduling delay. Both WebKit runs observed one caught SDK WebSocket constructor probe followed by a working socket and the full action sequence. In a separate expansion run, desktop Chromium rendered an active Broodheart fight at 1920 × 1080 with 60.0 FPS, a 58.8 FPS 1% low, a 16.8 ms p95 frame and zero long tasks. [Browser effects workload](tests/performance/profile.ts)

## Local multiplayer capacity

Both sets of measurements used Node 20.18, Chromium 159.0.8154.6, an i7-13700 and a GTX 1050. Each capacity level ran for 15 seconds after warm-up. A dedicated authority, one or two independent browser contexts at 1440 × 900, and a separate socket for every remaining seat took part. The seed, bot-fill target of 40, visible-area replication, control inputs and 30/20 Hz clocks used the previous release's exact driver. The reference numbers come from the archived protocol-11 release run on this machine. The expansion ran locally from production bundles built at `6c5be67`. The subsequent `c2889f0` guard changes eligibility only on the final boss hit. Database-backed accounts were exercised in a separate workload.

| Guests | Server Hz     | Tick p95 ms | All-seat snapshot batch p95 ms | CPU, % of one core | RSS MiB         | Event-loop p95 ms |
| ------ | ------------- | ----------- | ------------------------------ | ------------------ | --------------- | ----------------- |
| 1      | 30.06 → 30    | 2.53 → 3.14 | 1.53 → 2.13                    | 13.27 → 11.52      | 104.48 → 98     | 16.04 → 16.2      |
| 2      | 29.96 → 30.02 | 2.73 → 2.75 | 2.59 → 2.73                    | 8.7 → 12.01        | 98.05 → 97.06   | 16.02 → 16.09     |
| 10     | 30.05 → 29.97 | 2.2 → 2.92  | 6.83 → 7.74                    | 17.86 → 16.54      | 102.11 → 100.68 | 15.97 → 15.99     |
| 25     | 30.04 → 30    | 2.3 → 2.48  | 11.34 → 15.11                  | 25.24 → 25.56      | 107.11 → 103.46 | 15.9 → 16.1       |
| 50     | 30.09 → 30.05 | 3.03 → 4.07 | 19.91 → 30.27                  | 44 → 55.35         | 161 → 160.3     | 19.51 → 24.64     |

| Guests | Incoming kB/s | Outgoing kB/s     | Mean received snapshots/s | Worst browser p95 frame ms | Lowest browser 1% low FPS |
| ------ | ------------- | ----------------- | ------------------------- | -------------------------- | ------------------------- |
| 1      | 0.32 → 0.28   | 19.66 → 19        | 19.97 → 20.04             | 17.2 → 17.4                | 53.76 → 46.32             |
| 2      | 0.92 → 0.53   | 33.92 → 21.09     | 19.99 → 20.02             | 17.1 → 17.3                | 54.38 → 53.02             |
| 10     | 8.83 → 8.03   | 273.43 → 243.84   | 20.01 → 20.05             | 17.1 → 17.3                | 56.27 → 52.36             |
| 25     | 22.08 → 22.2  | 854 → 985.93      | 20.01 → 19.95             | 17.1 → 17.1                | 56.47 → 55.04             |
| 50     | 44.45 → 45.07 | 2431.67 → 2527.48 | 20.03 → 19.83             | 17.2 → 17.3                | 55.19 → 53.33             |

All nine expansion browser samples averaged 60.00–60.01 FPS. Both releases recorded zero browser long tasks over 50 ms and zero server tick overruns in these windows. All final expansion panels showed zero pending predicted interactions and empty client and server WebSocket queues. Outgoing bytes include the entire room. The slowest expansion client at 50 seats received 19.83 snapshots/s. The 50-seat snapshot batch and CPU figures increased, although the target delivery cadence held. [Capacity driver](tests/performance/final-capacity.ts)

A second experiment ran the two busiest levels back-to-back for 30 seconds on the tagged source and final candidate. The expansion maintained its clocks at both levels. Its p95 batch was 1.30 ms lower at 25 seats and 6.23 ms higher at 50. In the 50-seat case the outgoing byte rate was slightly lower, so extra transmitted bytes alone do not explain the timing. Both clients continued rendering at 59.97–60.00 FPS with zero long tasks and no tick overruns.

| Guests | Tick p95 ms | Batch p95 ms  | CPU, % of one core | RSS MiB         | Event-loop p95 ms | Delivered snapshots/s | Outgoing kB/s     |
| ------ | ----------- | ------------- | ------------------ | --------------- | ----------------- | --------------------- | ----------------- |
| 25     | 3.1 → 3.09  | 13.97 → 12.67 | 30.1 → 28.28       | 121.43 → 109.53 | 16.1 → 16.38      | 20 → 19.96            | 919.42 → 870.22   |
| 50     | 3.05 → 4.08 | 21.51 → 27.74 | 38.68 → 48         | 145.62 → 161.84 | 19.86 → 23.92     | 19.9 → 19.68          | 2220.06 → 2202.56 |

A density-controlled comparison kept the same 6,496 entities and 50 subscriber positions for 250 batches. The largest view contained 730 bodies. p95 interest selection fell from 7.815 to 7.299 ms. An unchanged frame remained 24 bytes, and the same moving-cell workload encoded to exactly 191,682 bytes per 50-seat batch on both releases. Initial baselines averaged 19,435.46 → 19,443.46 bytes. The repeatable 50-seat cost increase occurred in the live mixed-client workload. These measurements do not isolate its remaining cost to a particular function. [Identical-body benchmark](tests/performance/interest.ts)

## Regression and storage checks

Each milestone ran its focused regression tests before the next gameplay change. Some suites exercise common simulation and transport code, so the counts overlap.

| Change                           | Executed checks                                                                                                    |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Life telemetry                   | 6 cases covering the new nullable fields and finalized lives                                                       |
| Bounty contract and grants       | 22 cases covering eligibility, claim idempotency, concurrent settlement and existing economy behavior              |
| Mutation tree                    | 18 cases covering prerequisites, inventory, passive attributes and the shared simulation                           |
| Offensive counterplay            | 146 simulation and prediction cases                                                                                |
| Four new objectives              | 23 lifecycle, participation and replication cases, including two real sockets through all six phases of each event |
| Combat records and anti-farming  | 11 focused life/database cases, followed by 134 integrated combat cases                                            |
| Mutation and gate reconciliation | 186 combined prediction, simulation and network cases, including delayed and rejected actions                      |

A three-account fixture finished a bounty through the real guest room and finalized the life in PostgreSQL. Exactly one hunter grant committed. Separate concurrent and replay fixtures verified duplicate suppression across rooms. The shared ledger covers source replay, unordered account pairs, concurrent spending, currency ceilings, equipped inventory and reconnect. On a separately migrated schema, the tagged old writer and the candidate each wrote a life. A repeated candidate receipt left the wallet at 6 coins and 28 XP, with one escape, the same equipped inventory and zero ledger discrepancies. The older receipt kept null cast and evolution telemetry.

The 120-cycle event cleanup profile returned to 97 permanent entities, zero live event drops and zero participants. Final post-GC heap samples were 6.42, 6.47, 6.17 and 6.10 MiB. The peak was 64 event drops and 96 tracked moving entities. [Event stress workload](tests/performance/world-events.ts)

Touch testing exposed a mutation-shop header that consumed more than half the narrow viewport. The header and stage switch now share a row. The expandable mutation guide exposes every specialist’s trade-off and cooldown on a narrow viewport. Reconnecting at a portal exit also exposed a second provisional entry cue. The private progress delta now carries the host cooldown tick and the replica restores contact on a baseline or transit receipt. The grant, host position and private objective progress settle on the authority. A final boss-life regression verified that a contributor who dies after spending the qualifying pellets receives no completion credit. The dedicated objective suite passed all 16 cases after this check.

The complete isolated desktop and touch Playwright run passed 73 tests in 13.3 minutes. The configuration skips its desktop pointer-focus test on touch. It exercised both menus, actual arena play, all seven forms, all six world events, death, reconnect, cosmetics and persistence. Menu, arena and death captures covered 1366 × 768, 1920 × 1080 and 390 × 844. The first combined browser and profiling run had nine failures. Isolating the GPU checks, compacting the narrow-screen shop and making the objective fixtures explicitly control phase and contention resolved the reported failures.

After the narrow-screen guide and bounty wording changed, all 432 deterministic, socket and database tests in 33 files passed. Formatting, lint, strict type checking and the production build passed. A further 16 desktop and touch browser cases exercised the final selection UI, all seven forms, private inventory and offline practice. The specialist cases opened the traits guide and verified the visible trade-off and cooldown. Six further desktop and touch presentation cases passed on the final revision, including canvas sizing, input, graphics settings, motion preferences and actual audio voices. The local captures are under `.tools/gameplay-captures/`.

## Reproduction

Run the normal workspace gates against an isolated local PostgreSQL fixture. The bot command accepts seeds 1701, 431 and 7221. For a paired historical bot run use the same metric collector against the tagged simulation and bot controller. The network impairment driver starts an ephemeral loopback Docker proxy and reads the Linux packet-drop and retransmit counters.

```sh
pnpm db:up
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e
pnpm profile:events
pnpm profile:bots --seconds=900 --seed=1701
pnpm profile:interactions 20 50 100 200 350 500 --field --netem
pnpm profile:latency 20 50 100 200 350 500 --netem
pnpm profile:final 100 350 500
pnpm profile:interest
pnpm load:multiplayer '--counts=1,2,10,25,50' --seconds=15
pnpm profile:client --effects --mobile --timing-only
pnpm profile:client --effects --webkit --timing-only
pnpm profile:client --effects --1080p --event=world-boss --timing-only
```

## Interpreting the results

Human retention, repeat visits and the appeal of the new objectives require an opted-in public cohort after release. The existing visit records all came from internal sessions. Three repeatable bot populations supply a gameplay balance baseline and reveal seed-dependent outcomes. The bounty rules exclude same-account grants, require active witnesses and limit repeat rewards, while coordination between independently operated qualifying accounts remains possible.

The capacity tests use loopback on the workstation. The 50-seat room overrides the production 25-seat limit for a stress test. The previous production release sustained 25 people on one external route. Its 50-seat single-route soak lost connections, while a two-route run completed. This expansion has no production capacity result. The mobile checks use real browser engines and emulated touch viewports on a desktop GPU. Physical phones, thermal behavior and carrier networks remain unmeasured. [Previous production topology and results](FINAL_MULTIPLAYER_PERFORMANCE_REPORT.md)

## Rollback and release scope

The release candidate is `d693cbc8401d7c79d715491538e1bf5539155d80` (protocol 12). Its last commit adds the accessible traits guide, clarifies the bounty notice and strengthens the test probes. The local source tag is `rollback/pre-gameplay-expansion` at `a931c6156bad18e5b770282f83339bb1ab7cf3c6`. The previous production image revision is `332c9013e7df14547826426fef310b9075e8a354`. All five files in its local release package matched the SHA-256 manifest. The archived images digest is `85812cf7329394bf649eb2daa0aa3f5bc0b394e764132f6b674ec90b7a1a65ab`.

The two candidate images report Linux/amd64 and the complete candidate OCI revision. All five files in the new release manifest passed independent SHA-256 verification. The 108,507,136-byte exported image archive has SHA-256 `bf73e4a8f1fe282535dc4a1d4096aa532cf1c0392c7faba8bd496486c2decb13`.

An isolated local rehearsal started those exact images with fresh PostgreSQL 16, an internal TLS certificate and Caddy bound to loopback. All three containers passed readiness. Two independent guests obtained separate secure cookies, joined the same room over WSS, confirmed Reveal Dust and recovered a reserved seat. The measured 5.56-second window delivered 30.06 simulation ticks/s and 19.98 snapshots/s. Development grants and external metrics were inaccessible through the gateway. The temporary stack and its volumes were removed. The Hetzner cutover and public verification require release approval. [Paired-image check](tests/deployment/online.ts)

Migrations 3–5 add nullable life telemetry, a field-grants table and nullable combat records. Older receipts retain their original XP, balances and inventory. At an approved cutover, use the existing backup and pending-receipt procedure before activating the paired protocol-12 images. For an image rollback, drain or retain the protocol-12 receipt outbox for its compatible writer, activate the paired previous images and check readiness, guest join, reconnect and ledger reconciliation. Keep previously committed gameplay rewards. The old client and room use protocol 11. [Deployment and recovery procedure](docs/deployment.md)
