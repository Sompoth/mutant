# Stage 9 balance log

Each new life starts with one free use of Disruptor, Reveal Dust and Repulse Wave. Casting a tool ends the caster's spawn protection or stealth. Reconnecting preserves the current life’s stock and cooldowns. Respawning restores the starter stock.

| Tool             | Previous interaction                                                             | New interaction                                                                                                                                                                         | Design choice                                                                                                                                     |
| ---------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Disruptor · 1    | Shield and carapace could run their full duration after activation.              | An aimed instant shot reaches 620 units past the largest cell. The first unguarded physical rival intercepts it. An active shield or carapace ends on impact.                           | A 7-unit beam radius rewards alignment. A miss spends the 6-second cooldown. The defender keeps its remaining charges and original cooldown.      |
| Reveal Dust · 2  | Stealth removed the opponent from interest until expiry or an aggressive action. | One pulse finds currently phased opponents within 290 units of the caster's edge. They become visible to in-range observers for up to 1.5 seconds, capped by the original phase expiry. | A 12-second cooldown rewards timing. Revealed cells remain intangible, and can disappear again before the cast ends.                              |
| Repulse Wave · 3 | Retreat relied on movement, splitting or a purchased ability.                    | A 265-unit pulse adds an outward impulse to each eligible opposing cell. The maximum added impulse is 680 world units/s and the resulting impulse is capped at 760.                     | Independent 9-second cooldown. Distance reduces impulse, and existing drag provides deceleration. Mass, ownership and merge timers are preserved. |

All casts originate at the largest owned cell, with cell ID breaking ties. Casts resolve after ordinary movement and same-tick ability activations, in owner-ID order. Spawn protection resists opposing tools. The wave respects phasing. An accepted offensive use by the caster ends its stealth. [Central settings](packages/game-config/src/counter-tools.ts) · [Simulation tests](packages/simulation/test/counter-tools.test.ts)

## Counter-tool refills

Players can buy another pack of any tool throughout a life. Disruptor costs 12 mass for three uses, Reveal Dust costs 8 for two, and Repulse Wave costs 16 for two. Prices come from current body mass, proportionally across owned cells, with 10 mass reserved. Refills stack and leave cooldowns running. A miss uses one charge. Refilling alone preserves protection and stealth. Room AI buys through the same rules when it needs an empty tool and can afford the pack.

With refills enabled, 40 bots played 27,000 ticks on seed 1701. They spent 12,132 mass on tools and cast 257 Disruptors, 257 dust pulses and 1,335 waves. Final mass reconciled within 0.00001. [Seeded workload](tests/performance/bot-arena.ts)

## Wall ricochets

Disruptor now spends one travel allowance across the outbound and reflected legs. The first eligible rival on either leg intercepts the shot. Ejected pellets push hazards along their incoming direction, including after a bank. Cells pushed by Repulse Wave also rebound. Wall contact reverses the perpendicular velocity component, and ordinary drag still applies.

After the wall update, seed 1701 ran for 27,000 ticks with 40 bots. The arena recorded 265 Disruptors, 259 dust pulses and 1,250 waves, with zero mass-accounting error. The earlier Stage 9 measurements below provide the pre-ricochet baseline.

## Seeded playtest

Run `pnpm profile:bots` with seed 1701, 40 normal-difficulty server bots, natural event scheduling and 900 simulated seconds. The same seed produced the same trajectory checksum in two runs. The arena refilled to 6,400 ordinary food and retained 64 hazards. Final accounted mass error was below 0.00001.

| Observation              |                                             Result | Interpretation                                                                                                                          |
| ------------------------ | -------------------------------------------------: | --------------------------------------------------------------------------------------------------------------------------------------- |
| First equipment purchase |        30.9 s median across 84 lives that equipped | Measures actual purchase after reaching an unlock. Lives ending before purchase contribute to the survival sample.                      |
| Survival                 |           122.3 s median across 59 completed lives | 40 living owners at cutoff, longest live observation 900 s.                                                                             |
| Early growth             |                      +203.5 net mass/minute median | 90 life samples at approximately age 30 s. This includes transfers, purchases and decay.                                                |
| Split effectiveness      |                 88 of 135 voluntary split commands | Each credited command was followed by absorption of an opposing cell within two seconds. This association does not establish causality. |
| Recombination            |                     17.4 s median, 86 observations | First observed merge after the most recent voluntary split. Repeated splits can reset the measurement window.                           |
| Spawn protection         | 266 guarded bot-seconds, zero deaths while guarded | Each spawn has up to three seconds; aggressive actions can end protection early.                                                        |
| Event participation      |                                7 event/owner pairs | Counted at one-second intervals after gold collection or anomaly exposure. Brief contacts between samples can be missed.                |
| Large-owner dominance    |                              5.3% median, 6.7% p95 | Largest owner's share of total living cell mass sampled every second after fill. Peak individual mass was 1,987.6.                      |

| Equipped form | Selections | Bot-seconds | Ability activations | Final opposing eliminations |
| ------------- | ---------: | ----------: | ------------------: | --------------------------: |
| Protoform     | Spawn form |       3,344 |                   — |                           3 |
| Predator      |         98 |       6,257 |                 226 |                          17 |
| Titan         |         74 |       7,414 |                 126 |                           8 |
| Spiky         |         56 |       7,675 |                 101 |                          17 |
| Phantom       |         45 |      11,008 |                  43 |                          14 |

Eliminations are attributed to the equipped form even when its ability was idle. Species access depends on peak mass, and personalities select and switch packs. The cohort cast 263 Disruptors, 256 dust pulses and 1,215 waves. The high number of waves follows the bots' retreat rule. These observations support a human playtest of defensive spacing and reveal readability before revising existing unlock masses, decay, food density or pack prices. [Reproducible workload](tests/performance/bot-arena.ts)

## Reveal Dust range

Reveal Dust now reaches 450 world units from the casting cell’s surface, up from 290. The host checks distance to the target cell’s surface, and the predicted dust cloud uses the same setting. The reveal lasts up to 1.5 seconds and ends when the active phase ends. [Tool settings](packages/game-config/src/counter-tools.ts) · [Stage verification](INTERACTION_PREDICTION_REPORT.md#local-gameplay-interaction-stage)

## Split-flight absorption

A launched child can absorb an eligible rival if the two cells cross the ordinary absorption boundary during a simulation tick and still touch at the tick’s end. The host checks their closest simultaneous positions on a straight segment and skips the sweep on a wall reflection. The existing per-cell mass ratio, depth and defensive checks apply. [Split-flight regression](packages/simulation/test/absorption.test.ts)

## Split-cell pellet aim

With a mouse cursor, each eligible cell ejects along the ray from its own center to the same world point. A shot launched from exactly the cursor position uses the owner’s facing. Touch and direction-only inputs use that facing for every cell. The shared launch rule retains the existing mass cost, cooldown, clearance and impulse.
