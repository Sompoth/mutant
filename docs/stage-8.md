# Stage 8 · Guest progression and cosmetics

The lobby collection contains the guest wallet, daily missions, lifetime records and a 12-item cosmetic catalog. New guests receive the Field Scout badge. Earned coins pay for cosmetics. The independent ability shop stays usable during play, has translucent cards and closes on an outside pointer press or Escape. [Economy specification](economy.md)

## Reproduce the gate

Run `pnpm install --frozen-lockfile` and `pnpm db:up` from the repository root. The API listens on port 2567 and Vite on 5173 after `pnpm dev`. The database connection defaults to loopback port 15432. Apply migrations explicitly with `pnpm db:migrate` and verify the ledger with `pnpm db:reconcile`.

Run the root format, lint, typecheck, test, build and browser commands from the README. Database integration tests allocate independent schemas and temporary receipt directories. Playwright exercises a real public room in which its host places nutrients for a deterministic encounter. A guest eats them, banks the life, buys an emote, closes the page, restores its persisted guest cookie in a fresh browser context and sends the equipped emote to an independently authenticated browser. The new guest sees its own starting wallet. Real WebSocket tests exercise appearance changes during stealth, reconnection, death and respawn. The authenticated load harness accepts `pnpm load:arena --cosmetics`.

### Container restart gate

These PowerShell commands create a dedicated test stack. Use them in a separate terminal so its port overrides stay scoped to this playtest.

```powershell
$env:WEB_PORT = '18089'
$env:DB_PORT = '15439'
docker compose -p mutant-stage8-check up -d --build --wait
pnpm exec tsx tests/deployment/guest-restart.ts
docker compose -p mutant-stage8-check down
```

The deployment verifier obtains its cookie through nginx, joins with a real SDK client and steers toward ordinary food. It banks a life, claims eligible missions, spends 8 coins on Tidal Ink and equips the skin through the HTTP API. It restarts this project's PostgreSQL and game-server containers in reverse IP-address order to exercise Docker DNS, authenticates with the original cookie and compares the complete profile. The verification stack has separate ports, database and receipt volumes.

## Verification results

The production build, strict type checks, migrations and reconciliation passed. Vitest passed 143 tests in 20 files. The full Chromium suite passed all 44 desktop and touch-emulated scenarios in 9.2 minutes. The two focused mobile return-and-respawn scenarios also passed. Browser captures cover the menu, arena and death summary at 1366 × 768, 1920 × 1080 and 390 × 844. The development diagnostics identified WebGL. The test runner removed its temporary database schemas after shutdown on Windows.

In the final production-container check, a guest ate 205 nutrients over two public lives, earned 72 XP and banked 23 coins. After spending 8 coins it returned with 15 coins and Tidal Ink equipped. The game server changed IP during the restart. The original cookie retrieved the identical profile through the running nginx proxy. Ledger reconciliation found zero mismatches. The production API returned HTTP 404 for the development crystal grant and kept the wallet at zero crystals. The PostgreSQL tests exercised simultaneous purchases and claims, rejection of invalid and unowned items, the UTC boundary, the daily cap, append-only accounting and recovery from a failed SQL write. The recovery test replays a durably queued receipt after a commit with a lost acknowledgement. A separate room test covers a guest using two seats, and the event-credit regression verifies that a respawn cannot claim earlier participation again.

A repeated restart exchanged the database and server IP addresses. nginx initially kept the old game-server address and returned HTTP 502 while the server's direct health check passed. The Compose proxy now uses Docker DNS with an upstream that refreshes every two seconds. The restart gate keeps the browser-facing proxy running throughout.

### Authenticated room workload

On Windows with Node 20.18.0 and an Intel Core i7-13700, the loopback harness admitted real SDK guests with independently issued credentials and the Field Scout badge equipped. Each row covers 15 seconds. The ordinary room population policy was enabled. The final measurements ran with the browser suite idle. The test subscriber reads visible owner IDs directly from the moving-body frames so static nutrients add no per-frame inventory work.

| Guests | Living AI at end | Simulation ticks/s | Snapshots/guest/s | Tick p95 |
| -----: | ---------------: | -----------------: | ----------------: | -------: |
|     10 |               30 |              29.98 |             19.99 |  1.22 ms |
|     25 |               15 |              29.97 |             20.05 |  0.94 ms |
|     50 |                2 |              30.00 |             20.07 |  1.17 ms |

## Scope

Anonymous recovery depends on the original browser credential. Private arenas and sandbox play are practice modes. Offer previews and opt-in development crystal grants are confined to development. Real payments, account linking and multi-server coordination remain future work. Round and oval arenas remain on the roadmap. Stage 9 covers performance, security and balance review.
