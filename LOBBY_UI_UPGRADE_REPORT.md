# Stage 10.1 · Observation Field lobby

Stage 10.1 is a local release candidate dated December 4, 2026. It gives the equipped organism the center of the lobby, keeps match selection visible and connects progression and social controls to their existing services. The public Endless Arena now admits humans only. Practice starts a separate unrated duel against a server-controlled AI.

## Lobby and account behavior

| Destination                           | What the player gets                                                                                                                                                                                                  |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Endless Arena                         | **Quick Play** joins or creates a public human-only room immediately. Guests can set a name and play.                                                                                                                 |
| Ranked Duel                           | **Find Ranked Match** opens the account gate for guests. An eligible signed-in player's explicit click requests the Duel queue once. The server owns readiness, admission and results.                                |
| Duo Battle and Ranked Survival        | **Find Duo Match** and **Find Survival Match** use their own queues when advertised. Closed modes show their availability on the card.                                                                                |
| Team Wars                             | An explicitly offered development preview is labeled **Unrated Preview**. Public availability follows the room directory.                                                                                             |
| Practice                              | **Start Practice** opens a best-of-three, unrated AI Duel. **Ready to play** starts the countdown. **Play sandbox** remains available for offline training.                                                           |
| Private Rooms                         | Create and Join use the existing room grants. The host chooses whether to enable AI.                                                                                                                                  |
| Shop and Collection                   | Shop opens the cosmetic catalog. Collection opens owned items and allows equipping them. Both use existing prices, inventory, currency transactions and guest migration.                                              |
| Missions, Seasons and Featured events | Daily missions and achievements use the progression service. The season card shows the configured Duel season, rating and placements. The event card identifies a public arena announcement or opens the event guide. |
| Profile and social navigation         | Profile, Friends, Party, Clans, History, Rankings and the notification inbox open their existing panels. Clans explains its server flag when closed.                                                                  |
| Battle Pass and weekly missions       | Both are visibly marked **Coming soon**. The lobby issues no pass purchases, tiers, claims or weekly rewards.                                                                                                         |

The top bar reads the signed-in player's display name, chosen profile avatar, level, rank, coins and crystals. Signing in replaces the guest name controls. A visitor without a saved account sees a dash for unavailable currency. Browsing the landing page leaves PostgreSQL guest creation at zero. The screenshot account’s balance and mission progress came from an isolated test database. The test recorded a life through the progression adapter and bought and equipped Tidal Ink before upgrading the guest.

## Implementation boundaries

- The client selects an explicit launch intent from the server directory. Selection makes no network mutation. The primary action dispatches that intent. A closed ranked queue has no ranked launch action. The existing unrated Duel preview, if offered, is separately named in Public rooms.
- `GET /social/session?view=lobby` projects only the cookie owner's identity and progress. The old lightweight session response is still available. The lobby and collection share the same PostgreSQL progression calculation, and the lobby reads its projection in one read-only repeatable-read transaction. The client refreshes after relevant panels, after gameplay, on returning to the tab and at the UTC daily reset.
- The existing public room directory carries event kind and announced, active or ending phase for Endless rooms. It contains no event coordinates, participants or private-room announcements. Directory polling pauses in hidden tabs. Room simulation and snapshot frequency do not depend on lobby polling.
- The game-mode rules define an opponent policy. The room admits population bots only for an invited private arena with AI enabled. The existing Practice Duel controller still adds its own AI competitor and uses ordinary simulated inputs. `PRACTICE_DUEL_ENABLED` is a server-only flag, defaults to true and is independent of `RANKED_DUEL_ENABLED`. Public ranked Duel remains human-only.
- The Observation Field reuses the original organism atlas, environment, wordmark, camera and cosmetic marks. The renderer owns animation. React subscribes to displayed UI values such as zoom. Inventory, cosmetic previews, social and ranked panels, settings and the sandbox load on demand. The Pixi ticker stops for modal overlays, hidden documents and an off-screen preview. Reduced motion freezes the organism pose and limits the active ticker to 15 Hz.
- Desktop uses three columns. Tablet puts the activity cards under the specimen and launch controls. Phone uses a scrollable lobby body with persistent navigation. The document stays at viewport size. Native modal focus management, keyboard activation and development-only diagnostics retain their existing entry points.

## Screenshots

All five PNGs were taken from the compiled client and inspected at their stated CSS viewport sizes. Desktop and touch runs used the same returning-player fixture in separate databases. The fixture showed 13 coins, zero crystals, an unplaced rating of 1000 and the equipped Tidal Ink skin. At capture time the local directory had zero arena players. The desktop and touch layouts both passed the document width and height checks.

| Screen          | Release capture                                                |
| --------------- | -------------------------------------------------------------- |
| Desktop         | [1920 × 1080](docs/screenshots/stage-10-1/lobby-1920x1080.png) |
| Laptop          | [1366 × 768](docs/screenshots/stage-10-1/lobby-1366x768.png)   |
| Wide desktop    | [2560 × 1440](docs/screenshots/stage-10-1/lobby-2560x1440.png) |
| Portrait tablet | [820 × 1180](docs/screenshots/stage-10-1/lobby-820x1180.png)   |
| Portrait phone  | [390 × 844](docs/screenshots/stage-10-1/lobby-390x844.png)     |

