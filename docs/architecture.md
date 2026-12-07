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

The local host and multiplayer room advance the same simulation at 30 ticks per second. On the network the server resolves mass transfers, rival collisions, protection, inventory and rewards. Snapshots supply the browser’s authority for the next replay. The client advances owned movement, including sibling separation, with the shared equations. Remote poses interpolate on a separate display clock. [Wire protocol, visibility and recovery](stage-3.md)

The client’s interaction prediction manager tracks actions, temporary descendants and claimed nutrients across snapshot acknowledgements. Local food, pellet and rival-cell contacts change the drawn radius, and a claimed rival is hidden until the host's `consume` receipt settles it. Splits, ejections, abilities and counter-tools feed the same animation and audio subscribers as host events. An owner receipt can identify its input sequence and cell. The manager uses those identities to settle each action once, retire rejected effects and match temporary children to host IDs. The follow camera uses the visible group's mass and positions. Held ejection, charge displays and local ability effects use the owner's simulation clock. [Interaction prediction and verification](../INTERACTION_PREDICTION_REPORT.md#local-gameplay-interaction-stage)

Enemy absorption uses the endpoint index and a single-tick index of both cells’ traveled paths. The host resolves same-tick contact before any historical claim. A historical claim compares the attacker's current cell with the rival's pose at the attacker's reported view tick, within a 600 ms window and only while both still touch. Human inputs report the presented remote tick. Bots perceive rivals 0.2 s late and report that tick, so both use the same rule. Online rivals stay on the interpolation clock that the host rewinds to. [Collision, diagnostics and fairness measurements](../ABSORPTION_AUDIT.md)

Online play uses independent schedules for Pixi rendering, 30 Hz client prediction, control transmission, remote playout, 30 Hz authoritative simulation and 20 Hz state synchronization. Rendering samples the current fractional prediction phase. An eligible button or key press sends an ordered control batch in its handler. At most one prediction step is spent early. Additional simultaneous controls reserve successive fixed steps. Repeated input cannot advance simulation time. A separate sender flushes accumulated movement every three simulation intervals and on steering edges. Projectile travel, contacts and prediction expiry continue while rendering is paused.

