# Stage 10.6: Seasonal events and competitive ranked rewards

Stage 10.6 adds server-scheduled seasonal events and end-of-season ranked rewards. Both reuse the existing world event controller, competitive ratings, season calendar, XP journal and append-only ledger. No event changes ranked arenas or matchmaking, and nothing in an event can be bought. Not deployed and not committed.

## What was reused

- **World events.** Each arena already runs one fixed-tick event controller with a seeded random stream, a drop path for event food, participation reports and cleanup. Seasonal events change only which kinds it schedules and how often. Void motes are ordinary event drops.
- **Life receipts.** Public Endless lives already produce a host-authored receipt. It now also carries gold collected, world-boss hits and seconds inside a black hole's pull.
- **Ranked history.** `competitive_ratings` holds each account's archived rating per season and mode. `competitive_history` records every rated result and every reversal.
- **Rewards.** `changeBalance` and `awardXp` post idempotent ledger and XP journal entries keyed by reason and source. Profile row locks serialize every claim.
- **Lobby.** The existing Featured events rail card and dialog now lead with the seasonal schedule. The arena event guide stays below it.

## Seasonal event framework

An event definition holds:

- an ID, name and theme
- a description and an announcement
- UTC start and end times
- supported modes and eligibility (minimum account level, verified account)
- optional arena rules (featured event kinds, interval scale, void motes)
- up to six objectives, each with a metric, target, XP and coins
- a completion rule (objectives required, XP, coins, earned designs)
- featured designs and player-facing rules

Definitions live in the `seasonal_events` table and are immutable. `validSeasonalEvent` checks every field before storage. An event covers either public Endless or ranked modes, never both. Arena rules apply only to Endless events. Ranked events must require a verified account. Objectives must use metrics that match the event's modes. Completion items must be earned-only event designs. Events last at most 28 days. Each objective and completion reward pays at most 500 coins and 2,000 XP.

Operators change the schedule without a rebuild:

- `pnpm events:template <file> <UTC midnight>` writes the four initial events as a draft file.
- `pnpm events:schedule <file>` stores one definition or a list, all or none. Scheduling an identical definition again is a no-op. A different definition with an existing ID is refused, as is an Endless event that overlaps another arena event.

Migration 16 creates the tables and seeds the four events from the next UTC day.

The server owns activation. Status (upcoming, active or ended) comes from the server clock at each request. A public Endless room reads the live arena event every 30 seconds. It applies the featured kinds and interval scale from the next scheduled arena event, so a running event always finishes as it started. When the window closes, the room returns to the standard rotation.

## The four events

| Event               | Window     | Arena rules                                                        | Objectives                                                                                 | Completion                                                                          |
| ------------------- | ---------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| Golden Harvest      | Days 0–7   | Golden Rain and Treasure Vault only, 0.75 × interval               | Collect 60 golden particles; take part in 4 Golden Rain events; complete 2 Treasure Vaults | 3 objectives: 20 coins, 80 XP, Harvest Sigil                                        |
| Mutation Invasion   | Days 7–14  | Broodheart (world boss) and King of the Arena only, 0.8 × interval | Land 12 hits on a Broodheart; qualify in 3 Broodheart events; play 5 active public lives   | 2 objectives: 20 coins, 80 XP, Invasion Crest                                       |
| Void Awakening      | Days 14–21 | Black Hole and Portals only, 0.8 × interval, void motes            | Spend 90 s inside a black hole's pull; collect 30 motes or gold; survive 3 black holes     | 3 objectives: 20 coins, 80 XP, Void Sigil                                           |
| Ranked Championship | Days 0–21  | None. Ranked rules unchanged                                       | Finish 10 ranked matches; win 5; reach a 1200 rating                                       | 2 objectives: 30 coins, 120 XP, Championship Laurel. Level 3 and a verified account |

- **Golden Harvest** uses the existing Golden Rain and Treasure Vault drops. Collection counts the gold the host credits to the collector.
- **Mutation Invasion** uses the existing world boss. A hit counts only when the room confirms that the player's pellet struck the core. Qualification uses the boss's existing minimum-hit rule. Contribution is the host's own hit count, so no client value is trusted.
- **Void Awakening** adds valuable motes to a running black hole. Each 2-second wave places up to 3 motes in the ring between 220 and 560 units from the center, which is inside the 700-unit pull but outside the 170-unit draining core. At most 18 are live and 54 are spawned per black hole. Each lasts 12 s. Motes use the event drop path, so collection, expiry, drain and cleanup are already accounted for in the mass ledger. Reaching them means entering the pull. The theme adds a violet vignette.
- **Ranked Championship** counts finished, unreversed ranked matches inside the window. Invalidated matches stop counting when they are reversed. The arena, matchmaking and rating rules are those of every ranked match.

An event's progress is computed on demand from public life receipts or competitive history inside its window. A claim locks the profile, checks eligibility and completion, inserts one `seasonal_event_claims` row per account, event and reward, and posts `seasonal-event` coins and XP keyed by `event/reward`. A repeated or concurrent claim pays nothing. Rewards stay claimable for 72 hours after the end. Earned event designs never enter a storefront collection.

