# Purchase and refund policy

This policy covers real-money purchases: crystal packs, bundles, the premium Battle Pass and the VIP membership. The server applies it in `apps/server/src/payments/reversal.ts` and `operations.ts`. Owners apply it in the admin portal.

## Who can refund

- Refunds are issued only by **payment owners**: admins whose account ID is listed in `PAYMENT_OWNER_ACCOUNTS`. Other admins cannot see payment records.
- Every financial action needs a sign-in within the last 15 minutes. Owners are limited to 30 financial actions in 10 minutes.
- A refund takes two steps. First, the owner previews it: the server checks the amount and shows what the refund will take back. Then the same owner types the confirmation phrase shown, such as `REFUND 4.99 USD`, within 10 minutes. Only then is the refund sent to Stripe.
- Every preview, confirmation, refusal and retry is written to the append-only audit log, with the owner, the reason and the policy category.

## When to refund

Each refund names one of these reasons:

| Reason                | Use it when                                                               |
| --------------------- | ------------------------------------------------------------------------- |
| `accidental-purchase` | The player reports an unintended purchase soon after buying.              |
| `duplicate-charge`    | The same purchase was paid twice.                                         |
| `not-delivered`       | The purchase was paid but could not be delivered or retried.              |
| `service-issue`       | An outage or defect prevented the player from using what they bought.     |
| `unauthorized`        | The account holder or cardholder reports a payment they did not make.     |
| `goodwill`            | Any other refund the owner decides to grant, with the reason in the note. |

A payment can be refunded in parts, up to what was paid. Stripe's own limits also apply.

## What a refund takes back

The amount refunded decides the effect on the game:

- **Partial refund.** Nothing is taken back. The purchase stays active.
- **Full refund, or a lost dispute (chargeback).** Access ends, and the purchase is reversed:
  - **Crystal packs and bundles:** the purchased crystals and coins that remain unspent, and the designs the order added. Designs the player already owned before the bundle stay; the currency given in their place is taken back like purchased currency.
  - **Premium Battle Pass:** the premium track ends for that season, together with the premium-track rewards claimed from it. Free-track rewards, XP and levels stay.
  - **VIP membership:** only the refunded billing period ends. That period's reward is reversed. Other paid periods are not affected.

The reversal never deletes history. It adds compensating ledger entries (reason `refund-reversal`), removes the designs from the inventory, and records what was owed and what was taken in the immutable `economy_reversals` table. The original grant, its ledger entries and the order all remain.

## Earned rewards and balances

- **Earned rewards are never removed.** Coins and crystals from play, missions, events, the free track and support adjustments are never part of a reversal.
- **No negative balances.** Spending since the purchase is counted against the purchased currency first. The reversal takes back only what remains of the purchase. The rest of the balance, which includes everything earned before or after, stays.
- **Spent crystals.** If some purchased crystals were already spent, the shortfall opens a `spent-crystals` support case. Nothing more is taken automatically.

## Spent crystals: the review workflow

An owner resolves each `spent-crystals` case on the Cases tab, with a note:

1. **Recover.** The crystal cosmetics the player bought after the refunded payment are refunded, newest first. This removes those designs and returns their crystals. The server then takes back the crystals it returned, up to the amount owed, and never earned crystals. Anything still owed keeps the case open with the smaller amount.
2. **Accept the loss.** Use this for small amounts, goodwill, or a refund the studio caused.
3. **Restrict purchases.** New purchases are blocked for 1 to 90 days. Play and owned items are unaffected.
4. **No action.** Use this when, for example, the dispute was withdrawn.

## Disputes

- A verified Stripe dispute event marks the order `disputed` and opens a `dispute` case. The order page lists the delivery evidence: what was granted and when, the sign-in method, play after the purchase, Stripe's receipt and the event history. No card numbers are stored or shown.
- A dispute alone never restricts, bans or removes anything. An owner may restrict new purchases for up to 90 days when it is justified, for example after repeated disputes, and must give a reason.
- A **lost** dispute reverses the purchase in the same way as a full refund. A **won** dispute returns the order to `fulfilled`.
- Submit evidence to the card network in the Stripe Dashboard. The portal does not submit evidence.

## Crystal and coin adjustments

There is no unrestricted grant tool:

- Admins may add or remove at most 10,000 coins at a time, with a reason.
- Only payment owners change crystals, with a recent sign-in. Adding crystals needs a payment support case of that account and is capped at 5,000 at a time.
- Every adjustment is recorded in the immutable `balance_adjustments` table and the audit log.

## Recovery

- **Sync with Stripe** asks Stripe about one order and applies anything the server missed: the Checkout result, and every refund and dispute on its payments. Each state is applied once, so repeating a sync changes nothing.
- **Retry delivery** grants a paid one-time order that was not delivered. Orders whose payment did not match, or whose item was already owned, are never retried; refund them instead.
- **Retry refund** resends a confirmed refund that Stripe did not accept, using the same idempotency key, so the payment can never be refunded twice.