## Verification environment

Tests use the local Windows workstation, Intel Core i7-13700, Node 20.18.0, the committed pnpm lockfile, real Colyseus sockets and isolated PostgreSQL schemas. OAuth tests supply a local consent and token-exchange fixture. The application handles its ordinary state, callbacks, sessions, identities and guest migration. The release tests start independent Chromium contexts or persistent browser profiles. Mobile dimensions and touch use browser emulation. The rendering sample used WebGL through ANGLE and SwiftShader.

## Verification gates

The final serial Vitest run passed **520 of 520** tests in 50 files, including deterministic simulation, real sockets, account persistence and all four new mode-routing cases. Strict TypeScript checks and the production workspace build passed. The full browser run exercised desktop and touch Chromium and a separate touch WebKit social project. The presentation regressions also captured the menu, gameplay, splitting, settings and death at 1366 × 768, 1920 × 1080 and 390 × 844. The release captures above cover the wider desktop and portrait tablet as well.

Playwright discovered 105 cases. In 25.9 minutes the full matrix passed 102, skipped the desktop mouse-only case on touch, and stopped two three-round Duel cases during test-account setup. Both cases passed in a 3.8-minute rerun after the fixture initialized the saved social profiles. Across these runs **104 of 104 applicable browser cases passed**. All three touch WebKit social cases passed in the full matrix. Workspace formatting and ESLint passed.

## Release measurements

The size baseline was the archived `e483597` frontend from the preceding release. For each build, the HTML entry selected the JavaScript and stylesheet below. Both sets were compressed with the same gzip level 9. Lazy chunks, art and fonts are separate requests.

| HTML entry assets | Previous raw bytes | Candidate raw bytes | Previous gzip bytes | Candidate gzip bytes |
| ----------------- | -----------------: | ------------------: | ------------------: | -------------------: |
| JavaScript        |            370,132 |             263,176 |             118,909 |               84,663 |
| CSS               |             58,280 |              69,797 |              14,180 |               16,954 |
| Combined          |            428,412 |             332,973 |             133,089 |              101,617 |

The compressed entry assets decreased by 31,472 bytes (23.6%). The repository's test-only WebGL probe counted actual draw calls with the same equipped organism before opening Battle Pass, while its modal was open and after closing it. The captures used a software GPU. These short samples measure suspension and resumption. A hardware FPS estimate would require testing on a physical GPU.

| Viewport    | Visible draws / interval | Modal draws / interval | Resumed draws / interval |
| ----------- | -----------------------: | ---------------------: | -----------------------: |
| 2560 × 1440 |            15 / 1,127 ms |           0 / 1,001 ms |            15 / 1,101 ms |
| 820 × 1180  |            19 / 1,112 ms |           0 / 1,010 ms |            21 / 1,079 ms |

The probe counted two React commits across the six windows, with at most one in any window. A separate seeded workload exercised 900 simulated seconds, 104,481 AI decisions, 72 completed lives and 87 peak cells. The mass-accounting error and protected deaths were both zero. Tick durations were 1.162 ms at p50 and 4.162 ms at p95. The workload used seed 1701.

## Real-socket load

The load client opened real SDK connections over loopback, drove movement and actions and sampled eight seconds after room warm-up. The server and SDK peers shared one process. These runs used the workstation with the browser and database test suites stopped.

| Room            | Human peers | Living AI at end | Tick Hz | Tick p95 ms | Snapshots per client/s | Full snapshot batch p95 ms |
| --------------- | ----------: | ---------------: | ------: | ----------: | ---------------------: | -------------------------: |
| Endless         |           2 |                0 |   30.08 |        1.02 |                  19.97 |                       5.69 |
| Endless         |          10 |                0 |   29.97 |        1.66 |                  19.98 |                      11.63 |
| Endless         |          25 |                0 |   30.00 |        2.10 |                  20.00 |                      17.95 |
| Private with AI |           2 |               38 |   30.12 |        3.92 |                  19.99 |                       5.21 |
| Private with AI |          10 |               30 |   30.10 |        3.17 |                  19.99 |                       9.77 |

All five runs recorded zero connection failures and zero simulation overruns. Endless maintained zero bot seats at the start and end of every run. In an earlier run with concurrent browser regressions, the 25-human sample dropped to 13.18 snapshots per client/s and the 10-human mixed room to 5.74. These short local runs leave sustained production capacity unmeasured.

## Prediction and transport regression

The repository's two-browser latency harness drove two human Endless clients over an ordered link with variable delivery delays. Movement and split latency are browser input to the first local render sample showing the change. RTT is the browser's measured socket round trip. Display scan-out is outside these measurements.

