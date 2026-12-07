# Stage 10.3 · Seasonal Battle Pass

This local candidate adds a 50-tier seasonal Battle Pass to the Stage 10.2 season engine in the working tree. Schema version 13 adds append-only Battle Pass claims and entitlement revocations, and gives Battle Pass designs their own catalog currency. Progress comes only from the server XP journal. Premium is a season-specific entitlement with no checkout. The work has not been deployed.

## Track and rewards

Each season definition stores its own track and duplicate policy, so the immutable season record also fixes its rewards. Every tier lists the cumulative Battle Pass XP that unlocks it, a free reward and a premium reward. A reward is coins, crystals or one cosmetic design. Seasons scheduled before 10.3 have no stored track. They use the generated Genesis track on the same XP curve. `season:template` writes the full track, and operators can edit it before `season:schedule`. Schedule validation requires one entry per tier in order, increasing XP, known designs, each design at most once, currency amounts from 1 to 100,000 and a valid duplicate policy.

| Genesis       | Rule                                                                                                                                                                                                                                                                                                        |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| XP per tier   | Tier 1 at 100 XP. Each tier costs 20 more than the previous one. Tier 50 at 29,500 XP.                                                                                                                                                                                                                      |
| Free track    | Designs at tiers 1, 5, 10, 20, 30 and 50: a badge, emote, profile banner, trail, elimination effect and a Legendary badge. Other tiers pay 15 coins plus 5 per completed ten tiers.                                                                                                                         |
| Premium track | Twelve designs at tiers 1, 4, 8, 12, 16, 20, 25, 30, 35, 40, 45 and 50: two skins, a membrane, a trail, two spawn effects, an emote, a banner, a badge, an elimination effect and two victory animations. Ten crystals at tiers 10, 22, 33 and 44. Other tiers pay 25 coins plus 5 per completed ten tiers. |

The 18 Battle Pass designs use the new `battle-pass` catalog currency. They are not sold and appear in the collection only once owned. The shop catalog and the season's coin catalog exclude them. Banner, elimination and victory are new equipment slots. Every slot is presentation only. Equipping a design never changes collision geometry, mass, speed, abilities, input or matchmaking. Coins buy cosmetics only, and crystals remain a reserved currency with no use yet, so premium rewards give no competitive advantage.

The arena publishes equipped elimination and victory designs with the existing appearance slots to visible owners. When a player fully absorbs a rival's last cell, observers draw the eliminator's elimination effect for one second. The game's reduced-motion setting skips it. A won match result shows the player's own victory animation. Profile cards show the equipped banner and badge.

## Progress and states

Battle Pass XP is the `pass` column of the Stage 10.2 XP journal, cached in `player_seasons`. Public lives, daily and weekly mission claims and qualifying ranked finishes add to it under the existing caps and anti-farming rules. No HTTP action sets XP or tiers, so progress survives reconnects, server restarts and new sessions with the database.

| State            | Condition                                                                          |
| ---------------- | ---------------------------------------------------------------------------------- |
| Claimed          | A claim record exists. Its outcome is granted, converted or recorded.              |
| Expired          | Unclaimed at or after the season's claim deadline.                                 |
| Locked           | Tier not reached, or the season has not started.                                   |
| Premium required | Premium tier reached without a valid premium grant for this season.                |
| Eligible         | Tier reached, inside the claim window and, for premium, the account holds premium. |

## Claims

A claim, Claim All, a development grant and the read view are separate HTTP actions under `/account/`. Each requires the guest session cookie. Mutations also require the JSON content type and the same-origin request header. The service validates the season ID, tier and track, and accepts no extra fields. The account comes from the session, never from the request body.

A claim locks the account's profile row, so concurrent claims for one account run one at a time. It inserts a `pass_claims` row keyed by account, season, tier and track, then grants the design to the inventory or posts a ledger entry with reason `battle-pass` and source `season/tier/track`. The claim row, inventory and ledger commit together. The primary key and the ledger's idempotency key would still prevent a second grant without the lock. Claim All applies every eligible reward in tier order in one transaction. Repeating a claim returns success without changing anything. A premium claim records the entitlement that authorized it.

When an account already owns a design, the season's duplicate policy applies. The default `coins` policy credits 10, 25, 50 or 100 coins for a Common, Rare, Epic or Legendary design, and the claim records the outcome `converted`. A season can set its own amounts or `none`, which records the claim without a substitute. The interface states the substitute before the player claims.

