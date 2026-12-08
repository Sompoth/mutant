# Deploy the public playtest

The production stack runs one Node process, PostgreSQL 16 and Caddy on `mutant-poc-01`. Caddy serves the built client and proxies `/arena-net/*` over the private game network. The browser obtains its WebSocket URL from the page origin. Public traffic enters on TCP 80 and 443. PostgreSQL and Node have no published ports. Caddy and PostgreSQL have separate networks. The existing local development Compose file continues to serve local development.

## Build and transfer a release

From the Windows checkout, run the following after the release source is committed. The build script exports tracked files at the chosen commit, builds Linux AMD64 images, embeds the revision as an OCI label and writes a checksummed bundle under `.tools/releases/<commit>`. Build on the workstation to preserve VM memory. To reproduce an existing release, pass the source revision recorded in the [release report](../POC_RELEASE_REPORT.md) and use that same revision when selecting the bundle.

```powershell
.\deploy\build-release.ps1 -Revision HEAD
$revision = git rev-parse HEAD
$bundle = Join-Path (Get-Location) ".tools/releases/$revision"
```

After the owner approves public deployment, transfer the complete release. A directory named for the source commit lets previously loaded images and their matching Compose definitions coexist.

```powershell
ssh mutant-server "mkdir -p /opt/mutant-io/releases"
scp -r "$bundle" mutant-server:/opt/mutant-io/releases/
```

## First activation

Connect as `deploy` and substitute the tested 40-character revision for `REVISION`. The environment file specifies the canonical origin, its secondary hostname, port bindings, issuer, region, room limits and path to the database password. Set `CERT_ISSUER=acme` for public issuance. Node runs in production mode with secure cookies. Guest sessions use randomly generated keys stored as digests in PostgreSQL. The private-room password key lasts for the game process lifetime. WebSocket clients use `wss://playmutant.io/arena-net`. Access to operational metrics is through the SSH account. The server emits JSON operational events and Docker rotates logs at three 8 MiB files per service.

```sh
cd /opt/mutant-io
umask 077
install -d -m 700 secrets
test -s secrets/db-password || (set -C && openssl rand -hex 32 > secrets/db-password)
chmod 444 secrets/db-password
test -f production.env || cp "releases/$REVISION/production.env.example" production.env
sh "releases/$REVISION/activate.sh"
```

The enclosing secrets directory is private to `deploy`. The read-only secret file is mounted in the two containers that use it. The activation script verifies checksums and image labels, waits for PostgreSQL, runs migrations under the database advisory lock, and starts the healthy application. A failed check stops activation. It records `current-release` only after the stack is healthy. Migrations 1–5 are additive. Before reverting protocol 12 to 11, allow the expansion writer to finish pending field grants and retain a backup of the receipt outbox. A new release using a destructive migration needs a tested recovery plan before activation.

Caddy automatically obtains and renews certificates for both names. The certificate and Caddy configuration volumes persist across image replacements. The WWW redirect preserves the path and query. Caddy bounds header reads to 10 seconds and backend dialing to 3 seconds. The 10-second backend response-header timeout applies to the upgrade handshake. Established WebSocket streams have no fixed lifetime. The HTTP keep-alive idle timeout is two minutes. [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https) · [WebSocket proxy behavior](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)

## Operate and verify

For subsequent commands on the VM, select the active release.

```sh
cd /opt/mutant-io
export RELEASE=$(cat current-release)
compose() { docker compose -p mutant-io --env-file /opt/mutant-io/production.env -f "/opt/mutant-io/releases/$RELEASE/compose.production.yaml" "$@"; }
compose ps
compose logs --tail=50 server edge
compose exec -T server node -e "fetch('http://127.0.0.1:2567/ops/metrics').then(r=>r.json()).then(console.log)"
compose exec -T server node apps/server/dist/progression/admin.js reconcile
docker stats --no-stream $(compose ps -q)
```

`/health` reports a running HTTP listener. `/ready` checks access to the migrated database and returns 503 during a storage outage. Game rooms can continue while storage recovers. Account writes return a retry message. Uncommitted life receipts queue in a named volume. An application restart ends in-memory matches and private invitations. A guest can reconnect to a dropped socket during the grace period while the same server process is running.

