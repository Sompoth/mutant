# Stage 10.7: Product analytics and player retention

Stage 10.7 adds account-linked product analytics, retention cohorts and an owner-only dashboard. Everything is stored in the game's own PostgreSQL database. No paid or third-party analytics service is used. Not deployed and not committed. Event and metric definitions are in [docs/analytics.md](docs/analytics.md).

## Audit of what existed

| Existing source                                        | What it held                                                       | How Stage 10.7 uses it                                                                                                        |
| ------------------------------------------------------ | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `playtest_visits` and `/playtest`                      | Anonymous, opt-in visit funnel with event bit flags, 30-day window | Kept unchanged. Supplies `landing_visit`. No account link was added.                                                          |
| `/ops/metrics` and `OperationalMetrics`                | Live tick, snapshot and event-loop p95, rooms, players, memory     | Sampled every 5 minutes into `analytics_server_samples` for trends. `loopP95Ms` is now a public getter.                       |
| `life_receipts`, `private_lives`                       | Per-life gameplay statistics for rewards                           | Not duplicated. Session analytics use their own events because receipts exist only for public lives and do not mark sessions. |
| `currency_ledger`                                      | Every coin and crystal movement, by reason                         | Currency sources and sinks are read directly.                                                                                 |
| `competitive_history`                                  | Every rated result and reversal                                    | Completed ranked matches are read directly.                                                                                   |
| `mission_assignments`, `mission_rewards`, claim tables | Missions and all reward claims                                     | Mission completion and `reward_claimed` are read directly.                                                                    |
| `cosmetic_purchases`, `equipment`                      | Purchases and equipped designs                                     | Shop conversion and cosmetic popularity are read directly.                                                                    |
| `player_seasons`                                       | Battle Pass XP                                                     | Tier distribution is computed with the game's own `passTierAt`.                                                               |

The only new event stream covers facts no table recorded: activity days, sessions, first milestones, respawns, queue entries and exits, screen views, sign-in attempts, equips and invitations.

## Event collection

- **Server-first.** Of 31 catalog events, 23 are recorded by the server where they happen, 3 are derived from authoritative tables, 1 comes from the existing visit funnel and only 4 come from the browser. The browser events are screen views. A client cannot report gameplay, a purchase or a sign-in.
- **IDs and deduplication.** Every row has a primary key. "Once" events use `name/account`. Active days use `active_day/account/UTC day`. Tiers use `battle_pass_tier_unlocked/account/season/tier`. Browser events use `name/account/client UUID`. Inserts use `on conflict (key) do nothing`, so retries, replays and restarts never double-count.
- **Batching.** `record()` appends to memory. One statement writes up to 500 rows every 2 seconds. The queue is capped at 10,000 rows and counts drops. A failed batch is re-queued in order.
- **Transactions.** Registration, Google completion, invitations and Battle Pass tiers commit or roll back with the fact.
- **Sessions.** A session starts when an account takes a seat and ends at final departure, after the reconnect grace period. A reconnect inside the grace period continues the same session. Leaving and rejoining starts a new one.

## Real players only

- Bots have no account and record nothing. The room test fills a private room with AI and finds only the two human accounts in the event table.
- The offline sandbox never contacts the server.
- Internal test accounts are a separate cohort. Browser automation and `?playtest=internal` mark their own account. Operators can run `pnpm analytics:cohort`. A browser can mark itself internal but never back to player.
- A non-production server labels its reports `development`, and the dashboard shows a banner. Development and production databases are separate.
- Closed and opted-out accounts are excluded from reports and dropped at flush, including rows queued before the change.
- A guest that signs in to an existing account is attributed to that account, so one person counts once.

## Metrics

All metrics, numerators, denominators and windows are listed in [docs/analytics.md](docs/analytics.md#metrics). Key choices:

- Days are UTC. Rolling windows end on the **last complete day**, so a partial today never lowers DAU.
- **Retention** uses cohorts by a person's first UTC day (the earliest account's creation day). Day N means active exactly N days later. A cohort enters a Day N denominator only once day + N is complete, so immature cells are blank and D30 is never reported for cohorts younger than 30 days. Cohorts before the first recorded `active_day` are excluded, since accounts created before Stage 10.7 have no activity history.
- **Shop conversion** is Shop viewers who bought with virtual currency ÷ Shop viewers. All purchases are coins or crystals. There is no real-money path.
- **Matchmaking abandonment** is queue exits before a match ÷ queue entries. Declined proposals are shown separately.
- Every rate shows its numerator and denominator. A zero denominator shows "—", never 0%.

