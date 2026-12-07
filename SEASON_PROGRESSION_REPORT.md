# Stage 10.2 · Season and progression engine

This local candidate extends the Stage 10.1 Observation Field lobby on the working tree based on `2df4d3f`. Schema version 12 adds a UTC season calendar and an append-only XP journal. Existing accounts, owned items, equipped cosmetics, purchased entitlements, currency and ranked history keep their identities.

## Calendar and rollover

Genesis uses the existing ranked season ID, normally `season-1`. Its default duration is 45 days. On first migration the server anchors the start to that day's UTC midnight. The exact start, end, theme, description, catalog, featured events, mission definitions, ranked rewards, milestones and pass settings are persisted once. Restarting a server leaves the calendar in place.

| Status      | UTC interval                                |
| ----------- | ------------------------------------------- |
| Scheduled   | Before the configured upcoming timestamp    |
| Upcoming    | From the upcoming timestamp to the start    |
| Active      | From the start to the ending-soon timestamp |
| Ending soon | From that timestamp to the end              |
| Completed   | From the end to the claim deadline          |
| Archived    | From the claim deadline onward              |

The lower endpoint is inclusive. Genesis announces seven days before launch, enters its ending phase three days before the end, and allows claims for 14 more days. Subsequent seasons can use different values. PostgreSQL rejects overlapping play windows across concurrent writers. Adjacent seasons may share the same endpoint. A gap leaves casual play and permanent XP available and closes new ranked assignments. The lobby shows the next scheduled season when one exists.

A public life belongs to the season in which it **started**. Its UTC gameplay cap uses its authoritative completion date. A life crossing the cutoff finishes normally and the receipt credits its original season. A delayed receipt uses its recorded times. Receipts from older binaries without a start time use their recorded completion time. A ranked assignment retains the season and rating rules that the queue committed when the ready check was created. Unassigned waiting entries from an expired season leave the queue. Existing assigned players can finish, reconnect and settle in their original season.

Rollover is a calendar lookup against indexed, immutable records. Player totals and match records stay in place by season, including during downtime. The first rated entry in a new season uses the latest previous played rating for that mode. Genesis retains 50% of the difference from the configured starting rating, rounded to the nearest integer. Placement counters start at zero. The server freezes the queue rating for the first result and applies ordinary Elo, team or placement rules thereafter. The archive shows previous ratings, wins, losses, draws, seasonal XP and pass XP.

## Six independent progression values

| Value                   | Source and behavior                                                                                                                                                                                       |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Permanent account XP    | Sum of signed `xp_events.permanent` for the account, including historic grants and authorized reversals.                                                                                                  |
| Permanent level         | Configurable level curve. Genesis preserves the existing 100 XP per level.                                                                                                                                |
| Seasonal XP             | Season-owned total. Genesis awards 100% of qualifying XP. Later seasons configure their own rate.                                                                                                         |
| Battle Pass progression | Separate amount, rate, curve and tier limit. Genesis tracks XP from launch. Its first tier costs 100 XP and each subsequent interval costs 20 more. Commercial tracks and purchases belong to Stage 10.3. |
| Competitive rating      | Independent per competitive mode and season. Public life XP, mission claims and cosmetics do not modify rating.                                                                                           |
| Achievements            | A permanent unlock stores the source life UUID and UTC award time. Migration reconstructs the first qualifying historical receipt. The existing life statistics and personal records remain available.    |

Genesis milestones are First Culture at 150 seasonal XP, Field Researcher at 600 and Genesis Scholar at 1,800. They award 5, 15 and 30 coins respectively. The permanent and pass curves, seasonal multipliers, milestones, weekly goals and room eligibility are defined in the [season configuration](packages/game-config/src/seasons.ts) and [existing economy rules](packages/game-config/src/progression.ts).

## What earns XP

| Activity                                   | Genesis rule                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Public food, survival and evolution        | 1 XP per five nutrients, 1 per 15 engaged seconds, and 5 per distinct species in a life. A qualifying collection, evolution, combat defeat or event renews the 30-second activity window. Ordinary wall time alone earns no XP.                                                                                                                        |
| Enemy absorption                           | 12 XP for fully defeating a distinct account, once per attacker and opponent per UTC day. Same-account kills are excluded. Older receipts retain their existing bot XP rules. Public Endless remains human-only.                                                                                                                                       |
| World events and objectives                | 8 XP for a server-qualified event. Treasure Vault, Broodheart, Twin Gates and Crown Circle also award 5 XP for meeting their objective. Existing per-account event credits span reconnects and respawns.                                                                                                                                               |
| Public-life caps                           | Up to 900 XP and 120 gameplay coins per account per UTC day. Existing bounty and revenge grants retain their source and pair limits.                                                                                                                                                                                                                   |
| Rated results                              | A qualifying human match pays 12 XP for completion plus 8 for a win, capped at 80 ranked XP per UTC day. Both authoritative simulation ticks and elapsed match time must reach 60 seconds. Short matches, forfeits, excluded seats and void matches cannot earn this grant. Eligible Survival finishes retain their separate existing placement award. |
| Daily and weekly missions                  | Existing daily goals vest from committed public receipts. Genesis weekly goals pay 45 XP for 300 nutrients, 55 for five distinct daily opponent credits and 60 for three qualified objectives. Weeks run in seven-day intervals from season start, with a shorter final week.                                                                          |
| Ranked season finish                       | A player can claim 25 coins after completing ten qualifying ranked matches with at least three wins during the season. A qualifying finish after the daily XP cap still counts. An invalidated result is excluded.                                                                                                                                     |
| Private, practice, sandbox and development | Private lives can enter personal history. AI duels, practice, sandbox controls and development previews confer no persistent gameplay rewards. The legacy development-crystal action is retired.                                                                                                                                                       |