The objectives are deliberately modest. A full Endless event pays at most 59 coins and 240 XP. That is about 11 minutes of the measured 308 coins an hour against AI, spread over a week. Its value is the earned design.

## Seasonal ranked rewards

Ratings can still change after a season ends while matches already in progress settle. The ranked lease is about 12 minutes. Settlement therefore waits 60 minutes after the season's end. Every server process settles at start-up and every 10 minutes. Operators can run `pnpm ranked:settle`. Each season and mode is settled once: an advisory transaction lock serializes settlers, and a `ranked_season_settlements` row marks the mode done before any reward is written.

**Placement requirements:**

- At least 10 legitimate matches in the season and mode. A legitimate match is completed and has no reversal.
- At least 3 distinct opponents.
- Only the first 3 matches against the same opponent, or the same opposing team, count. Two friends farming each other cannot reach the minimum, and later repeats cannot raise it.

The tier comes from the final archived rating and the ranked rank floors:

| Tier        | Rating     | Coins | Badge                  |
| ----------- | ---------- | ----: | ---------------------- |
| Bronze      | below 1000 |    20 | Bronze Competitor      |
| Silver      | 1000       |    35 | Silver Competitor      |
| Gold        | 1200       |    55 | Gold Competitor        |
| Platinum    | 1400       |    80 | Platinum Competitor    |
| Diamond     | 1600       |   110 | Diamond Competitor     |
| Master      | 1800       |   150 | Master Competitor      |
| Grandmaster | 2000       |   200 | Grandmaster Competitor |

Each reward writes an immutable `ranked_season_rewards` row, a `ranked-season` ledger credit keyed by `season/mode` and the tier's badge. A badge earned in two modes is one inventory item. Ratings, history and earned designs are never removed. The season archive shows each settled reward next to the rating it came from. `pnpm db:reconcile` checks every event claim and ranked reward against its ledger entry and inventory.

**Collusion limits.** These rules address farming and collusion that use repeated pairings. Rated results already come only from the server-run ranked queue, which picks opponents, and from authoritative match outcomes. The rules do not detect a ring of many accounts that each play the others only a few times. Ratings from such games still move slowly, and an operator can void such matches with `ranked-void` before settlement.

## Event interface

- The lobby overview includes the public schedule: events from 72 hours ago through the next 14 days, with the server time. The rail card shows the live event's name and real remaining time ("6d 22h left").
- The Featured events dialog groups events into Active, Upcoming and Recently ended. Each card shows:
  - original artwork and its status with a countdown from the server time
  - its UTC window and featured arena kinds
  - one Play button per mode
  - the player's objective progress bars and claim buttons
  - the completion reward with the design preview
  - a Rules and eligibility section
- A Play button is enabled only when the server reports the mode as available, the event is active and the account is eligible. Otherwise it is disabled and the reason is shown next to it. An unavailable or upcoming event is never offered as playable. Play selects the mode in the lobby and closes the dialog.
- In a public Endless room during an event, the arena shows a theme vignette that ignores pointer input, and a status line with the announcement for 10 seconds, then the event name.

Screenshots for the desktop and mobile projects are in `docs/screenshots/stage-10-6`: `*-events.png` (the dialog) and `*-events-arena.png` (the arena with the Golden Harvest theme).

## Competitive fairness and prediction

- Ranked Duel rooms run with world events off. `setFeature` ignores a controller whose events are off, and ranked and private rooms never read the schedule. A test asserts both.
- Seasonal rules only choose among existing event kinds and change their spacing. Void motes are host-owned event food, like Golden Rain drops. Clients already receive event food and state through the visibility-filtered frames and do not predict events. Movement prediction, interpolation and absorption are unchanged.
- The `season-event` notice is presentation only. The client validates it and keeps only an ID, name, theme and announcement.
- All rewards are server-authoritative. Claims name only the event and reward ID. The server reads progress from its own records.

## Measurements

`pnpm profile:seasonal`: seed 1701, 900 simulated seconds per run, 40 normal bots, Node v20.18.0, Intel i7-13700, Windows 11.

| Run               | Events                  | Mean tick |      p95 |      p99 | Peak live drops | Black-hole frame |
| ----------------- | ----------------------- | --------: | -------: | -------: | --------------: | ---------------: |
| Standard rotation | black hole, vault, boss |  1.235 ms | 3.179 ms | 6.694 ms |               9 |          1,713 B |
| Golden Harvest    | 2 rain, 2 vault         |  1.109 ms | 2.472 ms | 5.542 ms |              64 |                — |
| Mutation Invasion | 2 boss, 2 king          |  1.110 ms | 2.535 ms | 5.804 ms |               0 |                — |
| Void Awakening    | 2 black hole, 2 portals |  1.075 ms | 2.615 ms | 5.663 ms |               9 |          1,688 B |

