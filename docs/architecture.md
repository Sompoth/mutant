# MUTANT.IO architecture

MUTANT.IO has one browser application and one Node server. The observation field and the local arena share the application shell and the server health indicator. Local play runs entirely in the browser once its assets have loaded.

## Runtime boundaries

| Owner           | Responsibility                                                                                                          |
| --------------- | ----------------------------------------------------------------------------------------------------------------------- |
| React HUD       | Subscribes to the active session and dispatches player intentions.                                                      |
| Game session    | Maps input to fixed steps, buffers discrete actions, follows owned cells and publishes HUD updates.                     |
| Local session   | Hosts a seeded arena and the development lab tools in the browser.                                                      |
| Online session  | Owns the Colyseus connection, acknowledged input history, remote samples and reconnect state.                           |
| PixiJS renderer | Queries the visible area, presents interpolated positions and animates confirmed gameplay events.                       |
| Node server     | Hosts public and private rooms, admits guests, advances the simulation and sends private snapshots and public rankings. |
| Shared packages | Define the wire contract, configuration, deterministic arena rules and reusable test fixtures.                          |

The local host and each multiplayer room advance the same simulation at 30 ticks per second. Only the host resolves collisions, changes mass and advances gameplay timers. The online browser uses the shared movement equations and predicts owned movement, including pre-merge sibling separation. It draws provisional split descendants until the host acknowledges the command. The HUD samples the session roughly five times per second and updates on lifecycle events. [Wire protocol, visibility and recovery](stage-3.md) It also predicts its own interactions with the shared rules: food and pellet absorption, hazard fracture, ejection, ability activation and counter-tool casts. A bounded registry keyed by input sequence keeps each prediction separate from authoritative state. It hides claimed bodies, adds provisional radius, draws pieces and projectiles, and overlays the owner's own cooldowns. Each acknowledged frame confirms a prediction by its host receipt or rejects it at a sequence deadline, and confirmed receipts are not replayed. Predictions never change mass, rewards, kills, protection or rival outcomes. [Interaction prediction](../INTERACTION_PREDICTION_REPORT.md)

Arena protocol v9 adds the presented host tick (`view`) to controls for bounded rival lag compensation. It batches consecutive sequenced controls, acknowledges authoritative simulation steps and credits already-simulated held steering. The client replays outstanding inputs over the latest accepted owner state. Each seat receives an area-of-interest baseline followed by owner-field and entity deltas. Remote positions are buffered on server simulation time, with delay driven by measured delivery jitter and capped extrapolation. F3 exposes the transport measurements in production. [Synchronization measurements and test procedure](../NETWORK_OPTIMIZATION_REPORT.md)

## Server-controlled opponents

Each public room owns one `BotPopulation`. It adds ordinary simulation players, collects local observations from the spatial index and writes AI intentions into the same per-owner input map as human intentions. The arena resolves all movement, costs, shields, cooldowns, collisions and deaths. AI state stays on the server. The offline sandbox keeps its seeded practice dummies.

Each room counts reserved human seats for population adjustment, connected human sockets for the HUD, and living AI for the AI counter. Per-seat diagnostics reuse the visible owners from that seat's last snapshot. Global rankings carry the AI label and mass. Private life statistics count AI cells absorbed. The inspector requires a development server, a development client and an explicit subscription. [Stage 4 AI rules and workloads](stage-4.md)

The simulation records the position of the last cell lost by each owner. A respawn draws from the full arena using its seed, checks death-point distance, hazards, live cells and borders, and preserves the room clock. Each life has its own one-second metabolism clock. Mass loss is charged to the existing simulation mass ledger.

## Species and visibility

The rule registry in `game-config` defines each ability pack's peak-mass gate, price, charge count, duration, cooldown and temporary traits. The server and local arena debit a purchase once, store the inventory per living owner, and apply the equipped form during its active interval. The simulation expires that interval and restores ordinary movement, visibility and collision rules. Disconnect cancels the active effect and retains the pack and its cooldown through a successful reconnect.

Arena protocol v2 adds selection and activation inputs, visible species and ability intervals, and a subscriber-specific nearby-distortion bit. A phased owner's private frame still carries its cells. Opponents receive removals, and the room filters coordinates from bodies, events, interpolation history and AI diagnostics. The browser builds its minimap from admitted bodies. AI perception shares the room's visibility predicate. The renderer plays the authoritative dash from snapshots. [Evolution rules and verification](stage-5.md)

## World events

Each arena owns one fixed-tick event controller with a separate seeded random stream. It schedules a single region, advances its public phase and expires temporary food and force state. The same controller drives local sessions and online rooms. The spatial hash, regular collision pass and mass ledger resolve event interactions. AI uses the public region and its ordinary visibility-filtered decisions.

Arena protocol v3 puts the current event phase, center and deadlines on every frame. Each recipient gets only their own collected mass, exposure and drain. Newly visible nutrients arrive in full. Known nutrients moved by gravity use compact ID and position updates within the same visibility filter. Joining and reconnecting use the same baseline. Development hosts validate event commands from ready seats. Production rooms omit the handler and the client controls. [Rules and verification](stage-6.md)

## Lobby and room lifecycle

The same HTTP listener serves discovery and one-use private admissions. The existing same-origin `/arena-net` proxy carries HTTP and WebSocket traffic. Colyseus still owns reservations, room ticks and reconnection. Public and private arenas use separate room types. The in-memory directory publishes connected humans, living AI and human capacity from active rooms. Host identity belongs to an admitted server seat. A nickname and presentation preferences live in the browser.