## Owner dashboard

`/admin.html` is a separate Vite page (14.7 kB JS, 3.4 kB CSS, plus the shared React chunk). It shows:

- active counts with a daily chart
- retention cohort table with D1, D7 and D30
- session trend, first-match completion and respawn rate
- registration funnel
- ranked participation, abandonment, wait and modes
- mode popularity
- mission engagement
- Battle Pass engagement and tier distribution
- shop conversion, purchases and equipped designs
- currency sources, sinks and balances
- server performance samples and analytics queue health

It has UTC date filters (up to 400 days), a players or internal-traffic selector, a CSV export per section and an empty state for every section. Charts use one axis, a validated three-colour palette (checked with the data-viz validator against the dashboard surface), legends, end labels, a hover tooltip and a table view. Every number comes from recorded rows. Nothing is sampled, simulated or estimated.

Authorization is server-side. `/analytics/report` and `/analytics/export` answer 404 unless the session cookie belongs to a session that completed sign-in, for an open account whose verified identity email is in `ANALYTICS_OWNER_EMAILS`. Guests, players, invalid cookies and unconfigured servers all get the same 404. CSV cells that start with a formula character are prefixed so a spreadsheet will not run them.

Screenshots: [docs/screenshots/stage-10-7](docs/screenshots/stage-10-7). They show the dashboard against an isolated test schema, so most sections show their empty states.

## Privacy

- **Collected.** Account UUID, event name, time, game mode, and either a fixed detail (mission name, design ID, sign-in method, species, kind) or an integer (seconds, tier). The test suite checks that no email or password text reaches the event table.
- **Not collected.** OAuth tokens, passwords, email addresses, network addresses, user agents, free text and device identifiers. Server samples contain no accounts.
- **Consent model.** Account-linked analytics are on by default, with a Settings switch. Do Not Track and Global Privacy Control turn them off for the account and stop the client sending anything. The server also ignores browser events that carry either header. The anonymous landing funnel stays opt-in, as before. **Review needed:** whether default-on, account-linked analytics need prior consent depends on where players are. Consider this before release.
- **Opt-out and deletion.** Turning analytics off, and account deletion, both delete the account's events, events of guests attributed to it, and its aliases.
- **Retention.** Events are kept 400 days and server samples 90 days. Both are pruned daily. Anonymous visits keep their existing 30-day window.
- **Policy.** `privacy.html` describes these facts and is linked from Settings. **Before release:** the operator contact is a visible placeholder.

## Performance

Measured with `pnpm profile:analytics` on the development workstation: Intel Core i7-13700 (16 logical cores), 31.7 GiB, Node 20.18.0, local PostgreSQL in Docker. Seed 1701, 6,000 ticks (200 s) of a public arena with the standard AI population.

| Measure                                       | Result                                   |
| --------------------------------------------- | ---------------------------------------- |
| `record()` enqueue                            | 3.1 µs per event                         |
| Arena step alone                              | mean 1.044 ms, p95 2.416 ms              |
| `SeatAnalytics.observe` for 40 seats per tick | mean 0.018 ms, p95 0.041 ms, max 1.97 ms |
| Observation share of step                     | 1.7%                                     |
| Events queued over 200 s at 40 seats          | 274                                      |
| Flush, 500 rows                               | mean 58.9 ms, p95 142.0 ms, off the tick |
| Event row size                                | 224 bytes with indexes                   |
| 30-day report over 51,125 rows                | 416–533 ms in one read-only transaction  |

The 40-seat case observes every AI organism as if it were a human seat, which is more than one public room holds in practice. Flushes and reports are asynchronous database work. They do not run inside a fixed step. The single 1.97 ms observation maximum was not investigated further. It is one tick in 6,000 and may be a garbage-collection pause.

**Limitation:** the VPS was not measured, because this stage is not deployed. Repeat `pnpm profile:analytics` on a VPS-equivalent host, and on the VPS compare `/ops/metrics` tick and loop p95 before and after activation.

## Tests

