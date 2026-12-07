# Stage 10.4 · Missions, Login Rewards and Achievements

This local candidate replaces the five fixed daily missions with assigned daily missions. It adds weekly challenges, season challenges, featured-event missions, an optional login cycle and a larger achievement set. Schema version 14 stores mission assignments, mission rewards and login claims. Rewards use the Stage 10.2 XP journal and the existing coin ledger, so mission XP also advances seasonal and Battle Pass XP. The work has not been deployed.

## Mission framework

Every mission is defined in [missions.ts](packages/game-config/src/missions.ts):

- **Kind:** daily, weekly, seasonal or event.
- **Objective:** what the mission counts.
- **Target:** the amount to reach.
- **Difficulty.**
- **XP and coin rewards.**
- **Allowed modes:** life objectives count public Endless lives. Ranked objectives count Ranked Duel, Duo Battle and Ranked Survival.

When a mission is assigned, the server stores its window start and end and its claim deadline with it. Permanent achievements are a separate list in the same file.

| Objective         | Counts                                                                            |
| ----------------- | --------------------------------------------------------------------------------- |
| `food`            | Nutrients consumed                                                                |
| `absorb`          | Full defeats: credited human opponents plus AI                                    |
| `survive`         | Active survival seconds, the same anti-idle measure that earns XP                 |
| `peak`            | Highest mass reached in one life                                                  |
| `evolve-species`  | Lives that reached the named species                                              |
| `evolution-paths` | Distinct species reached in the window                                            |
| `abilities`       | Species abilities activated                                                       |
| `counters`        | Rival abilities cancelled by a counter-tool. The life receipt now records this.   |
| `events`          | Credited world-event participations                                               |
| `event-kind`      | Credited participations in one event kind. The life receipt now records the kind. |
| `ranked-complete` | Qualified ranked finishes that were not reversed                                  |
| `ranked-win`      | Wins among those finishes                                                         |

### Daily missions

Daily missions reset at 00:00 UTC.

- **Regular accounts** draw four missions from 17 templates: one easy, two normal and one hard.
- **New accounts** draw three easy missions. An account counts as new if it completed fewer than five public lives before the day began. The easy pool includes nutrients, five minutes of survival, 250 mass, three absorptions and a Predator evolution. Every one of them is achievable in a first session.

The draw is a stable hash of the account and the day. A template is eligible only if the server offers at least one of its modes. A server without ranked play never assigns a ranked mission.

The first write in a window stores that window's set. Writes include a recorded life, any claim and opening the mission board. Before then, the lobby shows the same deterministic proposal. Newness is fixed at the start of the window, so lives played during the day do not change the day's set. A new mode or a changed template does not alter missions already stored.

### Weekly challenges, season challenges and event missions

Weekly challenges reset on Monday at 00:00 UTC. Each account receives three of eight:

- 10 ranked matches
- 60 minutes of cumulative survival
- 5 world events
- 3 evolution paths
- 1,500 mass in one life
- 40 absorptions
- 3,000 nutrients
- 8 counters

Season challenges run from the season's start to its end. Every account receives each one whose modes are available: 250 absorptions, 25 world events and 15 ranked wins.

Each week also adds one featured-event mission: take part in two events of the season's featured kind. The kind rotates weekly through the season's `featuredEvents`. Genesis rotates through Golden Rain, Treasure Zone and World Boss.

### Claims and expiry

| Kind     | Claim deadline              |
| -------- | --------------------------- |
| Daily    | 48 hours after the window   |
| Weekly   | 7 days after the window     |
| Event    | 7 days after the window     |
| Seasonal | The season's claim deadline |

An incomplete mission expires when its window closes. A completed mission from a closed window appears under "Ready from earlier days" (or "last week" or "last season") until its claim deadline.

A claim does the following:

1. Locks the profile row.
2. Stores the mission for the current windows if it is not stored yet.
3. Recomputes progress from receipts.
4. Inserts an append-only `mission_rewards` row.
5. Journals XP with reason `mission` and source `kind/period/mission`.
6. Posts coins with the same key.