Protocol v11 uses stable entity IDs, sparse timestamped MessagePack frames and a complete private baseline at entry, respawn or reconnect. Each seat filters the spatial index for current interest and visibility. The baseline supplies the owner and public world-event state. Subsequent frames carry owner changes, changed world-event state, changed bodies, explicit removals and confirmed events. Empty per-frame fields decode to their defaults. Input acknowledgements and held-step credit drive reconciliation. The host queue and client prediction window each hold up to 48 steps. The remote playout clock compares server and arrival intervals, adapts between 55 and 240 ms and caps extrapolation at 75 ms. Room-wide rankings have their own 500 ms deadline and per-seat change tracking. F3 reads accepted snapshot counts and raw inbound and outbound WebSocket payload bytes over elapsed browser time. Its window advances from the HUD clock during delivery gaps. Arrival jitter needs successive server and arrival timestamps. The server supplies its measured fixed-step rate, work time and available socket telemetry. The reconciliation value is the largest matched owner-cell correction in the latest update. Missing samples display a dash. [Local networking audit and benchmarks](../NETWORK_OPTIMIZATION_REPORT.md#independent-gameplay-loops)

## Seasonal progression

PostgreSQL owns the UTC season calendar, permanent XP journal, seasonal XP and Battle Pass XP. The room tags each public life with its start time and observes qualifying gameplay in memory. The receipt outbox settles the life after death or departure. Ranked assignments capture their season when the server proposes the match. The lobby reads account data in a repeatable-read transaction and refreshes at a server-provided boundary. Gameplay snapshots carry no season ledger data. [Season rules, migration and verification](../SEASON_PROGRESSION_REPORT.md)

The Battle Pass reads Battle Pass XP from the same journal. Each season definition stores its own reward track and duplicate policy. The progression adapter resolves reward states, claims and premium entitlements inside the account's profile lock. Claims, inventory grants, ledger entries and the claim record commit in one transaction. Premium is an append-only entitlement grant for one account and one season. Stage 11 checkout will record it through the fulfillment interface, and revocations append a separate record. The lobby loads the pass interface on demand. The arena publishes equipped elimination and victory designs with the other appearance slots. The client draws them as presentation only. [Battle Pass rules and verification](../BATTLE_PASS_REPORT.md)

Missions, login rewards and achievements also belong to the progression adapter. A mission window's assignment is stored the first time the account writes during it, and read-only views show the same deterministic proposal until then. Progress comes from life receipts and ranked history, so no request carries progress and the room makes no database write during a life. When a public life begins, the room reads the account's open missions once. It sends a `mission` notice when its own counters reach a mission's remaining target. The notice is presentation only. Ranked settlement and each life receipt unlock achievements in the same transaction. The lobby loads the mission interface on demand. [Missions and achievements](../MISSIONS_AND_ACHIEVEMENTS_REPORT.md)

The storefront also belongs to the progression adapter. Collections, purchases, refunds and support adjustments are append-only tables next to the currency ledger, and every purchase commits its record, debit and inventory row under the profile lock. `GET /account/shop` returns balances, active collections with their stored dates, owned and equipped state, and the product registry with checkout marked unavailable. The client sends only the design ID and the price the player confirmed. Equipment still reaches rooms through the appearance notification, and the simulation never reads it. `fulfillProductIn` is the boundary the Stage 11 payment webhook calls. The lobby loads the shop and its organism preview on demand. [Cosmetic economy](../COSMETIC_ECONOMY_REPORT.md)

Real-money payments live in `apps/server/src/payments`, beside the progression adapter and outside every room. `PaymentProvider` is the only boundary that knows the payment service: the Stripe adapter creates hosted Checkout sessions, reads configured prices and verifies webhook signatures, and returns plain records. `PaymentStore` owns orders, attempts and webhook application. It decides price, currency, season and entitlement from server records, then grants through the economy's own `fulfillProductIn` inside the same transaction that records the provider event and the order's fulfillment. Paid access is an ordinary entitlement grant, so the Battle Pass and inventory read it unchanged. Offers and their proposed prices are declared in `game-config` and seeded once by migration 18. Provider keys, webhook secrets and Price IDs are server-only environment values, separate for sandbox and live. Payments are disabled unless configured. [Payment architecture](../PAYMENT_ARCHITECTURE.md)

The client's purchase flow (Stage 11.2) never decides an outcome. The shop's premium offers read `GET /payments/catalog`, confirm the item and price, and send only the offer and a per-confirmation request ID. They then navigate to the hosted Checkout URL the server returns, which must be on `checkout.stripe.com`. Stripe returns the browser to `/?purchase=<order>&result=…`. The lobby's purchase status screen polls the owner-only order status. While an order is open, the server retrieves the Checkout session itself and applies it through the same transition as the webhook. A cancelled return expires the Stripe session. Checkout stays closed until start-up verification confirms that the Stripe prices and webhook endpoint match the deployment's mode. [Stripe Checkout](../STRIPE_CHECKOUT_REPORT.md)

Fulfillment (Stage 11.3) runs through a durable inbox in PostgreSQL. A verified webhook commits its event as `pending` before any processing. The store retrieves the Checkout session and its line items from Stripe, then applies the event in one transaction, which claims the inbox row with `SKIP LOCKED`. A failed event is retried with backoff by a timer in the server process, outside every room. The same timer compares open orders with Stripe every ten minutes, and an operator command runs that comparison on demand. `PAYMENT_CHECKOUT_ENABLED=false` pauses only new purchases. [Purchase fulfillment](../PURCHASE_FULFILLMENT_REPORT.md)

## Competitive match authority

The mode registry supplies the room and its client replica with the same geometry and gameplay policy. Finite rooms own a match ID, a readiness roster, a fixed-step lifecycle and one authoritative result. Phase changes use a separate revisioned control message. Active inputs continue through the existing prediction and acknowledgement path. [Mode presets, lifecycle and verification](stage-9-1.md)

Duel rooms run up to three rounds on the same authoritative room clock. The round baseline clears pending interactions. A private rated room receives its match UUID from the account matchmaking service. Direct duels and AI practice use the same series without seasonal settlement. [Ranked Duel rules and verification](stage-9-2.md)

The ranked dispatcher runs outside the simulation. PostgreSQL serializes queue reservations across workers, holds seasonal ratings and stores the rules for each assigned pair. The HTTP lobby uses the existing session, profile visibility, friend and party records. Admission consumes an account-bound seat grant. Only an authoritative room receipt can commit a seasonal change through the progression outbox. The fixed-step input and snapshot paths retain their existing cadence. [Matchmaking, ratings and recovery](stage-9-3.md)

Duo admission binds each account to an assigned side. The room owns team scores and sends friendly positions and tactical calls only to that side. Survival resolves storm pressure and simultaneous placements after ordinary collisions. Eliminated players receive public zone information and a delayed elimination feed. Mode-specific receipts settle against their own seasonal ratings. The initial production configuration opens verified Duel and AI practice. Direct human Duel, Duo and Survival have separate opt-ins. Team Wars uses the development preview. [Team play](stage-9-4.md) · [Survival](stage-9-5.md) · [Release verification](../COMPETITIVE_MULTIPLAYER_REPORT.md)

## Server-controlled opponents

Each public room owns one `BotPopulation`. It adds ordinary simulation players, collects local observations from the spatial index and writes AI intentions into the same per-owner input map as human intentions. The arena resolves all movement, costs, shields, cooldowns, collisions and deaths. AI state stays on the server. The offline sandbox keeps its seeded practice dummies.

Each room counts reserved human seats for population adjustment, connected human sockets for the HUD, and living AI for the AI counter. Per-seat diagnostics reuse the visible owners from that seat's last snapshot. Global rankings carry the AI label and mass. Private life statistics count AI cells absorbed. The inspector requires a development server, a development client and an explicit subscription. [Stage 4 AI rules and workloads](stage-4.md)

The simulation records the position of the last cell lost by each owner. A respawn draws from the full arena using its seed, checks death-point distance, hazards, live cells and borders, and preserves the room clock. Each life has its own one-second metabolism clock. Mass loss is charged to the existing simulation mass ledger.

## Species and visibility

The rule registry in `game-config` defines each ability pack's peak-mass gate, price, charge count, duration, cooldown and temporary traits. The server and local arena debit a purchase once, store the inventory per living owner, and apply the equipped form during its active interval. The simulation expires that interval and restores ordinary movement, visibility and collision rules. Disconnect cancels the active effect and retains the pack and its cooldown through a successful reconnect.

Arena protocol v2 adds selection and activation inputs, visible species and ability intervals, and a subscriber-specific nearby-distortion bit. A phased owner's private frame still carries its cells. Opponents receive removals, and the room filters coordinates from bodies, events, interpolation history and AI diagnostics. The browser builds its minimap from admitted bodies. AI perception shares the room's visibility predicate. The renderer plays the authoritative dash from snapshots. [Evolution rules and verification](stage-5.md)

## World events

Each arena owns one fixed-tick event controller with a separate seeded random stream. It schedules a single region, advances its public phase and expires temporary food and force state. The same controller drives local sessions and online rooms. The spatial hash, regular collision pass and mass ledger resolve event interactions. AI uses the public region and its ordinary visibility-filtered decisions.

The room sends the event phase, center and deadlines in each fresh baseline and when the event state changes. Each recipient gets only their own collected mass, exposure and drain. Newly visible nutrients arrive in full. Known nutrients moved by gravity use compact ID and position updates within the same visibility filter. Joining and reconnecting use the same baseline. Development hosts validate event commands from ready seats. Production rooms omit the handler and the client controls. [Rules and verification](stage-6.md)

Seasonal events are server-owned schedules in PostgreSQL. A public Endless room reads the live event every 30 seconds through the progression adapter. It then applies the event's featured kinds and interval scale to its controller from the next scheduled arena event. Void Awakening scatters valuable motes through a running black hole's pull ring through the same drop, collection, expiry and drain path as Golden Rain. Ranked rooms run with events off, and private rooms keep their own frequency. Neither reads the schedule. The room sends a small `season-event` notice when the live event changes and to each client that becomes ready, including after a reconnect. The client draws a theme vignette that does not block input and announces the event. Per-life gold, world-boss hits and black-hole seconds come from the host's participation reports and are recorded in the public life receipt. Event progress and claims are computed from those receipts on the server. Each server process settles ended ranked seasons at start-up and every 10 minutes. [Seasonal events report](../SEASONAL_EVENTS_REPORT.md)

Product analytics sit beside the progression adapter. Rooms, the ranked queue and request handlers append server events to an in-memory collector that writes batches to PostgreSQL every 2 seconds. Facts already inside a transaction, such as registration and Battle Pass tiers, are written in that transaction. Purchases, rewards and ranked results are read from their authoritative tables at report time. The browser reports only four screen views. The owner dashboard is a separate Vite page that reads one read-only report transaction. [Product analytics](analytics.md)

## Lobby and room lifecycle

The same HTTP listener serves discovery and one-use private admissions. The existing same-origin `/arena-net` proxy carries HTTP and WebSocket traffic. Colyseus owns seat reservations and reconnection. The room schedules its authoritative ticks and snapshots. Public and private arenas use separate room types. The in-memory directory publishes connected humans, living AI and human capacity from active rooms. Host identity belongs to an admitted server seat. A nickname and presentation preferences live in the browser.

Arena protocol v4 adds prepaid charges and authoritative per-life statistics to private owner snapshots, plus the E cycle input. Accepted quick messages reach visible peers for a bounded duration. The tutorial exercises the ordinary simulation through the local session. [Step 7 rules and verification](stage-7.md)

## Presentation outcomes

After each fixed step, the local session or server room reads the arena's value-only event list before advancing again. Receipts identify the owner, cell, action and world positions after an action succeeds. They drive the particle pool, membrane recoil, transient HUD messages and synthesized sounds. A denied action emits no receipt. Safe respawn emits a spawn cue only after the new cell exists. Rendering and audio never write back into the simulation.

The PixiJS observation and arena scenes share locally served textures. Each scene owns its GPU resources and releases them on exit. The renderer queries the spatial index with a padded camera rectangle, then culls each interpolated pose. It also admits predicted owner cells, ejecta and pushed hazards. Nutrients, particles, glyphs and dormant organism views reuse bounded pools or shared atlas textures. The camera follows the rendered mass-weighted local group on each display frame. Zoom eases independently. Membrane and effect detail have per-preset update rates. The renderer records its submitted gameplay body count after visibility and camera culling. The optional F3 panel reads that count through the same 5 Hz HUD subscription, which can also publish immediately on a discrete state change. [Rendering measurements](../RENDERING_PERFORMANCE_REPORT.md) Preferences use browser-local storage. Audio starts through a user gesture and separates the effects and music gain controls. [Display and sound settings](../README.md#display-and-sound)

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

The host resolves casts in owner-ID order after movement and activations, before contact effects. An accepted cast spends one use and starts its cooldown. Repulse Wave and Reveal Dust emit from every owned cell. The server resolves the strongest wave once per target cell and sends a single cast with the visible pulse origins. Disruptor traces from the post-movement mass center toward the world cursor, with the owner’s facing as a fallback. The shared simulation owns the ray intersection, temporary reveal and impulses. The caster sees and hears the local activation immediately. The host decides which cell is pushed, which defense ends and when a phased rival becomes visible.

Arena movement reflects the velocity component perpendicular to each wall and spends the remaining displacement in the same tick. Cells, ejected pellets and hazards use their collision radius as clearance. Disruptor traces reflect at the arena perimeter. Both projectile types sweep each leg in order up to the first eligible hit. A Disruptor receipt includes any intermediate wall contacts so each subscriber can draw the same path. The Pixi foreground layer reserves space for local casts, including static cues under reduced motion.

Interest selection omits hidden Phantoms before encoding. A revealed rival receives ordinary visible-state treatment with position history redacted. Phase collision rules continue throughout the reveal. Each subscriber reuses two interest maps, receives stationary hazards on entry and on their final stopping position, and receives moving cells as lossless MessagePack tuples. The SDK adapter expands tuples for the replica. [Performance measurements](../PERFORMANCE_REPORT.md) · [Security review](../SECURITY_REVIEW.md)

## Gameplay expansion

Protocol 13 keeps movement at 30 host steps and 20 snapshot deadlines each second. Mutation selection and gate contact enter the same bounded client interaction ledger as splits, pellets and abilities. The owner can see a selection or a gate-entry flash immediately. Only an equipped host form changes passive attributes. A portal transfers the complete group after checking exit clearance and drops its pre-transit collision history. Each observer interpolates only visible entities.

The deterministic arena owns elimination chains, pursuit qualification and the six-way event rotation. One objective runs at a time. Region geometry, countdowns and shared progress travel in the event delta. Each seat receives its own participation delta, with an explicit clear when a record expires. The renderer batches objective markings into the existing foreground layer.

A room contract retains the target owner and birth tick. Standings carry a coarse sector during visibility. The room maps confirmed final kills onto admitted guest accounts. Private games remain practice. A public life carries eligible field grants into the existing receipt outbox. PostgreSQL serializes each account's payout, deduplicates each grant source and applies pair and daily limits before updating the currency ledger. Failed writes replay the original identifiers. [Expansion results](../GAMEPLAY_EXPANSION_REPORT.md)

Field abilities and counter refills are immutable pickup variants of food. The seeded host replenishes a bounded supply proportional to the ordinary food target. Their type travels on first entry into a seat’s interest area and their stable entity ID settles provisional collection in the existing interaction manager. A field ability has its own source species and shares the active-effect slot. The equipped mutation, purchase inventory and manual cooldown stay with the owner. The compact food row, optional independent Disruptor cursor, visible field form and grouped pulse receipt are part of protocol 13. Consecutive independent counter keys reserve their charges and show their geometry immediately, each using its original input sequence. Fixed-step movement keeps its ordinary cadence and server receipts settle each cast once.

## Accounts and social traffic

The original PostgreSQL profile UUID owns sessions, verified identities, both currencies, inventory, match receipts and audited product entitlements. Email verification attaches to the guest inside a transaction. Sign-in selects the existing owner. The HTTP service rotates the opaque cookie and PostgreSQL stores its digest. The public API has no fulfillment or peer-to-peer transfer endpoint.

The field network uses same-origin HTTP. The open social panel polls friends, group membership and its inbox every four seconds. An opted-in visible lobby tab sends a heartbeat every 25 seconds. Connected arena seats supply in-game status. Pending invitations and group roles live in PostgreSQL. The existing room directory holds the short-lived capabilities and private room controls. A party allocates an exclusive private room and one subject-bound seat per ready member. Only a committed launch can publish tickets. The room checks the admission owner before it spawns a player.

Private spectators obtain a separate HTTP viewing session after checking the host setting, password and ban list. The bounded viewport comes from the spatial index and excludes hidden owners. This observer has no simulation entity, commands, reconnect seat or life receipt. Social state and observer views stay outside the arena snapshot encoder.

The room finalizes each life on death or permanent departure after the reconnect window. The outbox stores a bounded summary and replays the same UUID. Public receipts continue to drive all economy and progression queries. Private lives write to a separate zero-reward history table. Older receipts retain their original statistics and mark previously unrecorded details as unknown. [Social stage report](../SOCIAL_FEATURES_REPORT.md)
