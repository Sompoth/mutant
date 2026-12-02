# Guest progression and economy

## Guest ownership

The game server generates a random 256-bit guest secret. PostgreSQL stores its SHA-256 digest and a server-issued account UUID. The browser keeps the secret in an HttpOnly, SameSite=Lax cookie. Account operations require that cookie. Browser mutation requests use JSON and a custom same-origin header. The account service sends responses with caching disabled. Configure `COOKIE_SECURE=true` when serving HTTPS.

Opening the collection or joining an arena renews the session for 30 days. A session can issue a random, single-use arena ticket valid for 45 seconds. The server consumes it and binds the account to that seat. The guest name is a display preference. Closing the tab preserves the cookie. Return using the same browser profile and hostname. Localhost and 127.0.0.1 have separate cookies. Sign out revokes the session and its unused tickets. Signing out also banks the observed portion of active public lives and detaches their guest identity. Those seats can continue as untracked play. Clearing the cookie, signing out or allowing the credential to expire loses guest access. A future account-link flow should prove both current guest ownership and provider identity, then bind the existing account UUID to the verified identity within one transaction.

## Public lives

The room observes connected survival ticks, ordinary food consumption, final-cell human and AI defeats, distinct equipped species and world-event participation. Collecting gold or spending at least two seconds in an active anomaly qualifies once per account per room event, across respawns and simultaneous seats. Consuming another seat belonging to the same account earns no human defeat credit. The server assigns a UUID to each public life. Death, permanent departure or expired reconnect grace finalizes it once. A reconnect within grace resumes the same life. Private arenas and local practice award no permanent rewards.

A completed life belongs to the UTC date of its host-recorded end, including when a database retry occurs after midnight. A life spanning midnight counts on its completion day. For a life with food, a defeat, an evolution or event participation, XP is the sum of the following values.

| Activity                                         |  XP |
| ------------------------------------------------ | --: |
| Each 15 complete seconds alive and connected     |   1 |
| Each 5 nutrients                                 |   1 |
| Full human defeat                                |  12 |
| Full AI defeat                                   |   3 |
| Each distinct form equipped in the life          |   5 |
| Each distinct qualifying world event in the life |   8 |

Each four earned XP produce one coin, rounded down per life. Daily gameplay earnings cap at 120 coins and 900 XP per account. Each 100 total XP grants a level. Daily mission awards are additional. Five one-time claims can add up to 76 coins and 155 XP per UTC day. Human hunting counts final defeats of human owners. AI defeats have a separate lifetime counter. Species trials count distinct species across the day's completed lives. Survival is cumulative, and the mass target uses the best single-life peak. Mission claims carry the displayed UTC date to prevent a stale tab from claiming a different day's award. Profile achievements and personal records derive from committed receipts. [Balance and catalog](../packages/game-config/src/progression.ts)

## Shop and ledger

Field Scout is a starter badge. Eleven further designs cost 8–160 earned coins across six equipment slots. A purchase permanently grants one catalog item and an equip operation selects one owned item per slot. The catalog migration seeds the server's prices and currency from the balance configuration. Changes to deployed prices or catalog entries require a new versioned migration. Crystals are reserved. A non-production server with `DEV_CRYSTAL_GRANTS=true` can grant 25 development crystals once per UTC day. The five commercial concepts in the development client have no checkout. Ability packs cost organism mass during the current life. Cosmetics use the existing species artwork and collision geometry. Active ability cues take visual priority, and stealth removes the hidden owner’s appearance from remote views.

The adapter locks the account row for grants, claims, purchases and equipment changes. A uniqueness constraint identifies each source reward and each owned item. Inventory, expenditures and balances commit together. SQL constraints enforce nonnegative balances and valid slot ownership. Each ledger row records the account, signed amount, currency, UTC timestamp, reason, source event and idempotency key. A trigger rejects ledger updates, deletes and truncation.

Run `pnpm db:reconcile` to compare cached balances against ledger sums. The command exits nonzero on a mismatch. Diagnostics return affected account identifiers and totals. Investigate discrepancies using receipt IDs and ledger source events. A future support correction should append an auditable compensating transaction. Keep cookies, session digests, private invitations and database URLs out of support reports.

## Persistence and outages

Compose uses PostgreSQL 16 with a named database volume and a separate volume for pending receipts. The server automatically applies the versioned schema and catalog seed under an advisory lock. The driver supports the workspace's Node runtime. [Postgres.js release notes](https://github.com/porsager/postgres/releases/tag/v4.2.0)

An admitted seat can complete a life while the database is offline. The outbox writes the completed receipt to disk, retries its database transaction and removes its file after commit. Replaying a committed UUID produces no additional ledger entry. The death screen distinguishes saving from confirmed progress. The collection shows confirmed balances and can refresh during recovery. If authentication is unavailable when a new guest enters an arena, that life runs as untracked play and the HUD identifies it.

Local fixtures use a new PostgreSQL schema per suite and an independent spool directory. The current deployment has one authoritative game-server process. Active lives are transient and an abrupt process or disk loss before a completed receipt reaches durable storage can lose that life. Back up the database volume and pending receipts together for recovery. [Stage gate](stage-8.md)

The expansion qualifies an account for the vault after its third collected cache, for a defeated Broodheart after two pellet hits, on a completed safe gate transit, or after eight uninterrupted seconds controlling the crown. Ordinary event XP uses the existing receipt formula. A public-life receipt also carries qualifying field grants. Each grant source is unique. A pair of accounts may earn one hunt or revenge grant between them per UTC day in either direction, and a target may earn one survival grant per day. Each account has a four-grant daily ceiling in addition to the existing XP and coin caps. Eligibility is checked at the event, and the public-life transaction posts the durable reward. [Expansion measurements](../GAMEPLAY_EXPANSION_REPORT.md)