The reward row's primary key and both idempotency keys prevent a second payment. Claim All pays every completed mission in its claim period in one transaction. XP counts toward the season in which the window closed, while that season's claims remain open.

### Replaced daily list

The pre-10.4 route `POST /account/claim {day, mission}` still works. It now claims today's assigned mission with that template ID. Earnings vested by the old daily list stay claimable from the Season panel until their season's grace period ends. A template already claimed through the old list that day is not reassigned on migration day. The Stage 10.2 season weekly objectives (for example, "Collect 300 nutrients") remain part of the Season panel's rewards.

## Authoritative event processing

Progress is computed only from records the server wrote:

- `life_receipts`, written once per public life by the receipt outbox.
- Ranked `xp_events` and `competitive_history`, written by ranked settlement.

No request carries progress, a date or a count. The service rejects extra fields.

- **Client prediction never counts.** The room observes the authoritative simulation and the receipt is built from host counters.
- **Duplicates count once.** A receipt delivered twice is ignored by its life ID. Ranked finishes are keyed by match. Reversed matches stop counting.
- **No per-tick database writes.** A life adds one receipt write when it ends. When a life begins, the room reads the account's open missions once, read-only. During the life it compares its in-memory counters with that baseline once per second and sends a `mission` notice the first time a target is reached. Notices are presentation only. The mission screen reads recorded receipts.
- **Farming controls.** Sandbox, practice, private rooms and development tools write no life receipt, so they never advance missions or achievements. Absorption counts use the Stage 10.2 credited-opponent rule: one credit per opponent account per day. Same-account kills never count, which limits collusion. Survival uses active seconds. Ranked objectives count only qualified finishes, so they inherit minimum duration, forfeit and reversal rules.

## Login rewards

The optional cycle pays 5, 5, 10, 5, 10, 10 and 25 coins. There is no XP, no purchase and no streak penalty. A missed day pauses the cycle at its current position. After day 7 the cycle starts again.

One claim is allowed per server UTC day. The request carries no date, so a client clock cannot repeat it. A claim dated today or later closes today, even if the host clock moves backwards. Login claims are append only and post to the ledger with reason `login-reward` and the UTC day as their source. `pnpm db:reconcile` checks each mission and login reward against its ledger entry.

## Achievements

There are 22 permanent achievements in six categories. The five Stage 8 IDs keep their meaning.

| Category    | Achievements                                                                                        |
| ----------- | --------------------------------------------------------------------------------------------------- |
| Combat      | First Bite, First Rival, Double Take, Chain Reaction, Feeding Frenzy\*, Countermeasure, Field Medic |
| Growth      | Field Forager, Sizeable Culture, Colony Scale, Leviathan\*                                          |
| Survival    | Long Watch, Enduring Strain, Unbroken\*, Clean Escape                                               |
| Evolution   | First Mutation                                                                                      |
| Events      | Anomaly Witness, Storm Chaser                                                                       |
| Competitive | First Victory, Silver Standing, Gold Standing, Platinum Standing\*                                  |

\*Hidden. A hidden achievement shows "Hidden achievement" with no name or progress until it is earned.

Each life receipt and each ranked settlement unlocks achievements in the same transaction, with the receipt's end time or the match's end time. Rank tiers count from the highest tier reached in unreversed ranked history.

Unlocks are append only. Schema version 14 dates achievements that already qualify from the first qualifying receipt or ranked match. The source column now accepts a match ID.

The Achievements tab shows the earned date in UTC and the progress toward each visible achievement. The profile card lists earned achievements and visible unearned ones.

## Interface

**Missions dialog.** The lobby's Missions navigation entry opens a dialog loaded on demand. It has five tabs: Daily, Weekly, Season, Login rewards and Achievements.