Earned daily rewards, weekly rewards and milestones remain available in **Seasons** through the season's claim deadline. The daily panel still changes at UTC midnight. A daily claim and a season claim for the same mission share the same unique source. The panel lists up to ten outstanding daily rewards at a time and exposes the next entries as rewards are claimed. Purchased entitlements and owned cosmetics have no season claim deadline. A season's catalog limits new purchases. An owner can keep using an already acquired item after its listing rotates.

## Authority, storage and recovery

The simulation observes actions and produces life or match receipts. The existing disk-backed outbox processes those receipts outside the fixed-step loop. The XP journal, per-season totals, weekly counters, achievement unlocks and associated currency updates share the receipt transaction. Claims lock the requesting account and recompute eligibility on the server. The client can select an earned reward key but cannot supply an amount, account, completion time or match result.

Migration 12 backfills permanent XP from paid public lives, daily missions and unreversed Survival awards. Historical XP does not fill a new pass retroactively. Signed reversal entries compensate invalidated ranked grants in all three XP balances. Posted currency, purchases and previously claimed entitlements remain auditable. Separate uniqueness constraints protect receipt UUIDs, journal sources, daily mission awards, season claims and permanent achievements. `pnpm db:reconcile` checks currency balances and both season totals against their journals. [Migration](apps/server/src/progression/season-schema.ts) · [Season accounting](apps/server/src/progression/season-progress.ts)

The upgraded lobby reads the active season, server time, next transition, account level, account XP, seasonal XP, next milestone and upcoming season from PostgreSQL-backed endpoints. The display advances elapsed time from the server sample using the browser's monotonic clock. Visible lobbies refresh on UTC transitions and check for newly scheduled seasons within five minutes. Returning to a visible tab refreshes immediately. The lobby does not create a guest merely to show the calendar. The season archive is session-scoped and paginated.

## Operator configuration

The bootstrap options are server-only. `GENESIS_START_UTC` sets the first UTC start. For complete customization, supply `GENESIS_SEASON_JSON` with the full validated definition and omit `GENESIS_START_UTC`. Its ID must match the inaugural `RANKED_SEASON`. All three apply when migration 12 first runs. A subsequent season is published through the trusted local administration command. There is no browser scheduling endpoint.

From the repository root, build the workspace, generate a template for a future UTC date, edit its fields, and schedule the file against the intended database.

```sh
pnpm build
pnpm season:template next-season.json 2027-02-01T00:00:00Z season-2
pnpm season:schedule next-season.json
pnpm db:reconcile
```

Scheduling validates IDs, UTC ordering, time windows, known cosmetics, event kinds, XP percentages and bounded reward definitions. The operator command rejects a start in the past and the template writer preserves an existing file. Published definitions are immutable. The next public season has not been scheduled by this stage.

## Verification

Local verification uses isolated PostgreSQL schemas, server-controlled test clocks, real Colyseus connections and independent browser contexts. All checks ran from the workspace root on Windows 11 with Node 20.18 and the local `pnpm db:up` PostgreSQL. Results from 2026-12-04:

| Check                                  | Result                                                                                                                                                                                                                                                                                                             |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm format:check`                    | Pass                                                                                                                                                                                                                                                                                                               |
| `pnpm lint`                            | Pass                                                                                                                                                                                                                                                                                                               |
| `pnpm typecheck`                       | Pass                                                                                                                                                                                                                                                                                                               |
| `pnpm test`                            | 52 files and 539 tests pass. `apps/server/test/seasons.test.ts` covers the six calendar states at their UTC boundaries, concurrent duplicate XP sources, daily and per-life caps, live socket rollover, the ranked soft reset, upgrading a version 11 schema, and claims during the grace period.                  |
| `pnpm build`                           | Pass                                                                                                                                                                                                                                                                                                               |
| `pnpm test:e2e`                        | 105 pass and 1 is skipped (27.1 min, Chromium with the SwiftShader renderer, desktop and mobile projects). The skip is the existing desktop-only pointer case in `sandbox.spec.ts`. Both `seasons.spec.ts` cases pass on both projects, and so do the preserved lobby, ranked, Survival, economy and social specs. |
| `pnpm season:template` operator checks | It writes a valid 45-day definition. An existing file and a start time that is not UTC each print one error line and exit with status 1, and neither changes any file.                                                                                                                                             |

Limitations: the work has not been deployed, as the stage brief required, so production migration and live rollover are unverified. `season:schedule` and `reconcile` ran only against isolated test schemas, not the shared development database.

## Scope

This stage delivers progression accounting and claims. Paid pass products, season-specific art, a new payments system and analytics are outside this implementation. An active life is transient until the server emits its receipt. Historical recovery and claims use committed receipts and existing outbox files. The operator must retain both in backups.
