# Product analytics

Product analytics live in the game's own PostgreSQL database. The server records most events where the fact happens. The browser reports only four screen views. Reports read the event table together with the authoritative game tables. No third-party analytics service is involved. [Stage report](../PRODUCT_ANALYTICS_REPORT.md)

## Data flow

- **Server events.** Rooms, the ranked queue and request handlers call `AnalyticsCollector.record()`, which only appends to memory. Every 2 seconds, or at 500 rows, one `insert … select from jsonb_to_recordset` writes the batch with `on conflict (key) do nothing`. Memory holds at most 10,000 rows. When storage is behind, the oldest are dropped and counted. A failed batch returns to the queue in order.
- **Transactional events.** Registration, Google sign-in completion, friend and party invitations and Battle Pass tiers are written inside the transaction that creates the fact, with `recordInTransaction`.
- **Browser events.** `mission_viewed`, `battle_pass_viewed`, `shop_viewed` and `cosmetic_previewed` are posted to `POST /arena-net/analytics/events` with the session cookie. The client sends at most once per screen per page load and batches up to 25 events. The server validates names and IDs strictly. A design ID is the only accepted detail. Each account is limited to 120 events per minute.
- **Derived events.** `ranked_match_completed`, `reward_claimed` and `cosmetic_purchased` are never duplicated into the event table. Reports read `competitive_history`, the claim tables and `cosmetic_purchases`.
- **Landing visits.** The pre-existing anonymous, opt-in playtest funnel (`playtest_visits`) supplies `landing_visit`. It has no account link.
- **Server samples.** Every 5 minutes the server stores room and player counts, tick, snapshot and event-loop p95, and resident memory.

The simulation never sees analytics. `SeatAnalytics.observe` reads host state after each fixed step and only appends to memory.

## Identity and exclusions

- A **person** is an account. If a guest session later signs in to an existing account, `analytics_aliases` maps the guest to that account. A person's first day is the UTC creation day of their earliest account.
- **Bots** have no account and record nothing. The offline sandbox never contacts the server.
- **Internal test traffic** has `profiles.analytics_cohort = 'internal'`. Browser automation (`navigator.webdriver`) and links with `?playtest=internal` mark their own account. Operators can run `pnpm analytics:cohort ACCOUNT_UUID internal|player`. Reports show one cohort at a time.
- **Development traffic** never reaches the production database. A server with `NODE_ENV` other than `production` labels every report `development`, and the dashboard shows a banner.
- **Closed and opted-out accounts** are removed from every report and dropped at flush.

## Events

`packages/shared/src/analytics.ts` is the catalog. Names are stable. Append new ones and never rename.

| Event                                                                         | Source  | Key and meaning                                                                     |
| ----------------------------------------------------------------------------- | ------- | ----------------------------------------------------------------------------------- |
| `landing_visit`                                                               | visit   | Consenting browser visit.                                                           |
| `guest_session_created`                                                       | server  | Once per account.                                                                   |
| `google_sign_in_started`                                                      | server  | Challenge issued. Detail: `link` or `login`.                                        |
| `google_sign_in_completed`                                                    | server  | Detail: `new`, `linked` or `existing`.                                              |
| `account_registered`                                                          | server  | Once per account. Detail: `email` or `google`.                                      |
| `active_day`                                                                  | server  | One per account per UTC day, on any authenticated request or room join.             |
| `returning_player`                                                            | server  | An active day after the account's creation day.                                     |
| `game_joined`, `first_game_joined`                                            | server  | A seat taken. The first is once per account. Mode.                                  |
| `first_food`, `first_absorb`, `first_split`, `first_evolution`, `first_death` | server  | Once per account, from host state.                                                  |
| `life_completed`                                                              | server  | Detail `absorbed` or `departure`, value seconds.                                    |
| `respawn`                                                                     | server  | A dead seat started another life in the same room.                                  |
| `session_completed`                                                           | server  | Final departure after any reconnect grace. Value: seconds since the seat was taken. |
| `ranked_queue_entered`, `ranked_queue_left`, `ranked_match_found`             | server  | Queue lifecycle. Left detail: `queued` or `declined`.                               |
| `ranked_match_completed`                                                      | derived | A win, loss or draw in `competitive_history` with no reversal.                      |
| `mission_viewed`, `battle_pass_viewed`, `shop_viewed`, `cosmetic_previewed`   | browser | Screen opened. Preview detail: design ID.                                           |
| `mission_completed`                                                           | server  | A room announced a mission target. Once per account, mission and UTC day.           |
| `reward_claimed`                                                              | derived | Mission, login, Battle Pass, season and seasonal event claim tables.                |
| `battle_pass_tier_unlocked`                                                   | server  | Once per account, season and tier.                                                  |
| `cosmetic_purchased`                                                          | derived | `cosmetic_purchases` rows, all virtual currency.                                    |
| `cosmetic_equipped`                                                           | server  | An owned design was equipped.                                                       |
| `friend_invited`                                                              | server  | Friend request, party or clan invitation. Detail: kind.                             |