- **CPU.** No event raised the tick cost. The first run also carries JIT warm-up, so its higher mean is an upper bound. Golden Harvest reaches the existing 64-drop cap more often because rain is more frequent. That cap and its cost are unchanged since Stage 6.
- **Network.** A seat at the edge of a black hole receives the same frame size with motes as without. Motes replace no other traffic and stay within the existing drop cap. The `season-event` notice is 152–158 bytes. It is sent when an event starts or ends and once per ready client. No other wire message changed.
- **World event profile.** `pnpm profile:events` still passes: 120 cycles, peak 64 drops and 96 moving bodies, then 0 live drops after every cycle. Heap was 6.5–6.9 MiB after garbage collection with no growth.
- **Rendering.** The arena theme is one fixed, non-interactive element with a static CSS gradient and no per-frame script. The lazy SeasonalEvents chunk is 7.29 kB of JavaScript and 2.89 kB of CSS. The arena theme CSS is under 1 kB in the main bundle.

## Tests

- `packages/simulation/test/seasonal-events.test.ts` (5):
  - Featured rotation uses only featured kinds and alternates between them. Clearing the feature restores the standard rotation.
  - A controller with events off ignores the feature.
  - Void motes start inside the ring, stay bounded by the live and spawn caps, are placed identically for the same seed and are gone after the event.
  - The mass ledger balances on every tick. An ordinary black hole has no motes.
  - A collected mote counts as event gold.
- `apps/server/test/life-credit.test.ts` (1 new): per-life gold and black-hole seconds come from host reports. A respawn in the same event does not inherit the previous life's counts.
- `apps/server/test/seasonal-events.test.ts` (6):
  - Definition validation.
  - Scheduling from stored definitions, activation and expiry on server time, refusal of overlapping arena events.
  - Authoritative participation inside the window, and each reward paid once under concurrent claims.
  - Championship eligibility, counting only unreversed matches.
  - Ranked settlement: nothing before end + 60 minutes, concurrent settlers paying exactly once, tiers, the per-opponent cap and the distinct-opponent minimum.
  - HTTP: 401 without a session; 400 for a bad ID or extra fields; 409 for incomplete; 404 for unknown; 200 for a claim; reconciliation.
- `apps/server/test/seasonal-room.test.ts` (1, real WebSockets): two independent clients in a public Endless room both receive the server's notice, and the room applies the event's arena rules. A reconnecting client receives it again without changing the room. A private room never hears it and keeps the standard rotation.
- `tests/browser/seasonal-events.spec.ts` (desktop and mobile):
  - The rail card with real remaining time, and the dialog regions.
  - A disabled Ranked Duel button with its reason and the verified-account requirement. Disabled upcoming events.
  - Progress bars, a claim crediting the wallet by exactly 15 coins, and ledger reconciliation. No horizontal overflow.
  - Play entering Endless, and the non-blocking arena theme and announcement.
- Existing tests updated: catalog counts include the 11 earned designs, and the version 11 and 12 upgrade tests also remove migration 16 through `dropEventSchema`.
- Matchmaking and absorption are covered by the unchanged ranked, competitive-room, absorption and lag-compensation suites, which pass.

## Verification

- `pnpm format:check`, `pnpm lint` and `pnpm typecheck`: pass.
- `pnpm test`: 59 files and 586 tests pass in about 70 s. The new socket test was rerun five times on its own and passed each time.
- `pnpm build`: pass. The lazy SeasonalEvents chunk is 7.29 kB of JavaScript and 2.89 kB of CSS.
- `pnpm profile:seasonal` and `pnpm profile:events`: results above.
- `tests/browser/seasonal-events.spec.ts`: passes on desktop and mobile.
- Full browser suite (`pnpm test:e2e`, Playwright on Chromium, desktop and mobile projects): 115 passed, 4 failed and 1 skipped in 48.0 minutes, with no source edits while it ran.
  - The skipped case is the desktop-only mouse-steering check, skipped on the mobile project by design.
  - The four failures were desktop multiplayer timing checks: two Unrated Duel specs, private spectators and eight-seat Survival. None of them uses the progression service or seasonal events, and their mobile runs passed.
  - A game and screen recording were running on the same machine throughout the run. The failure screenshot shows a software-rendered client at 12 FPS with 846 ms of measured round trip over a simulated 200 ms link. The clean Stage 10.5 run, before any Stage 10.6 change, passed all four.
  - Rerun alone on the desktop project with the same load, all four passed (4.4 minutes).
- Graphics renderer for the browser checks: ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver). These are software-rendered timings, not GPU numbers.
- Not deployed and not committed.

## Scope and limits

- Seasonal arena rules take effect from the next scheduled arena event, up to one interval (about 3–5 minutes) after the window opens. A running event always finishes as it started.
- Event definitions are immutable. A correction is a new event ID.
- The Ranked Championship applies only to Ranked Duel. Survival, Duo and Team Wars can be added as definitions once those queues are public.
- Collusion rules cover repeated pairings, not coordinated rings. Operators void suspect matches before settlement.
- No new audio. Event warnings use the existing world event cues.
