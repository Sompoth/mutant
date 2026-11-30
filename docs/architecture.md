# Foundation architecture

MUTANT.IO has a browser application and one authoritative server process. The foundation exercises the path from a browser to the server through a health request. The observation scene gives the renderer and HUD a real surface for resize, input and diagnostics checks.

## Runtime boundaries

| Owner           | Current responsibility                                                                       | Extension point                                                                 |
| --------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Browser UI      | Full-viewport layout, accessible controls, renderer status and development diagnostics.      | Menus and HUD consume snapshots and issue commands through adapters.            |
| Renderer        | PixiJS application, original specimen presentation, camera and viewport sizing.              | Translate simulation snapshots into presentation objects with interpolation.    |
| Input           | Interpret shell controls and apply camera changes.                                           | Translate pointer, touch and keyboard input into sequenced player commands.     |
| Network client  | Request the health contract and surface connection state.                                    | Establish a Colyseus room connection, send commands and receive snapshots.      |
| Server          | Own the HTTP listener, health response, Colyseus WebSocket transport and shutdown lifecycle. | Run each room's simulation, validate inputs and publish authoritative outcomes. |
| Shared packages | Define the protocol contract, simulation boundary, configuration and test helpers.           | Share the same deterministic rules between local and server runners.            |

React owns the HUD lifecycle. Pixi owns the contents of its canvas. Keep high-frequency drawing and camera work at the renderer boundary so a frame does not require a React render. A health response indicates that the server HTTP endpoint is reachable. Multiplayer readiness will have its own signal when a room exists.

The initial simulation state contains an integer tick. A pure step advances it once, and elapsed simulation time derives from the shared tick rate. Tests can advance thousands of steps without waiting for a timer. Neither process needs to start an idle simulation loop for the observation scene.

## Transport

The development browser calls `GET /health` on the Vite origin. The dev proxy forwards it to the Node process, normally `127.0.0.1:2567`. HTTP and WebSocket transport share the server listener. Successful health checks use a shared versioned contract.

```json
{
  "status": "ok",
  "service": "mutant-io-server",
  "protocolVersion": 1
}
```

## Deployment

One Docker build produces a Node server bundle with its production dependencies and a static browser bundle served by nginx. The Compose client exposes loopback port 8080 by default. nginx serves files and forwards other paths, including `/health` and WebSocket upgrades, to the private `server:2567` listener. The two containers use the same committed lockfile. Development diagnostics are gated at client build time.

The server image contains the compiled server and shared packages. Its production dependency install uses the original frozen lockfile and the build stage's offline pnpm store. When the server adds a workspace dependency, include that package's manifest and compiled output in the server bundle. nginx forwards HTTP upgrade headers so a future room handshake can use the same public origin as the page. [nginx WebSocket proxying](https://nginx.org/en/docs/http/websocket.html)

```sh
docker compose up --build
```

Open `http://127.0.0.1:8080/` and `http://127.0.0.1:8080/health`. Set `WEB_PORT` to change the published port. Run `docker compose down` to stop the stack. Public hosting will need its own domain and TLS termination.

## Simulation and storage in later stages

Local play will supply tick inputs directly to the simulation. Multiplayer will translate validated room messages into the same inputs. Both runners will advance rules in `packages/simulation` using settings from `packages/game-config`. Renderers and replication adapters will consume the resulting state independently.

The optional Stage 8 progression experiment introduces PostgreSQL for guest profiles, earned coins and cosmetic inventory. Its server-side adapter will commit authoritative rewards outside the simulation tick. See [the development plan](../DEVELOPMENT_PLAN.md).