Claimed rewards are permanent. Claims and revocations reject updates, deletes and truncation. `pnpm db:reconcile` now also compares each claim's coins and crystals with its ledger entries and confirms that each granted design is in the inventory.

## Premium entitlement and Stage 11

Premium is a row in the existing append-only `entitlement_grants` table for product `battle-pass.<season>`. It belongs to one account and one season and never carries to another season. `grantPremiumPass` in [entitlements.ts](apps/server/src/progression/entitlements.ts) is the fulfillment interface for Stage 11 Stripe payments. Its `source` is the provider's event UUID, so a redelivered event records nothing new and a conflicting payload is rejected. Premium can be fulfilled from the season's announcement until its end. Every tier the account has already reached unlocks as soon as the grant exists. `revokeEntitlement` appends a revocation for a refund or chargeback. It stops later premium claims and keeps rewards already claimed. Stage 11's purchase terms decide whether those are reversed with compensating entries. No ordinary request can create a grant.

Development fixtures are isolated. `BATTLE_PASS_DEV_GRANTS=true` enables `POST /account/dev/premium-pass` and the interface's development grant button. The setting accepts only `true` or `false`. Configuration refuses it when `NODE_ENV=production`, and the progression service constructor refuses it again. Without it, the route answers 404. Tests use `grantDevelopmentPass` or `grantPremiumPass` directly against isolated schemas.

## Season completion

Claims remain open from the season's start until its claim deadline, which is 14 days after the end for Genesis. After the end the pass lists the season in its claim period next to the active season. After the deadline the season becomes read-only and its unclaimed rewards show as expired. The pass keeps up to three archived seasons the account played. The season archive now records each season's Battle Pass tier, number of claimed rewards and whether premium was held.

## Interface

The lobby's Battle Pass navigation entry opens the pass, and the season panel shows the current tier with a shortcut. The interface loads as its own chunk (10.9 kB JavaScript and 7.5 kB CSS before compression). It shows original procedural season artwork, the current tier, seasonal XP progress, the time remaining or the claim deadline, premium status, Claim All and the two tracks. The track scrolls horizontally with snap points and has ten-tier pages. It opens on the page with the first claimable reward. Each reward card shows locked, ready, claimed, premium-required or expired, with a claim button when eligible. Selecting a card opens reward details with an animated preview, rarity, slot, description, unlock requirement, duplicate notice and a claim button. Previews and ready-state pulses stop under reduced motion. On a 390 px viewport the hero and actions stack, the lanes use vertical labels and the page does not scroll horizontally.

Screenshots at the stage gate sizes: [desktop](docs/screenshots/stage-10-3/desktop-battle-pass.png), [desktop with premium](docs/screenshots/stage-10-3/desktop-battle-pass-premium.png), [desktop archive](docs/screenshots/stage-10-3/desktop-battle-pass-archived.png), [mobile](docs/screenshots/stage-10-3/mobile-battle-pass.png), [mobile with premium](docs/screenshots/stage-10-3/mobile-battle-pass-premium.png) and [mobile archive](docs/screenshots/stage-10-3/mobile-battle-pass-archived.png).

## Verification

- `pnpm format:check`, `pnpm lint` and `pnpm typecheck`: pass.
- `pnpm test`: pass (53 files and 544 tests when Stage 10.3 was finished; 54 files and 551 tests after Stage 10.4).
- `pnpm build`: pass. The lazy Battle Pass chunk is 10.93 kB of JavaScript and 7.48 kB of CSS.
- `tests/browser/battle-pass.spec.ts`: 4 of 4 pass on desktop and mobile.
- Full browser suite (`pnpm test:e2e`, Playwright on Chromium with SwiftShader through ANGLE/Vulkan, desktop and mobile projects): 113 passed and 1 skipped in 35.9 minutes. The skipped case is the desktop-only mouse-steering check, which is skipped on the mobile project by design. This run included the Stage 10.3 and Stage 10.4 changes together and had no source edits while it ran.
- An earlier full run reported 87 passed, 13 failed and 9 not run. Every failure was in the late mobile specs, after the client source and packages were edited while Playwright was serving live source. The clean run above supersedes it.
- Graphics renderer for the browser checks: ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver). These are software-rendered timings, not GPU numbers.
- Not deployed.

## Scope

Stage 10.3 has no checkout, payment processing, receipts, price display or refunds. It adds no new paid currency use and no gameplay effect for any reward. Elimination and victory designs have no audio. Per-season art beyond the shared Genesis header is outside this stage.