| Area                   | Test                                                                                                                                                                                                                                                  |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deduplication          | Repeated keys, repeated flushes and a collector restart keep one row. Unkeyed events stay distinct. Retried browser batches store once.                                                                                                               |
| Session boundaries     | Two real clients. A reconnect within grace stays one session. A leave and rejoin makes two. The still-connected observer has none.                                                                                                                    |
| Cohorts                | Fixed clock with four people over 38 days. Checks DAU, WAU and MAU, new and returning, each cohort's D1, D7 and D30 with immature cells blank, and the eligible denominators.                                                                         |
| UTC boundaries         | 23:59:59 and 00:00:01 are two active days. Returning days are derived from the creation day.                                                                                                                                                          |
| Guest-to-account       | An earlier guest aliased to an account counts as the same person and moves the cohort day. A real sign-in from a guest browser creates the alias.                                                                                                     |
| Bot exclusion          | A private room filled with AI stores events only for the two human accounts.                                                                                                                                                                          |
| Test-account exclusion | Internal traffic is absent from the player report and present in its own cohort.                                                                                                                                                                      |
| Admin authorization    | No cookie, invalid cookie, guest and registered non-owner get 404 for both report and export. Owner gets JSON and CSV. Invalid ranges get 400.                                                                                                        |
| Persistence            | Rows survive a new collector. A failed batch is kept and written after storage returns. The memory cap drops the oldest rows and counts them.                                                                                                         |
| Privacy                | Opt-out deletes events and stops new ones. DNT and GPC headers store nothing. Closed accounts are dropped at flush. Account deletion removes the account's and aliased guests' events. Malformed or free-text browser events get 400.                 |
| CSV                    | Formula prefixes are neutralized and quotes doubled.                                                                                                                                                                                                  |
| Browser                | Desktop and touch: the Shop view is recorded, the Settings switch deletes and restores, the privacy link works, a guest cannot see the dashboard, the owner sees every section and the development banner, CSV downloads, and the privacy page loads. |

## Changes

- Shared: `analytics.ts` event catalog, browser batch validator, report contract.
- Server:
  - `analytics/collector.ts`, `reports.ts`, `http.ts`, `seat.ts`
  - migration 17
  - hooks in sessions, authentication, equipping, Google and email registration, invitations, Battle Pass XP, the ranked queue and rooms
  - 5-minute server samples
  - `analytics-cohort` admin command
- Client:
  - `network/analytics.ts`
  - view tracking in Missions, Battle Pass and Shop
  - the Settings switch and privacy link
  - `admin.html` dashboard
  - `privacy.html`
- Configuration: `ANALYTICS_OWNER_EMAILS` (server-only), documented in `.env.example` and `deploy/production.env.example`, and passed through both compose files.
- Docs: `docs/analytics.md`, architecture and deployment notes.
- Scripts: `pnpm profile:analytics`, `pnpm analytics:cohort`.

## Verification

Run on 6 December 2026 on the development workstation described under Performance, with local PostgreSQL in Docker.

- `pnpm format:check`, `pnpm lint` and `pnpm typecheck` passed.
- `pnpm test`: 61 files, 601 tests passed, including 15 new analytics tests.
- `pnpm build` passed. The client now emits three pages: `index.html`, `admin.html` and `privacy.html`. The game bundle has the same total size, split into its entry and a shared React chunk.
- `pnpm test:e2e`: 117 passed, 4 failed, 1 skipped in 44.6 minutes. All four failures were desktop multiplayer timing checks:
  - `competitive.spec.ts:177`: mass 63 against 64
  - `evolution.spec.ts:9` (titan): page load timeout
  - `progression.spec.ts:7`: connected count 0 against 2
  - `team-modes.spec.ts:358`: element not found
- The machine was also running Dota 2, LiveCaptions and Krisp. Rerun alone, all four specs passed, including all seven evolution variants, in about 5 minutes.
- The new `analytics.spec.ts` passed on desktop and touch in the full run.
- `pnpm profile:analytics` ran as reported above.

Not run: a VPS measurement and a deployment check, because this stage is not deployed.

## Known limitations

- The VPS overhead is not measured (not deployed).
- No history before activation. Retention cohorts start on the first recorded active day.
- Screen views are once per page load, so they count reach, not repeat visits.
- Sessions that end in a server crash are not recorded. A graceful shutdown ends them.
- The owner must sign in through the game first. There is no separate admin login.
- Privacy policy contact details and the consent decision need operator review before release.