Arena protocol v4 adds prepaid charges and authoritative per-life statistics to private owner snapshots, plus the E cycle input. Accepted quick messages reach visible peers for a bounded duration. The tutorial exercises the ordinary simulation through the local session. [Step 7 rules and verification](stage-7.md)

## Presentation outcomes

After each fixed step, the local session or server room reads the arena's value-only event list before advancing again. Receipts identify the owner, cell, action and world positions after an action succeeds. They drive the particle pool, membrane recoil, transient HUD messages and synthesized sounds. A denied action emits no receipt. Safe respawn emits a spawn cue only after the new cell exists. Rendering and audio never write back into the simulation.

The PixiJS observation and arena scenes share locally served textures. Each scene owns its GPU resources and releases them on exit. The client culls by camera bounds, reuses nutrient sprites and caps particle counts by preset. Preferences use browser-local storage. Audio starts through a user gesture and separates the effects and music gain controls. [Display and sound settings](../README.md#display-and-sound)

The firing browser advances its ejected pellets and any hazards they push on the shared 30 Hz clock. Each eject receipt supplies the launch tick. The browser can match a projectile to its server ID even if it hit a hazard before the first snapshot. It replays each newer sample to the same flight age, then smooths small position differences. Mass, pickups, hazard replacement and damage still come from the host. Other players see the room's interpolated stream. [Ejection and impact verification](../INTERACTION_PREDICTION_REPORT.md#ejected-pellet-travel-and-hazard-pushes)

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

One Docker build produces a Node server bundle with its production dependencies and a static browser bundle served by nginx. The Compose client exposes loopback port 8080 by default. nginx serves files and forwards other paths, including `/health` and WebSocket upgrades, to the private `server:2567` listener. The browser and game-server images use the same committed lockfile. nginx resolves the game service through Docker DNS and refreshes its upstream address after container restarts. [nginx upstream resolution](https://nginx.org/en/docs/http/ngx_http_upstream_module.html#server) Development diagnostics are gated at client build time.

The server image contains the compiled server and shared packages. Its production dependency install uses the original frozen lockfile and the build stage's offline pnpm store. When the server adds a workspace dependency, include that package's manifest and compiled output in the server bundle. nginx strips the `/arena-net/` prefix and forwards matchmaking HTTP and WebSocket upgrades on the page’s origin. [nginx WebSocket proxying](https://nginx.org/en/docs/http/websocket.html)

```sh
docker compose up --build
```

Open `http://127.0.0.1:8080/` and `http://127.0.0.1:8080/health`. Set `WEB_PORT` to change the published port. Run `docker compose down` to stop the stack. Public hosting will need its own domain and TLS termination.

## Production operations

Caddy serves the compiled frontend, terminates HTTPS and forwards the same-origin game API and WebSocket upgrade to the private Node service. Only Node joins both Docker networks. PostgreSQL owns durable progression and opt-in anonymous playtest aggregates. The server checks database readiness separately from HTTP liveness. Operator metrics are available on server loopback through SSH. Room capacity and the total active-room limit bound allocations on the 4 GB host. [Deployment and measurements](deployment.md)

## Simulation and durable storage

Local play supplies tick inputs directly to the simulation. Multiplayer rooms translate validated messages into the same input types and publish authoritative outcomes. Balance settings live in `packages/game-config`.

The Node server binds a guest to a room seat through a single-use credential obtained from the same-origin account endpoint. Public-seat lifetimes produce immutable receipts. A filesystem outbox on a named volume drains to PostgreSQL outside the simulation tick. Wallet changes and their ledger rows share one database transaction. The client reads the confirmed profile and sends purchase, equip and claim intentions. [Economy and identity](economy.md)

Arena snapshots send equipped cosmetic IDs when a visible owner's appearance changes or first enters interest. A reconnect gets a fresh baseline. The client removes cached looks when an owner disappears. Wallets, collection contents and guest identifiers stay off the public room streams. An in-process subscription propagates committed equipment changes across local rooms. [Stage 8 verification](stage-8.md)

Arena protocol v7 accepts separate cast and refill intentions, each naming one counter-tool. The local runner and multiplayer host apply the same fixed-step rules. A living owner starts with one use of each tool. The simulation charges configured refill prices proportionally across owned cells, preserves the metabolic floor and records the cost in `massFlow.toolSpent`. Charges travel in the owner's private snapshot and reconnect baseline. The server consumes each sequenced purchase once.

The host resolves casts in owner-ID order after movement and activations, before contact effects. An accepted cast spends one use and starts its cooldown. The largest owned cell supplies the origin. The shared simulation owns the ray intersection, temporary reveal and impulses. The browser predicts steering and presents confirmed tool receipts.

Arena movement reflects the velocity component perpendicular to each wall and spends the remaining displacement in the same tick. Cells, ejected pellets and hazards use their collision radius as clearance. Disruptor traces reflect at the arena perimeter. Both projectile types sweep each leg in order up to the first eligible hit. A Disruptor receipt includes any intermediate wall contacts so each subscriber can draw the same path. The Pixi foreground layer reserves space for local casts, including static cues under reduced motion.

Interest selection omits hidden Phantoms before encoding. A revealed rival receives ordinary visible-state treatment with position history redacted. Phase collision rules continue throughout the reveal. Each subscriber reuses two interest maps, receives stationary hazards on entry and on their final stopping position, and receives moving cells as lossless MessagePack tuples. The SDK adapter expands tuples for the replica. [Performance measurements](../PERFORMANCE_REPORT.md) · [Security review](../SECURITY_REVIEW.md)