From a separate workstation, use the committed verification commands with the production URL. They create QA guests. The room workload creates a private room and closes every participant at the end. Coordinate the workload and any service restarts before inviting players.

```powershell
$env:PLAYTEST_BASE_URL = 'https://playmutant.io'
pnpm exec tsx tests/deployment/online.ts
pnpm exec tsx tests/deployment/browser.ts
pnpm exec tsx tests/deployment/social.ts
pnpm exec tsx tests/deployment/room-check.ts 25 --minute
pnpm exec tsx tests/deployment/room-check.ts --events
pnpm exec tsx tests/deployment/guest-restart.ts --mission-only
```

The social check opens three fresh browser contexts, creates two temporary player handles, exercises friendship, a reserved party, private history, profile privacy and a spectator at room capacity, and closes its three guest accounts. It reports the authentication-provider and clan settings actually exposed by the host.

To verify a public guest across an approved maintenance window, run `pnpm exec tsx tests/deployment/guest-restart.ts --wait-for-operator` from the workstation with the same `PLAYTEST_BASE_URL`. It plays a public life, buys and equips Tidal Ink, and holds the guest cookie in memory. Wait for its prompt. After the database and game are healthy again, press Enter to compare the complete guest profile. The container restart is a separate operator action.

The Linux host has 3 vCPUs and 3,814 MiB usable RAM. Container memory ceilings are 1,408 MiB for the game, 640 MiB for PostgreSQL and 256 MiB for Caddy. Node has a 768 MiB old-space limit. PostgreSQL uses 96 MiB shared buffers, 2 MiB per work operation and 32 connections. Per-room capacity and the participant target start at 25. Two active rooms share one simulation process. Monitor snapshot and tick times, memory and disconnects during the external playtest before raising these numbers.

### Admin portal

The portal is at `/admin.html`. An admin signs in to the game with their admin email, through Google or a verified email account, and then opens the page.

