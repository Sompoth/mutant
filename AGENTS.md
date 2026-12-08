# Working on MUTANT.IO

The local sandbox and multiplayer rooms share one deterministic simulation. Check the requested stage and latest report before adding a feature. [Development plan](DEVELOPMENT_PLAN.md)

## Code ownership

| Unit                   | Responsibility                                                                                                             |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `apps/client`          | React menus and HUD, PixiJS rendering, browser input adapters and the network client. Keep each concern in its own module. |
| `apps/server`          | Process configuration, HTTP health, Colyseus transport and room authority. Owns the PostgreSQL progression adapter.        |
| `packages/shared`      | Wire contracts, protocol versions and small platform-neutral helpers shared by both apps.                                  |
| `packages/simulation`  | Deterministic state transitions for both the server and the local runner.                                                  |
| `packages/game-config` | Immutable gameplay and balance settings, including units.                                                                  |
| `packages/test-utils`  | Reusable fixtures and test helpers. Keep imports from this package in tests.                                               |
| `assets`               | Original artwork and asset source files. Record provenance for third-party material.                                       |

## Implementation rules

- Use strict TypeScript. Import workspace packages through their public `@mutant-io/*` exports. Keep platform-specific dependencies in the application that owns them.
- Put rules, validation and state transitions outside React components. Let the HUD subscribe to local session snapshots and send commands to that session. The active session owns inputs and the follow camera. The renderer owns Pixi resources, viewport sizing and cleanup.
- Supply elapsed time to the fixed-step clock and one input per owner to each arena tick. Keep IDs monotonic, visit candidates in stable order and draw world randomness from the arena seed. Keep browser APIs, network calls, file access and system clocks outside the simulation.
- Update the spatial hash whenever an entity moves, changes radius, spawns or disappears. Account for every mass source and sink. A player dies when their last cell disappears. Preserve the arena and its clock on respawn. [Rule order and mass accounting](docs/stage-1.md)
- Add a balance value once in `game-config`, with a meaningful name and unit. Keep deployment addresses, ports and secrets in environment configuration. Document new environment variables and distinguish browser-visible settings from server-only values.
- The server owns gameplay outcomes. Validate messages where they cross the network boundary, translate them into commands and publish server-owned state. Version incompatible wire changes and test their handling.
- AI belongs to the room. Feed bounded, staggered decisions through ordinary player inputs. Apply the same physical rules and visibility constraints to every owner. Keep connected-human counts, reconnect reservations and living-AI counts distinct. Exercise visibility with two clients and run the seeded bot and mixed-room workloads when AI behavior or load changes. [AI verification](docs/stage-4.md)
- Keep world event lifecycle, temporary entities and participant records in the host simulation. End and cancel through the same cleanup. Verify every phase on late join and reconnect, run `pnpm profile:events` and account for spawning, collection, expiry and drain. [World event rules](docs/stage-6.md)
- Evolution belongs to a living owner. Resolve selection, ability costs, collisions and timers in the shared fixed-step simulation. Match visibility for human and AI opponents. Check every public stream, including effects and diagnostic data, when an ability changes visibility. [Species and visibility rules](docs/stage-5.md)
- Resolve counter-tools after ordinary movement and activations in the fixed-step host. Charge purchased refills to the owner’s current mass. A server-confirmed arena counter pickup adds one per-life use. Publish stock only to the owner and preserve it on reconnect. Keep visibility and phase collisions separate. Exercise reveal expiry and both sides of disruption or knockback over real sockets. When changing snapshot costs, compare steady-state frames, tick time and complete snapshot-batch time. [Stage 9 measurements](PERFORMANCE_REPORT.md)
- Keep private room credentials out of listings, invitations and logs. Track the host by an admitted seat, preserve the reservation on reconnect and transfer host only on permanent departure. Per-life ability packs and life statistics belong to the authoritative simulation. Verify purchases, exhaustion, expiry, host transfer and capacity through the ordinary guest flow. [Lobby and loadout rules](docs/stage-7.md)
- Keep durable guest identity, cosmetic ownership and the ledger behind the server progression adapter. Finalize public-life receipts once. Persist them outside the simulation tick and replay with their original identifiers. Serialize account spending in a PostgreSQL transaction. Publish only committed results and only visible owners' equipped cosmetics. [Economy rules](docs/economy.md)
- Start the local database with `pnpm db:up` for integration and browser tests. Use isolated schemas and temporary receipt directories for fixtures. Exercise concurrent spending, reconnect, storage failure and ledger reconciliation whenever durable state changes.
- Use pnpm and the committed lockfile. Check engine requirements, peer ranges and the relevant upstream release notes before changing a dependency. Keep the package manifest and lockfile in the same commit.
- Drive animations and sounds from completed arena events. Read the event list after every fixed step, including catch-up steps. Keep cosmetic time, particles, audio and quality settings in the client. Preserve collision geometry and input behavior across presets.
- When changing presentation, capture menu, gameplay and death at the stage gate sizes. Report the active graphics renderer and environment with performance numbers. Record the provenance and use of any new art or sound. [Asset register](docs/asset-register.md)

## Verification

Run these from the workspace root.

```sh
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e
```

Use Vitest for deterministic unit cases and real HTTP and WebSocket integration checks. Changes to room ownership, visibility, prediction or lifecycle must exercise two independent clients. Run the load harness when changing room throughput. [Stage 3 protocol and workload](docs/stage-3.md) Give network tests an ephemeral port and close their listeners. Use Playwright for browser behavior, including viewport sizing, canvas initialization, input and development diagnostics. Exercise keyboard access and a narrow viewport when changing the shell. Keep mutation and lab tools behind the development flag. The player-facing Shift+F3 panel reads transport and render measurements in production. Run `pnpm profile:latency` for prediction, interpolation or wire changes. Run `pnpm profile:feel` when absorption prediction, its presentation or playout timing changes. It needs the local netem proxy image.

Update architecture notes when ownership or data flow changes. Record which checks ran and any environment limitation that prevented a check. Keep build output, dependency stores, personal environment files and test artifacts out of Git.
