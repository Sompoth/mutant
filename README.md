# MUTANT.IO

A browser multiplayer game in development. Stage 0 provides a full-screen observation field, a PixiJS renderer and a live health connection to the Colyseus server. The specimens are original presentation artwork. Playable rooms and player progression are scheduled in the [development plan](DEVELOPMENT_PLAN.md).

## Run locally

Use Node.js 22 LTS or the supported Node 20.18+ line, and pnpm 10.30.3. If pnpm is missing, install the pinned release with `npm install --global pnpm@10.30.3`.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open [the observation field](http://127.0.0.1:5173/) and [the server health endpoint](http://127.0.0.1:2567/health). The browser requests `/health` on its own origin. Vite forwards that request to the server. The diagnostics panel is available in development builds.

All defaults work without configuration. To change the client or server host, port, or proxy target, copy [.env.example](.env.example) to `.env` in the repository root and restart the development command. Set `CLIENT_PROXY_TARGET` when the server runs on another host. Local development requires no account or external service.

## Root commands

| Command                                 | Purpose                                                                                                                     |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`        | Install the locked workspace dependencies.                                                                                  |
| `pnpm dev`                              | Build shared packages once, then watch both apps and all four packages.                                                     |
| `pnpm build`                            | Compile workspace dependencies in order, bundle the client in `apps/client/dist` and emit the server in `apps/server/dist`. |
| `pnpm test`                             | Run deterministic unit tests and HTTP integration tests with Vitest.                                                        |
| `pnpm exec playwright install chromium` | Install the browser used by the end-to-end suite.                                                                           |
| `pnpm test:e2e`                         | Start an isolated client and server on ports 15173 and 12567 and run desktop and mobile Chromium tests.                     |
| `pnpm lint`                             | Run ESLint, including React Hooks rules.                                                                                    |
| `pnpm typecheck`                        | Check application code, packages, tests and runner configs under strict TypeScript.                                         |
| `pnpm format` / `pnpm format:check`     | Apply or verify Prettier formatting.                                                                                        |
| `docker compose up --build`             | Build the production web and server images and serve the app on loopback port 8080.                                         |

To preview a release build without Docker, run `pnpm build`, then `pnpm --filter @mutant-io/server start` and `pnpm --filter @mutant-io/client preview` in separate terminals. Vite prints the preview URL.

## Workspace

| Path                                         | Owns                                                                  |
| -------------------------------------------- | --------------------------------------------------------------------- |
| [apps/client](apps/client)                   | React HUD, camera input, network health monitor and PixiJS rendering. |
| [apps/server](apps/server)                   | HTTP and Colyseus WebSocket lifecycle and environment configuration.  |
| [packages/shared](packages/shared)           | Versioned health contract and runtime validation.                     |
| [packages/simulation](packages/simulation)   | Renderer-independent deterministic simulation clock.                  |
| [packages/game-config](packages/game-config) | Shared simulation timing and future balance settings.                 |
| [packages/test-utils](packages/test-utils)   | Fixed-step replay helper used in tests.                               |
| [assets](assets)                             | Original game brand artwork, served locally.                          |
| [tests/browser](tests/browser)               | Viewport, HUD, and connectivity checks.                               |

The lockfile pins transitive versions. The Vite 6 and Vitest 3 lines support the workspace's Node 20 runtime. Package installation enforces engine and peer compatibility. [Vite 6 Node support](https://vite.dev/blog/announcing-vite6#node-js-support) · [pnpm compatibility](https://pnpm.io/installation#compatibility)

See [architecture and deployment](docs/architecture.md) for the data flow and [AGENTS.md](AGENTS.md) for implementation and verification conventions.