- **First admin.** Set `ADMIN_EMAILS` in `production.env` to a comma-separated list. These admins cannot be removed in the portal, so the owner cannot be locked out. They can add and remove other admins on the Admins tab.
- **What it changes.** Players (coin adjustments of up to 10,000, restrictions, refunds of shop purchases), reports, the checkout pause, payment reconciliation, and scheduled seasons, events and collections. Every change is written to the audit log, which the database refuses to edit or delete.
- **Payment owners.** Set `PAYMENT_OWNER_ACCOUNTS` to the account IDs (shown on the admin's player page) of the admins who may see payments, refund, handle disputes and change crystals. Account IDs are used rather than emails so a changed email never grants access. Other admins do not see the Payments tab and get 404 from its API. Payment actions need a sign-in within the last 15 minutes and are limited to 30 per 10 minutes. See [refund-policy.md](refund-policy.md).
- **Settings.** A checkout pause made in the portal is saved and outlives a restart. It overrides `PAYMENT_CHECKOUT_ENABLED` until an admin changes it again.
- **Proxy.** Caddy sends `/arena-net/admin/*` to the server with a 64 KB body limit, for season and event definitions. Other game requests keep the 4 KB limit.

### Payments (Stage 11)

Since December 8, 2026 production runs Stripe **sandbox** payments for admins only (`PAYMENTS_ENABLED=true`, `PAYMENT_MODE=sandbox`, `PAYMENT_SANDBOX_AUDIENCE` and `VIP_MEMBERSHIP` unset). The sandbox webhook endpoint for `https://playmutant.io/arena-net/payments/stripe/webhook` is `we_1UkVhL1Tj0BIbEyhArbwKl73`; its signing secret and the sandbox key are only in `production.env`. The previous file is kept as `production.env.bak-20261208-payments`. No live key is configured and no real charge is possible. With payments enabled:

- **Sandbox on the public host.** `PAYMENT_SANDBOX_AUDIENCE` defaults to `testers` in production: a sandbox catalog, checkout and purchase history are visible to admins only, and ordinary players see the shop with real-money offers unavailable. Never set it to `everyone` on the public host.
- **VIP membership.** `VIP_MEMBERSHIP` defaults to `off` in production: the membership is not listed, cannot be bought and its page answers 404. `testers` shows it to admins only. Do not set `everyone` until the membership is approved for players. Webhooks for existing subscriptions are processed whatever the setting.
- **Support.** `SUPPORT_EMAIL` is shown to players in the shop, on the purchase status screen, in purchase history and on the policy pages, with the order reference. Leave it empty until a support mailbox exists.
- **Policy pages.** `/terms.html`, `/privacy.html`, `/refund-policy.html`, `/virtual-currency.html`, `/subscription-terms.html` and `/support.html` are static drafts in `apps/client/`. Placeholders mark what the owner must supply. After review, set `COMMERCIAL_POLICIES_APPROVED` to the version in `packages/shared/src/policies.ts`; the draft notice then disappears. Live payments refuse to start without it. Changing a page means raising that version and approving again.
- **Tax.** `STRIPE_TAX_ENABLED=true` turns on Stripe Tax at Checkout. It is a paid Stripe service and stays `false` until approved. Every mapped Price needs a tax behavior first, or its offer becomes unavailable. See [tax.md](tax.md).
- **Pausing sales.** Set `PAYMENT_CHECKOUT_ENABLED=false` to stop new purchases. Keep `PAYMENTS_ENABLED=true` while any order can still be paid, refunded or disputed. With payments disabled the webhook answers 404 and Stripe gives up after three days.
- **Recovery.** The server retries its payment inbox every 15 s, and compares open orders with Stripe every 10 minutes. To run a comparison by hand, after an outage for example:

  ```
  compose exec -T server node apps/server/dist/payments/reconcile.js --dry-run
  compose exec -T server node apps/server/dist/payments/reconcile.js
  ```

  It prints order IDs and statuses only. A non-zero `review`, `paidUnfulfilled` or `errors` count needs an operator. [Purchase fulfillment](../PURCHASE_FULFILLMENT_REPORT.md)

## First-party measurement

Players can enable anonymous playtest activity in Settings. Do Not Track and Global Privacy Control take precedence. The browser submits only a random visit ID, cohort, observed-event flags and visible seconds. It omits account credentials. One visit begins at consent or page load and ends on navigation or withdrawal. Reports update each minute of visible time, on a new event, and on visibility changes. Retries union event flags and retain the greatest duration. The server reports a rolling 30-day window and prunes older rows on subsequent intake.

The event denominators are consenting visits within the same cohort. Count `landing` for enrollment, `quick_play` for clicking Quick Play, `join` for a confirmed online baseline, and `first_food`, `first_split` and `first_evolution` for confirmed owner state or events. `death`, `respawn` and `return_lobby` cover online play. `shop_visit` opens the cosmetic collection, and `coin_purchase` requires a confirmed purchase. `returning` means this browser recorded an opted-in online join on an earlier visit. A visit contributes at most once per event. Divide joins by Quick Play visits only for a cohort restricted to the Quick Play journey, since joins also include invitations. Respawn visits divided by death visits measure the replay funnel. Visible seconds divided by visits give average observed visit duration.

The endpoint reports internal and public cohorts separately. Browser automation and links with `?playtest=internal` select the internal cohort. Server bots produce operational load and zero visit events. Headless SDK guests affect operational connection counts. Browser-reported analytics are directional and never award progression. Multi-device identity, revenue and day-specific retention require separate evidence.

### Product analytics

Stage 10.7 adds account-linked product analytics and retention in PostgreSQL. Migration 17 is additive. Set `ANALYTICS_OWNER_EMAILS` to the operator's verified account email in the host environment, then open `/admin.html` in a browser signed in to that account. Without it, the dashboard and its routes answer 404. Mark the operator's own devices as test traffic with `pnpm analytics:cohort ACCOUNT_UUID internal`, or by opening the game once with `?playtest=internal`. Replace the contact placeholder in `apps/client/privacy.html` before release. [Definitions](analytics.md)

## Backups, recovery and rollback

Before replacing a live version, arrange a quiet period. Run `sh "/opt/mutant-io/releases/$RELEASE/backup.sh"`. It stops the game gracefully, writes a custom PostgreSQL dump and pending receipt archive to a private timestamped directory, checks the dump catalog, records checksums, and starts the game again. Copy the backup and password to independent protected storage. Keep the Caddy data volume across routine releases. Treat any off-host copy of its private keys as secrets.

To rehearse recovery, verify `sha256sum -c SHA256SUMS` in the backup directory, restore to a **new** database, and run the ledger comparison before switching anything. A failed restore leaves the live database available.

```sh
compose exec -T db createdb -U mutant mutant_recovered
compose exec -T db pg_restore --exit-on-error --no-owner -U mutant -d mutant_recovered < progression.dump
compose run --rm --no-deps -T -e DATABASE_URL=postgresql://mutant@db:5432/mutant_recovered server node apps/server/dist/progression/admin.js reconcile
```

For an approved cutover, stop the game. Set `PROGRESSION_DATABASE=mutant_recovered` and `RECEIPTS_VOLUME=mutant-io_receipts_recovered` in `production.env`, using a fresh name for each recovery. From the backup directory, load the matching outbox and start the server.

```sh
compose stop -t 45 server
# Set the two recovery variables in production.env before the next command.
compose run --rm --no-deps -T --entrypoint tar server -xf - -C /app/.receipts < receipts.tar
compose up -d --wait server edge
compose exec -T server node apps/server/dist/progression/admin.js reconcile
```

Retain the displaced database and receipt volume until the restored guest profile and equipment pass verification. The outbox replays committed receipts idempotently.

For an image rollback with compatible schema, run the previous revision's `activate.sh`, then verify readiness and join/reconnect again. A database downgrade needs the matching backup and the recovery procedure. For initial launch, `compose stop edge` withdraws public service while preserving durable data.

If certificate issuance is pending, compare A and AAAA responses at authoritative and recursive resolvers, inspect Caddy's issuance logs and check the existing TCP 80/443 policy. SSH requires an already trusted host key. The application deployment does not manage DNS or the host firewall.

## Stage 8 accounts and social features

Keep optional credentials in the protected server environment. The production Compose file forwards them only to the Node service. Local sessions and guest gameplay continue with the integration variables empty. Set `SOCIAL_CLANS=true` to enable clan creation, discovery and membership operations. When the flag is false the lobby still lists Clans and explains its availability. Existing memberships persist.

| Server setting                             | Purpose                                                                                                                                   |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_ORIGIN`                            | Canonical browser origin for verification, reset and OAuth redirects. Production uses HTTPS.                                              |
| `SMTP_URL`                                 | Operator-provided SMTP transport URL including credentials. The sender uses implicit TLS or requires STARTTLS.                            |
| `SMTP_FROM`                                | Authorized sender address for transactional verification and recovery mail.                                                               |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Server-side Google web application credentials. Register the exact redirect URI `https://playmutant.io/arena-net/social/google/callback`. |
| `COOKIE_SECURE`                            | Set to `true` behind production HTTPS.                                                                                                    |
| `TRUST_GAME_PROXY`                         | Set only behind the supplied edge that overwrites `X-Mutant-Client-IP`.                                                                   |

Registering requires a verified mailbox or an explicit Google link. Sign-in to an existing account switches to its original inventory. Reset links expire after twenty minutes. Email verification also requires the initiating guest session. OAuth state is single-use, bound to that session and expires after five minutes. Inspect delivery failures through aggregate server messages. Avoid printing environment values, cookie headers and email links. [Google identity endpoints](https://developers.google.com/identity/openid-connect/openid-connect) · [SMTP transport](https://nodemailer.com/smtp)

For moderation, run `node apps/server/dist/progression/admin.js reports list` inside the server container. Review a report and run `reports dismiss REPORT_UUID` or `reports restrict REPORT_UUID` through the same operator command. Use `reports restore REPORT_UUID` to lift that restriction after review. Restricting removes the public handle and profile, suppresses outgoing invitations and retains the audit record. The existing quick messages are predefined.

### Stage 8 rollback

The previous production release is `f0808344b4805deff0b0a1d9b3d4d130c071b88a`. The local source rollback tag is `rollback/pre-stage8-social`. An operator can take a non-disruptive DB-only checkpoint using `deploy/online-backup.sh` over the existing SSH connection. It locks out concurrent deployments, writes the dump privately under `/opt/mutant-io/backups`, validates its catalog and verifies checksums. The release record identifies the checkpoint taken before approval. [Verification report](../SOCIAL_FEATURES_REPORT.md)

The December 3 Stage 8 rollout retained a coordinated PostgreSQL and receipt backup at `/opt/mutant-io/backups/20261203T141420Z-Yi3sal`. The dump catalog, receipt archive and both SHA-256 checks passed before the new images were activated. The deployment advanced the schema from 5 to 7 and reconciled the currency ledger. When SMTP or Google credentials are added, verify registration and reset with a test mailbox and complete the Google callback with the registered client.

If the application must roll back, stop new admissions at the maintenance window, let the Stage 8 outbox drain, and retain a fresh backup. Re-activate the prior images with the existing additive schema. Replaying a Stage 8 private receipt through the old writer can misclassify it as a public life, so require an empty Stage 8 outbox before using that writer. For a database rollback, restore the matching dump and receipt archive into a new database and receipt volume as described above. Restoring a pre-cutover snapshot discards subsequent writes from the active view. Retain the displaced volumes for recovery. Docker restarts invalidate in-memory room grants and spectator sessions.

## Stage 9 competitive launch

The production Compose defaults open Endless Arena, the verified Ranked Duel queue and Practice Duel (AI). The local sandbox remains accessible. A separate direct human duel requires `UNRATED_DUEL_ENABLED=true`. Duo Battle and Ranked Survival each require their own opt-in flag. Team Wars uses the development preview allowlist. The existing private-room admission still uses its original grants. The rollout keeps two room slots, a maximum of 25 seats per room and zero rival rewind. See the [competitive release report](../COMPETITIVE_MULTIPLAYER_REPORT.md).

Before activation, use the existing SSH alias to confirm the live revision, zero active players, the two provider status flags and available disk space. A verified real account is required for each ranked competitor. `tests/deployment/competitive-preflight.mjs` runs on stdin in the deployed game container and prints only aggregate account and mode information. Use the current release's `backup.sh` at the approved maintenance window to capture the database and pending receipt volume together. Preserve a private copy of the associated `production.env` on the host. Verify the checksums and archive catalogs, then use the normal immutable release activation.

After activation verify the release marker, both image labels, HTTPS readiness, schema version 11 and the currency ledger. Run the two-browser competitive smoke in a quiet window, then exercise private and Endless multiplayer and the mouse-steered AI absorption check. The smoke opens two separate practice rooms and confirms that a fresh guest sees the sign-in requirement in the ranked lobby. The public rated match check requires two eligible accounts. For an isolated preflight, `pnpm exec tsx tests/deployment/competitive-ranked-browser.ts` verifies four accounts using its local mailbox and settles two simultaneous games against a disposable schema. The read-only preflight reports the consistency of up to 100 recent completed Duels without exporting account identifiers. The local smoke runs against the compiled client using `pnpm exec tsx tests/deployment/competitive-browser.ts --local`; the HTTPS smoke reads `PLAYTEST_BASE_URL`. The live AI test requires a server-confirmed bot kill, a consume receipt and subsequent victim removal. Loopback-only ops metrics report the previous five-second server event-loop window after enough samples have accumulated.

### Competitive rollback

The Stage 8 production image revision is `9b1d728546b4d9c621824677e298f078e6b69f16`. During a rollback window let in-progress matches finish where possible, close new ranked admissions and preserve a fresh database and receipt backup before changing the writer. Drain pending competitive receipts with the Stage 9 writer. Stage 8 cannot replay those receipts. Restore the prior release environment values and use the previous release's `activate.sh`. The Stage 9 database additions can stay in place for an application-only rollback. Confirm public readiness, reconnect an ordinary guest and reconcile the currency ledger. If a database restore is required, restore the coordinated archive into a new database and receipt volume and verify it before switching the active service. Restoring a snapshot changes the visible state to its checkpoint time.

The approved Stage 9 release `7dac7073833103256e819b28468a23d3d67d50ec` activated on December 4, 2026 at 06:19 Pacific. Its coordinated Stage 8 rollback checkpoint is `/opt/mutant-io/backups/20261204T141837Z-RTjNWa`. That directory contains the verified PostgreSQL dump, receipt archive, previous image revision and protected environment. The prior image revision is also tagged locally as `rollback/pre-stage9-competitive`. Production uses schema 11. Rated public acceptance awaits an operator-configured verification provider and two eligible players. [Production results](../COMPETITIVE_MULTIPLAYER_REPORT.md)

## Stage 10 progression and economy

Stage 10 migrates the progression schema from 11 to 17: seasons (12), Battle Pass (13), missions and achievements (14), shop and storefront (15), seasonal events and ranked season rewards (16) and product analytics (17). Every step adds tables, nullable columns or defaulted columns, or widens the `cosmetic_catalog` currency check. Nothing existing is dropped or rewritten. On a seeded schema-11 copy with 40 accounts, the upgrade took 578 ms and left all 579 existing rows in 33 tables unchanged. The ledger had no mismatches. Run `tests/deployment/migration-preservation.ts` against a snapshot to repeat the check.

Before activation run `deploy/online-backup.sh` for a database checkpoint, and record its directory. `activate.sh` then migrates before starting the new server. Keep `production.env`. Add `ANALYTICS_OWNER_EMAILS` if the dashboard should have an owner. `BATTLE_PASS_DEV_GRANTS` must stay unset: the server refuses to start with it in production.

### Stage 10 rollback

For an application rollback, close new ranked admissions, let the receipt outbox drain and run the previous release's `activate.sh`. The schema stays at 17. The previous release's migration only adds missing versions. A rehearsal ran the schema-11 release's repository against a migrated schema. It started, read existing profiles, recorded a life, bought and equipped a coin design, created a guest and reconciled with no mismatches. The Stage 10 release then read the same data and also reconciled. Stage 10 rows stay stored. The older client lists only designs in its own catalog and draws only its four known slots, so new designs and the nucleus, banner, elimination and victory slots are ignored until the Stage 10 release returns. Battle Pass, missions, the shop and analytics are unavailable meanwhile.

Restore the pre-activation checkpoint into a new database only when data written after activation must be discarded. Follow the recovery procedure above, verify the restored ledger and keep the displaced volume.

The approved Stage 10 release `b07ba570d0ae9941510dd50699e10edcb65a050d` activated on December 7, 2026 at 04:24 UTC and migrated production to schema 17. Its database checkpoint before activation is `/opt/mutant-io/backups/online-20261207T042150Z-ACMWgt`, taken from release `7b635af0c9ed424f7b7a9691d67ce360c87896b3`. When restarting the stack by hand, restart the server before the database so the server's final analytics flush can reach it. [Production results](../STAGE_10_RELEASE_REPORT.md)

Client-only release `e4372138ae666bbe103cb4a9250351333d1c5a06` replaced it on December 7, 2026 at 13:53 UTC with no migration. Its checkpoint is `/opt/mutant-io/backups/online-20261207T135136Z-uAAIYW`. To roll back, run release `b07ba57`'s `activate.sh`; both use schema 17.

## Stage 11 real-money payments

Stage 11 migrates the schema from 17 to 25: payment orders, events and fulfillments (18), checkout request keys (19), the webhook inbox (20), the admin portal (21), unreleased offers (22), membership periods (23), refunds, disputes and reversals (24) and charged totals (25). Every step is additive. A rehearsal restored the pre-activation checkpoint into a separate database on the host and migrated it in under a second; profiles, balances and inventory were unchanged and the ledger reconciled.

`tests/deployment/payment-preflight.mjs` prints read-only counts (schema, balances, payment orders and integrity counters) without identifiers or credentials:

```sh
compose exec -T server node --input-type=module - < payment-preflight.mjs
```

Release `b476d062801f2a583657a3865794a72f59cd40a4` activated on December 8, 2026 at 00:57 UTC with payments **disabled** (`production.env` sets no payment variables). Its checkpoint is `/opt/mutant-io/backups/online-20261208T005653Z-N54tsZ`, taken from release `e4372138`. `ADMIN_EMAILS`, `ANALYTICS_OWNER_EMAILS`, `SUPPORT_EMAIL` and `PAYMENT_OWNER_ACCOUNTS` were then set to the owner and the server recreated. Turning payments on follows [payments-activation.md](payments-activation.md). [Release report](../STAGE_11_RELEASE_REPORT.md)

### Stage 11 rollback

While no payment exists, run release `e4372138`'s `activate.sh`; the schema stays at 25 and the older release ignores the payment tables. Once live orders exist, never restore an older backup over the live database and roll back only to a Stage 11 release, because older releases cannot process webhooks. See [payments-activation.md §4](payments-activation.md#4-rollback-that-preserves-payments).

### Attacker-view absorption and QWER abilities

Release `9aef008c20e89358f83fcba7890b37092e7de714` activated on December 8, 2026 at 11:40 UTC with no migration. It raises the default rival rewind to 1,000 ms and changes the arena protocol from 13 to 14, so open clients must reload. `production.env` does not override `LAG_COMPENSATION_MS`, and the running server reads 1000. The database checkpoint before activation is `/opt/mutant-io/backups/online-20261208T113645Z-w1aTBM`, taken from release `b476d062801f2a583657a3865794a72f59cd40a4`. Readiness, `tests/deployment/online.ts` and `tests/deployment/browser.ts` passed against the public origin. On the second run, `tests/deployment/mouse-absorption.ts` recorded a server-confirmed bot kill at 397 ms RTT. The first run failed while reading page state, before any kill. To roll back, run release `b476d06`'s `activate.sh`. Both releases use the same schema.

### Consistent absorptions up to 300 ms

Release `7d41b0b65121d5379fd19bfc30ff47a9d9319296` activated on December 8, 2026 at 18:45 UTC with no migration. It changes the arena protocol from 14 to 15, so open clients must reload. The database checkpoint before activation is `/opt/mutant-io/backups/online-20261208T184454Z-OEVsWT`, taken from release `9aef008c20e89358f83fcba7890b37092e7de714`. Readiness, `tests/deployment/online.ts` and `tests/deployment/browser.ts` passed against the public origin. The first `online.ts` run timed out connecting while the edge restarted. In three `tests/deployment/mouse-absorption.ts` runs, the live bots never came within reach, so the runs recorded no kill. Before release, `pnpm profile:feel` passed at 50 and 300 ms RTT with no undo caused by the netcode, and `pnpm profile:latency` passed from 20 to 500 ms. To roll back, run release `9aef008`'s `activate.sh`. Both releases use the same schema.

### Emoji reactions, in-cell names and clan identity

Release `f46c92a132eaecbf54e68576c56366c7050a211b` activated on December 8, 2026 at 21:10 UTC with migration 26. The migration numbers clans, adds the catalog and custom clan logo tables and seeds the `clan.custom-logo` offer. Production had no clans, so no existing clan was renumbered. The arena protocol stays at 15; reactions and clan marks are additive. The database checkpoint before activation is `/opt/mutant-io/backups/20261208T210954Z-xBBT0P`, taken from release `7d41b0b65121d5379fd19bfc30ff47a9d9319296`. After activation, schema version 26, readiness, the ledger reconciliation (no mismatch), `tests/deployment/online.ts` and `tests/deployment/browser.ts` passed against the public origin. Later that day admin-only sandbox payments were enabled (see Payments above). The in-container `payments/sandbox-check.js` confirmed all nine sandbox prices, including `clan.custom-logo`, and the webhook endpoint. Anonymous visitors see the catalog disabled, and an unsigned webhook is refused with 400. To roll back, restore the checkpoint by the recovery procedure and run release `7d41b0b`'s `activate.sh`; the older release ignores the new tables, but restoring keeps the schema and code matched.