- Each tab shows how many rewards are ready.
- Each mission card shows difficulty, name, where it counts, the time remaining or the claim deadline, a progress bar, XP and coins, and a Claim button or its state.
- Claim All appears while any mission reward is ready.

**Login rewards tab.** Shows the seven-day strip, today's position and the time until the next reward.

**Lobby rail.** Shows the first three daily missions with their state, the number ready and a login reward shortcut.

**Collection.** Keeps Inventory, Cosmetics and Profile.

**In-game notices.** In a public arena a completion appears as a short notice that fades after five seconds:

- On desktop it sits above the field notification at the bottom centre.
- On narrow and touch screens it sits at the left above the ability bar.
- It does not cover the HUD readouts, minimap, player or controls.
- The game's reduced-motion setting or the system preference removes its animation.

Screenshots at the stage gate sizes:

- Daily: [desktop](docs/screenshots/stage-10-4/desktop-missions-daily.png), [mobile](docs/screenshots/stage-10-4/mobile-missions-daily.png)
- Login rewards: [desktop](docs/screenshots/stage-10-4/desktop-missions-login.png), [mobile](docs/screenshots/stage-10-4/mobile-missions-login.png)
- Achievements: [desktop](docs/screenshots/stage-10-4/desktop-missions-achievements.png), [mobile](docs/screenshots/stage-10-4/mobile-missions-achievements.png)
- In-game notice: [desktop](docs/screenshots/stage-10-4/desktop-mission-notice.png), [mobile](docs/screenshots/stage-10-4/mobile-mission-notice.png)

## HTTP actions

Every action requires the guest session cookie. Mutations also require the JSON content type and the same-origin request header.

| Action                            | Body               | Result                   |
| --------------------------------- | ------------------ | ------------------------ |
| `GET /account/missions`           |                    | Mission board            |
| `POST /account/mission-claim`     | `{ key }`          | Board and claim count    |
| `POST /account/mission-claim-all` | `{}`               | Board and number paid    |
| `POST /account/login-claim`       | `{}`               | Board                    |
| `POST /account/claim`             | `{ day, mission }` | Profile (pre-10.4 route) |

## Verification

- `pnpm format:check`, `pnpm lint` and `pnpm typecheck` (including the root `tsc --noEmit`): pass.
- `pnpm test`: 54 files and 551 tests pass, including the 7 cases in `apps/server/test/missions.test.ts`.
- `pnpm build`: pass. The lazy Missions chunk is 8.03 kB of JavaScript and 5.13 kB of CSS.
- `tests/browser/missions.spec.ts` and `tests/browser/premium-lobby.spec.ts`: pass on desktop and mobile. The review screenshots are in `docs/screenshots/stage-10-4`.
- Full browser suite (`pnpm test:e2e`, Playwright on Chromium with SwiftShader through ANGLE/Vulkan, desktop and mobile projects): 113 passed and 1 skipped in 35.9 minutes. The skipped case is the desktop-only mouse-steering check, which is skipped on the mobile project by design. This run included the Stage 10.3 and Stage 10.4 changes together and had no source edits while it ran.
- An earlier full run reported 87 passed, 13 failed and 9 not run. Every failure was in the late mobile specs, after the client source and packages were edited while Playwright was serving live source. The clean run above supersedes it.
- Graphics renderer for the browser checks: ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver). These are software-rendered timings, not GPU numbers.
- Not deployed.

## Scope and limits

- **Notices may run early.** An in-game notice can appear slightly early for absorptions. The room counts each opponent account once per life, while the receipt credits each opponent once per day. Until the life is recorded, the mission screen does not show the mission as complete.
- **No ranked notices.** Ranked objectives raise no in-game notice. The match result is the confirmation.
- **Mode availability is per process.** It is derived from the server's own ranked settings, so every worker must run with the same flags.
- **Event missions need a season.** They require an active season with featured events.
- **Out of scope:** paid currency rewards, mission rerolls, social or clan missions, and push notifications.
