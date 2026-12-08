# MUTANT.IO

A browser game about growing and dividing microscopic organisms. Choose **Quick Play** for a shared public arena or **Play sandbox** to practice locally. Both modes use the same simulation and PixiJS renderer. [Development plan](DEVELOPMENT_PLAN.md)

## Run locally

Use Node.js 22 LTS or the supported Node 20.18+ line, and pnpm 10.30.3. If pnpm is missing, install the pinned release with `npm install --global pnpm@10.30.3`.

```sh
pnpm install --frozen-lockfile
pnpm db:up
pnpm dev
```

Open [the observation field](http://127.0.0.1:5173/) and [the server health endpoint](http://127.0.0.1:2567/health). The browser requests `/health` on its own origin. Vite forwards that request to the server. The diagnostics panel is available in development builds. If Vite reports that port 5173 is occupied, open the existing URL first. To run a second workspace instance, give it distinct `CLIENT_PORT` and `SERVER_PORT` values.

All defaults work without configuration. To change the client or server host, port, or proxy target, copy [.env.example](.env.example) to `.env` in the repository root and restart the development command. Set `CLIENT_PROXY_TARGET` when the server runs on another host. Local development requires no account or external service.

## Guest progression

Open **Collection** in the lobby for your coin balance, cosmetic previews, daily missions and personal records. End a public life by leaving or being absorbed to bank its rewards. Once you have 8 coins, you can buy **Tidal Ink**, equip it and see it in your next arena. Ability packs use mass during the current life. [Progression and economy](docs/economy.md)

PostgreSQL runs locally in Docker. The server applies migrations and seeds the catalog on first connection. Local practice and guest arena entry also work during a storage outage. Run `pnpm db:up` before the integration or browser suites. Tests create isolated schemas in PostgreSQL. `TEST_DATABASE_URL` selects an alternative test database. [Stage 8 verification](docs/stage-8.md)

## Player accounts and the field network

Open **Field network** in the top bar to claim a username, edit your profile, find friends, form a party or review match history. Profiles start private. Set visibility to public to share a profile link. Ready party members enter a reserved private arena together. Private practice records earn zero XP and coins. Hosts can enable spectators, allow their friends to join an unlocked room, and manage members through **Room & invite**.

Under **Account**, register your current guest to retain its collection. Finish the email verification link in the browser that started registration, then choose a password. Google linking and sign-in appear when configured. Email registration and recovery require a configured sender. Clan membership is available when the host enables it. [Social stage verification](SOCIAL_FEATURES_REPORT.md) · [Configuration and recovery](docs/deployment.md)

## Play online

Enter a guest name and choose **Quick Play**. **Public rooms** shows available arenas, human seats and living AI. Choose **Create private room** to host friends, then open **Room & invite** and copy the link. A friend opens the link, enters their guest name and supplies the room password if one was set. For a LAN playtest, set `CLIENT_HOST=0.0.0.0` in the root `.env`, restart the development servers and open the lobby using the host computer’s LAN address before copying an invitation. Hosted invitations use the current site address. **How to play** starts the skippable training basin. The bottom bar shows the room ID, connected humans and living AI separately. Public arenas aim for 40 participants. AI opponents forage, hunt, flee and engage each other and guests. Their names start with **AI ·** on the field, minimap and leaderboard. In development, open **AI diagnostics** to see what nearby opponents are doing. New arrivals receive a three-second shield. Splitting, ejecting, activating an ability or firing a counter-tool ends it early.

A dropped connection leaves your cells in play and vulnerable. Keep the tab open to reconnect within the default 12-second window. **Play again** starts a new life at a random clear location at least 2,400 world units from where your last cell died. After a server restart or expired reservation, **Join new arena** starts fresh. The room capacity, snapshot rate, spawn shield and reconnection window are configurable in the root environment. Set `ROOM_POPULATION_TARGET` to a total participant target or to `0` for human-only rooms. `BOT_DIFFICULTY` accepts `easy`, `normal` or `hard`. [Room protocol](docs/stage-3.md) · [Opponent behavior and measurements](docs/stage-4.md)

In both modes, every second of a life drains 0.2% of the organism’s current total mass, down to 10. A 40-mass organism with no food retains about 35.5 after one minute. Cells above 240 also lose 0.4% of their excess per second. Splitting distributes ordinary metabolism across all your cells.

## Evolution

Each ability has its own key: **Q** Rapid Dash, **W** Energy Shield, **E** Spiky Carapace and **R** Stealth. The ability bar shows the same four buttons. Peak mass unlocks each ability for the current life. The first press buys a pack with current mass and uses one charge at once. Later presses use the remaining charges, and a press with an empty pack buys another one. Every purchase leaves at least 10 mass. Each ability has its own cooldown, so you can shield while the dash recharges. One ability is active at a time. Your organism returns to its ordinary form when the timer ends. A reconnect preserves your charges and cooldowns. A new life starts with empty packs. In WASD mode, W moves up and **F** casts Energy Shield.

| Pack           | Peak mass | Price in mass | Uses | Active time | Cooldown |
| -------------- | --------: | ------------: | ---: | ----------: | -------: |
| Rapid Dash     |       150 |            12 |    3 |       0.4 s |     12 s |
| Energy Shield  |       300 |            20 |    2 |       2.5 s |     20 s |
| Spiky Carapace |       400 |            28 |    2 |         3 s |     18 s |
| Stealth        |       500 |            36 |    1 |         3 s |     18 s |

Spiky splits one eligible cell per rival on contact during a cast. Shielded and phased rivals are protected. Stealth breaks early when you split, eject or use a counter-tool. [Room rules, controls and verification](docs/stage-7.md)

## Counter-tools

Each new life starts with one use of each tool. Point the cursor or steer with the joystick, then press a number or tap the tool button to fire. Each cast spends one use, even on a miss. The button shows how many uses remain and when the tool will be ready again.

| Shortcut | Tool         | Effect                                                                                                                                                                                                                           | Cooldown | Refill             |
| -------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------ |
| **1**    | Disruptor    | Fires from your mass-weighted center toward the cursor, with a range of 620 units plus the largest cell radius. The first physical rival blocks the shot. Hitting an active Energy Shield or Spiky Carapace ends it immediately. | 6 s      | 3 uses for 12 mass |
| **2**    | Reveal Dust  | Each cell reveals phased opponents within 450 units of its edge for up to 1.5 s. Revealed opponents stay intangible.                                                                                                             | 12 s     | 2 uses for 8 mass  |
| **3**    | Repulse Wave | Every cell pulses out to 265 units. A rival in overlapping waves receives the strongest push once.                                                                                                                               | 9 s      | 2 uses for 16 mass |

Open **Refill** beside the tool buttons to buy packs with your current mass. Purchases leave at least 10 mass across your cells. You can stock up during cooldown. Unused charges last until death and survive a reconnect to the same life. Open **Settings → Counter-tool controls** for the tool descriptions during play.

Pulse range is measured between cell edges. Spawn protection resists all three tools. Equipment, remaining charges and the original ability cooldown survive disruption. [Balance observations](BALANCE_LOG.md)

Disruptor leaves a cyan bolt trail from your group’s center of mass. It can bank off arena walls and hit a rival on the return path within its original range. Reveal Dust spreads in a violet cloud, and Repulse Wave sends out two mint rings. With reduced motion, the same cues briefly mark the shot path or affected area.

Ejected pellets, moving hazards and cells rebound from the walls. Glancing hits preserve sideways motion. A pellet that banks into a hazard pushes it in the direction it arrives.

Glowing diamonds carry an ability that activates as soon as you eat it, including before you unlock it. It replaces the current active effect and preserves your pack charges and cooldowns. Each arena keeps at most 16 diamonds and 16 hexagons, so they stay occasional finds. Eating a glowing hexagon adds one use of its pictured counter-tool for this life.

## World events

Every three to five minutes, the arena announces an event and marks its location on the minimap. You have 15 seconds to approach or steer clear.

- **Golden Rain** lasts 45 seconds. Collect golden diamonds worth 6 mass each.
- **Black Hole** lasts 30 seconds. The outer ring pulls organisms, nutrients and ejected mass inward. The inner ring drains mass. Steer outward to escape, even while shielded or phased.

Afterward, a personal summary shows what you collected or how long you were exposed and how much mass you lost. In a development session, open **Event tools** to trigger, inspect or cancel either event. [Event rules and verification](docs/stage-6.md)

## Play the local sandbox

You start at mass 40. Follow the food trail to the right to grow and reach a small purple dummy. Larger dummies can absorb you. A cell with at least 64 mass can eat an amber hazard. It gains the hazard’s 20 base mass plus any pellets the hazard absorbed, then fractures into available cell slots. A fresh hazard appears elsewhere. A single pellet now pushes an unobstructed hazard about 356 world units. The shared food target is 6,400 nutrients.

| Control                         | Action                                                                                                            |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Mouse or arrow keys             | Point to steer. Your last mouse aim stays active over controls and outside the window. Release an arrow to brake. |
| WASD                            | Select **WASD** in the steering menu for keyboard movement.                                                       |
| Touch                           | Drag the joystick to steer. Lift your finger to brake.                                                            |
| Space, right click or **Split** | Split eligible cells toward your last aim.                                                                        |
| Left click or **Eject**         | Click or hold to eject toward the cursor. Each split cell aims at the cursor. Touch uses the current heading.     |
| Q, W, E, R or ability bar       | Rapid Dash, Energy Shield, Spiky Carapace and Stealth. In WASD mode, F replaces W for Energy Shield.              |
| F1–F10 or reaction bar          | Show an emoji reaction above your cells. Players who can see you see it for three seconds.                        |
| \` (backquote)                  | Switch emoji pack: Mood, Team (help, pellets, regroup…) or Banter.                                                |
| **Play again**                  | Start another life in the same arena.                                                                             |

After the merge timer, bring split cells together or release steering to regroup. In online play, **Shift+F3** or the ping button opens live network diagnostics.

Each cell shows its owner's name in its centre. A clan member's cells also show the clan's logo above them, or the clan name when the clan has no logo. Every clan has a permanent number and is called “Team <number>” until its leader renames it. The leader can buy catalog logos with crystals or upload a custom logo after buying a Custom Clan Logo. Moderators remove offensive custom logos. [Clan identity](docs/economy.md#clan-identity)

Absorption compares the two individual cells. The attacker needs at least 1.25 times the target’s mass. The center distance must be at most the attacker’s radius minus 35% of the target’s radius. A 125-mass cell can absorb a 100-mass cell when their centers are within about 36.9 world units, subject to protection and ability rules.

In development, **Lab tools** can place food, dummies or a hazard ahead of your oldest cell, adjust total mass, show collision circles and spatial buckets, and reset the arena to a chosen seed. Starting another sandbox session also starts a fresh arena. [Stage 1 rules and verification](docs/stage-1.md)

## Display and sound

Open **Settings** in the header in either the observation field or the arena. **Low**, **Medium**, **High** (default) and **Ultra** control backing resolution, membrane detail, ambient motes and particle budgets. The renderer follows the display refresh rate and can reduce resolution during sustained slow frames. Each preset keeps opponents, hazards, food, physical pellets and the world boundary visible. **Motion** follows the operating system by default. Choose **Reduced** for a steady background, steady membranes and text feedback for actions.

**Ambient music** and **Sound effects** have independent volume sliders. Music starts muted. Playback begins after choosing Play or adjusting a sound control. The browser remembers these preferences locally when storage is available.

During play, rank compares the total mass of living players and practice dummies. The minimap shows the three regions, living opponents, your cell group and the current view. Local ping displays **N/A**. Frame rate measures the running renderer. The observation diagnostics report the separate HTTP health request. [Stage 2 verification](docs/stage-2.md)

## Root commands

| Command                                 | Purpose                                                                                                                     |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`        | Install the locked workspace dependencies.                                                                                  |
| `pnpm db:up`                            | Start the local PostgreSQL service on loopback port 15432.                                                                  |
| `pnpm db:migrate`                       | Apply versioned schema changes and catalog seeds.                                                                           |
| `pnpm db:reconcile`                     | Compare account balances with their ledger totals.                                                                          |
| `pnpm dev`                              | Build shared packages once, then watch both apps and all four packages.                                                     |
| `pnpm build`                            | Compile workspace dependencies in order, bundle the client in `apps/client/dist` and emit the server in `apps/server/dist`. |
| `pnpm test`                             | Run simulation, contract, prediction, HTTP and WebSocket integration tests.                                                 |
| `pnpm exec playwright install chromium` | Install the browser used by the end-to-end suite.                                                                           |
| `pnpm test:e2e`                         | Start an isolated client and server on ports 15173 and 12567 and run desktop and mobile Chromium tests.                     |
| `pnpm profile:events`                   | Run 120 event cycles with cleanup assertions and post-GC heap sampling.                                                     |
| `pnpm profile:bots`                     | Run 15 simulated minutes with 40 AI and a repeatable seed. Reports survival, consumption, entity counts and tick times.     |
| `pnpm load:arena`                       | Measure 10, 25 and 50 WebSocket guests with the regular AI population policy.                                               |
| `pnpm profile:network`                  | Exercise the real SDK and predicted replica at four simulated round-trip latencies with jitter and reconnects.              |
| `pnpm profile:latency`                  | Drive two independent Chromium clients at seven RTT settings with seeded jitter and ordered TCP loss-recovery stalls.       |
| `pnpm profile:interactions`             | Time local feedback and host confirmation for food, hazard, eject, ability and tool at seven RTT settings.                  |
| `pnpm profile:interest`                 | Measure subscriber frame construction and compare encoded cell bytes.                                                       |
| `pnpm soak:arena`                       | Run a five-minute, 25-guest room with reconnect, replacement and post-GC checkpoints.                                       |
| `pnpm lint`                             | Run ESLint, including React Hooks rules.                                                                                    |
| `pnpm typecheck`                        | Check application code, packages, tests and runner configs under strict TypeScript.                                         |
| `pnpm format` / `pnpm format:check`     | Apply or verify Prettier formatting.                                                                                        |
| `docker compose up --build`             | Build the production web and server images and serve the app on loopback port 8080.                                         |

To preview a release build without Docker, run `pnpm build`, then `pnpm --filter @mutant-io/server start` and `pnpm --filter @mutant-io/client preview` in separate terminals. Vite prints the preview URL.

Run `pnpm profile:client` to build and measure local play at the three Stage 2 viewport sizes. It reports the active adapter, average and 1% low renderer FPS, p95 frame duration and main-thread stalls. Use `--effects --timing-only` for timings during online play, or `--effects` for the Chromium DevTools, WebGL and React trace. `--webkit` selects the touch WebKit profile. `--low`, `--medium` and `--ultra` select an alternate preset. `--software` selects the Chromium headless shell used by the browser suite. [Rendering benchmark and methodology](RENDERING_PERFORMANCE_REPORT.md)

## Public playtest deployment

The production stack serves the client and secure WebSockets through Caddy, with PostgreSQL and the game server on private Docker networks. Build the Linux images on the workstation with `.\deploy\build-release.ps1`. The runbook covers the Hetzner CPX21 configuration, migrations, health and readiness, first-party measurements, backups, recovery and rollback. [Deployment runbook](docs/deployment.md) · [POC release report](POC_RELEASE_REPORT.md)

## Workspace

| Path                                         | Owns                                                                                          |
| -------------------------------------------- | --------------------------------------------------------------------------------------------- |
| [apps/client](apps/client)                   | Local and online sessions, input, camera, React HUD, prediction and PixiJS rendering.         |
| [apps/server](apps/server)                   | Public authoritative Colyseus rooms, per-seat visibility, HTTP and environment configuration. |
| [packages/shared](packages/shared)           | Versioned health, input, snapshot and standings contracts with input validation.              |
| [packages/simulation](packages/simulation)   | Seeded arena, fixed-step clock, entity index, movement and interaction rules.                 |
| [packages/game-config](packages/game-config) | Shared timing, physical units, balance values and local practice layout.                      |
| [packages/test-utils](packages/test-utils)   | Fixed-step replay helper used in tests.                                                       |
| [assets](assets)                             | Original brand, organism atlas, habitat artwork and bundled font licenses.                    |
| [tests/browser](tests/browser)               | Desktop and touch gameplay, viewport, HUD and connectivity checks.                            |

The lockfile pins transitive versions. The Vite 6 and Vitest 3 lines support the workspace's Node 20 runtime. Package installation enforces engine and peer compatibility. [Vite 6 Node support](https://vite.dev/blog/announcing-vite6#node-js-support) · [pnpm compatibility](https://pnpm.io/installation#compatibility)

See [architecture and deployment](docs/architecture.md) for the data flow and [AGENTS.md](AGENTS.md) for implementation and verification conventions.