| Target RTT ms | Measured RTT ms | Local move ms | Local split ms | Snapshot Hz | Interpolation underruns |
| ------------: | --------------: | ------------: | -------------: | ----------: | ----------------------: |
|            20 |              67 |           1.7 |            3.6 |       19.91 |                       0 |
|            50 |              72 |           2.6 |            3.6 |       19.87 |                       0 |
|           100 |             149 |           2.7 |            3.9 |       19.84 |                       1 |
|           150 |             167 |           1.4 |            6.3 |       20.01 |                       2 |
|           250 |             545 |           1.1 |            5.2 |       19.73 |                       2 |
|           350 |             376 |           1.1 |            3.8 |       20.09 |                       2 |
|           500 |             545 |           1.9 |            4.3 |       18.60 |                       1 |

All seven profiles passed action deduplication, respawn, stopping and authoritative contact checks. The two pursuit traces at every profile recorded zero false-cover samples. Local stopping position error was zero in all seven trials.

## Issues found during verification

The phone's full-width specimen anchor intercepted taps on the zoom controls. The trace identified the decorative element as the hit target. The anchor now ignores pointer input, and the camera controls have their own stacking order. A release-browser check exercises zoom and reset.

The lobby used to show the guest nickname before the first account response. It now presents a neutral account control while identity is pending and keeps Quick Play enabled. Choosing ranked sends the explicit queue intent to the ranked panel, where server eligibility decides whether it can start. A delayed-response test covers this initial state. The three-round signed-in test used to fill the guest name. It now initializes each social profile through the authenticated account endpoint, saves the chosen name, then checks the name displayed in the lobby before joining.

Two earlier browser fixtures expected public bot population or the old Duo button text. They now create an AI-enabled private room or choose **Duo Battle → Find Duo Match**. The development-only bot visibility, team authority and match-result assertions still run.

A Survival regression also exposed a timing assumption in its existing shutdown fixture. A grace expiry changes the live player count immediately. The next fixed simulation tick assigns placement alongside any simultaneous eliminations. The fixture now observes that tick before triggering its deliberate host shutdown and still requires eighth place, a void match and zero rewards.

## Multiplayer regressions

Two newly registered accounts completed a 2–0 rated Duel from the release lobby on desktop at 100 ms target RTT and again on touch Chromium at 200 ms. Both ready confirmations, round progression, results, history rows and final ratings of 1020 and 980 were checked. The link recorded 25 and 26 ordered-delivery stalls respectively. These fixtures use short test rounds. A separate browser restart preserved the original guest account, equipped item, balance and ranked eligibility after Google registration.

The two three-round preview regressions each reconnected during a round transition, observed an elimination, a timeout win and a timeout draw, then completed a fresh 2–0 rematch with no ranked history grants. The 15-second round deadlines measured 14.965–14.977 seconds on desktop and 14.965–14.969 seconds on touch. These tests used a 200 ms target RTT.

Another pair of browser contexts joined the same public room. The server counted exactly two players with a configured population target of 20. The second browser saw the host's real arena event announcement through the lobby directory. Practice created a separate AI Duel, the AI moved, the player split, and the ranked matches and competitive history tables stayed empty. A separate flag combination kept Ranked Duel closed while the **Find Duo Match** and **Find Survival Match** actions opened their respective ranked panels.

At both 100 and 350 ms target RTT, a mouse-steered attacker absorbed a moving AI in an invited mixed room, and a split attacker absorbed a human. Each of the four cases produced one server consumption, one death and one browser receipt with zero rewind. The fixture supplies controlled initial positions. During the first combined run, the second room's invitation UI timed out while the frontend was being rebuilt. The 350 ms cases passed after the build had settled.

The release-format smoke opened two independent Practice rooms using desktop and touch clients. Both players read the live F3 diagnostics and split their cell. Each room contained one human and one AI. The directory returned to zero humans after both left. The browsers reported zero page errors.

## Reproducing the checks

Start the local PostgreSQL service with `pnpm db:up`. Run the root formatting, lint, type check, test, build and browser commands specified in AGENTS.md. For release screenshots, build the workspace and run the controlled Google browser test with the compiled directory and screenshot directory set in PowerShell.

```powershell
$env:LOBBY_RELEASE_DIR = 'apps/client/dist'
$env:STAGE10_SCREENSHOTS = 'docs/screenshots/stage-10-1'
pnpm exec playwright test tests/browser/google-session.spec.ts
```

`pnpm exec tsx tests/deployment/competitive-browser.ts --local` runs the two-room release smoke. For the socket workloads, use `pnpm load:arena '--counts=2,10,25' --seconds=8` in PowerShell. Add `--mixed` to choose an invited room with host-enabled AI. `pnpm profile:bots --seconds=900` runs the seeded simulation.

## Scope

The public service was outside this local stage. The complete seasonal progression engine, Battle Pass rewards, weekly missions, premium purchase flow and seasonal reward grants belong to later stages. Live Google consent, a public rated match, physical phone GPU performance and production capacity were outside this verification.