## Metrics

All days are UTC. The **last complete day** is the range end, or yesterday when the range ends today.

| Metric                     | Numerator                                                     | Denominator and window                                                                                                                                                            |
| -------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DAU, WAU, MAU              | Distinct people with `active_day`                             | 1, 7 and 30 days ending on the last complete day                                                                                                                                  |
| New players                | People active in the range whose first day is in the range    | —                                                                                                                                                                                 |
| Returning players          | People active in the range on a day after their first day     | —                                                                                                                                                                                 |
| Day N retention            | Cohort members active exactly N days after their first day    | Members of cohorts whose day + N ≤ last complete day. Younger cohorts show an empty cell. Cohorts start on the first recorded `active_day` and require activity on the first day. |
| Session duration           | Mean and median of `session_completed` values                 | Sessions ending in the range                                                                                                                                                      |
| Registration conversion    | New guests with an identity or `account_registered`           | People first seen in the range with `guest_session_created`                                                                                                                       |
| First-match completion     | Those with any `life_completed`                               | People first seen in the range with `first_game_joined`                                                                                                                           |
| Respawn rate               | `respawn` events                                              | `life_completed` with detail `absorbed`                                                                                                                                           |
| Ranked participation       | People with `ranked_queue_entered`                            | Active people in the range                                                                                                                                                        |
| Matchmaking abandonment    | `ranked_queue_left` with detail `queued`                      | `ranked_queue_entered`. Declined proposals are listed separately.                                                                                                                 |
| Median queue wait          | Time from the latest entry to `ranked_match_found`            | Matches found in the range                                                                                                                                                        |
| Mission completion         | Assignments claimed or announced complete inside their window | Assignments starting in the range                                                                                                                                                 |
| Battle Pass engagement     | People who viewed the pass or unlocked a tier                 | Active people in the range                                                                                                                                                        |
| Shop conversion            | Shop viewers who bought with virtual currency in the range    | People who viewed the Shop                                                                                                                                                        |
| Currency sources and sinks | Positive and negative `currency_ledger` amounts by reason     | Entries in the range                                                                                                                                                              |

## Privacy and retention

Events hold an account UUID, name, time, mode and an optional fixed detail or integer. They never hold email, passwords, tokens, network addresses, free text or device identifiers. Events are kept 400 days and server samples 90 days. The collector prunes both daily. Anonymous visits keep their existing 30-day window.

Settings → Privacy turns analytics off for the account. That deletes its events, and those of guests attributed to it, and stops new ones. Do Not Track and Global Privacy Control turn it off automatically. Account deletion removes the same rows. The public policy is `apps/client/privacy.html`.

## Dashboard

`/admin.html` is a separate page. It calls `GET /arena-net/analytics/report` and `GET /arena-net/analytics/export?section=`. The server answers only a session that has signed in (`authenticated_at` set) to an account whose verified identity email is in `ANALYTICS_OWNER_EMAILS`. Everyone else gets 404. Ranges cover up to 400 days. Reports run in one read-only, repeatable-read transaction, outside the room process's tick work.
