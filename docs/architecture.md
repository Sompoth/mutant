# MUTANT.IO architecture

MUTANT.IO has one browser application and one Node server. The observation field and the local arena share the application shell and the server health indicator. Local play runs entirely in the browser once its assets have loaded.

## Runtime boundaries

| Owner           | Current responsibility                                                                            | Extension point                                                                 |
| --------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Browser UI      | Full-viewport layout, HUD snapshots, actions, life summary and development diagnostics.           | A network session can publish the same kind of HUD view.                        |
| Local session   | Own the arena, fixed-step clock, pending input, interpolated follow camera and HUD subscription.  | An authoritative room can host another instance of the simulation.              |
| Renderer        | PixiJS resources, viewport and pixel ratio, visible-entity queries, interpolated sprites.         | Render remote snapshots when rooms exist.                                       |
| Input           | Translate pointers, the joystick and keyboard into target, direction, neutral or action requests. | Sequence these requests for network delivery.                                   |
| Network client  | Request the health contract and surface connection state.                                         | Establish a Colyseus room connection, send commands and receive snapshots.      |
| Server          | Own the HTTP listener, health response, Colyseus WebSocket transport and shutdown lifecycle.      | Run each room's simulation, validate inputs and publish authoritative outcomes. |
| Shared packages | Own the health contract, seeded arena, entity types, rule configuration and test helpers.         | A room can validate network messages and supply commands to the same arena.     |

React owns the HUD lifecycle. Pixi owns the contents of its canvas. Keep high-frequency drawing and camera work at the renderer boundary so a frame does not require a React render. A health response indicates that the server HTTP endpoint is reachable. Multiplayer readiness will have its own signal when a room exists.

The browser translates device input into a world target or direction and latches split and eject requests until the next tick. `Arena.step(inputs)` advances one 50 ms tick. The arena owns mutable entities, stable IDs, a seeded random stream and the spatial hash. A host can step it in Node or the browser. The observation screen starts its own camera and renderer. Selecting **Play sandbox** switches to the local session and its renderer.

The renderer interpolates previous and current positions and queries the visible area of the spatial hash. The session follows the mass-weighted player center and publishes HUD snapshots about five times per second, plus updates for life changes and tool actions. The server continues to serve health independently. [Step 1 rules and verification](stage-1.md)

## Presentation outcomes

After each fixed step, the local session reads the arena's value-only event list before advancing again. Receipts identify the owner, cell, action and world positions after an action succeeds. They drive the particle pool, membrane recoil, transient HUD messages and synthesized sounds. A denied action emits no receipt. Safe respawn emits a spawn cue only after the new cell exists. Rendering and audio never write back into the simulation.

The PixiJS observation and arena scenes share locally served textures. Each scene owns its GPU resources and releases them on exit. The client culls by camera bounds, reuses nutrient sprites and caps particle counts by preset. Preferences use browser-local storage. Audio starts through a user gesture and separates the effects and music gain controls. [Display and sound settings](../README.md#display-and-sound)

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

Local play supplies tick inputs directly to the simulation. Multiplayer rooms will translate validated messages into the same input types and publish the resulting authoritative state. Balance settings live in `packages/game-config`.

The optional Stage 8 progression experiment introduces PostgreSQL for guest profiles, earned coins and cosmetic inventory. Its server-side adapter will commit authoritative rewards outside the simulation tick. See [the development plan](../DEVELOPMENT_PLAN.md).
