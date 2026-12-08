import { useCallback, useEffect, useState } from 'react'
import { cosmeticsById, membershipBenefits, vipOffer } from '@mutant-io/game-config'
import {
  formatMoney,
  openBillingPortal,
  readMembership,
  readMembershipInsights,
  setMembershipCancel,
  type MembershipInsights,
  type MembershipView,
} from '../network/payments'
import { listedOffers } from '../game/premium-catalog'
import { CosmeticPreview } from './CosmeticPreview'
import { OfferAction, useCheckout, usePaymentCatalog } from './PremiumStore'
import './shop.css'

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
const minutes = (seconds: number) =>
  seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`

/** One sentence about where the membership stands, from the server's records only. */
function standing(m: MembershipView) {
  const until = m.accessUntil ? day(m.accessUntil) : null
  if (m.status === 'past_due')
    return until
      ? `Your last renewal payment did not go through. Benefits continue until ${until}; update your payment method in billing to keep them.`
      : 'Your last renewal payment did not go through. Update your payment method in billing to restore your membership.'
  if (m.active && m.cancelAtPeriodEnd)
    return `Cancelled. You keep member benefits until ${until}, and you will not be charged again.`
  if (m.active && m.renews)
    return `Active. Renews on ${until} for ${formatMoney(m.amountMinor, m.currency)}.`
  if (m.active) return `Active until ${until}.`
  if (m.status === 'none') return 'You are not a member.'
  return 'Your membership has ended. Designs from paid months stay in your collection.'
}

/**
 * The VIP membership page: terms before purchase, status, billing controls, benefits, rewards and
 * personal insights. It changes nothing by itself: subscriptions are confirmed by Stripe's
 * verified webhooks, and billing is managed on Stripe's Customer Portal.
 */
export function Membership({ signIn }: { signIn: () => void }) {
  const { catalog, unreachable } = usePaymentCatalog()
  const checkout = useCheckout()
  const [view, setView] = useState<MembershipView | null>(null)
  const [insights, setInsights] = useState<MembershipInsights | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const offer = listedOffers(catalog).find((o) => o.id === vipOffer) ?? null
  const signedIn = !!catalog?.signedIn

  const load = useCallback(async () => {
    try {
      const next = await readMembership()
      setView(next)
      setInsights(next.active ? await readMembershipInsights().catch(() => null) : null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Membership is unavailable.')
    }
  }, [])
  useEffect(() => {
    if (offer && signedIn) void load()
  }, [offer, signedIn, load])

  const act = async (operation: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try {
      await operation()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Billing is unavailable. Nothing was changed.')
    } finally {
      setBusy(false)
    }
  }

  if (!catalog)
    return unreachable ? (
      <p role="alert">Membership could not be loaded.</p>
    ) : (
      <p role="status">Loading membership…</p>
    )
  if (!offer)
    return (
      <section className="membership" aria-label="VIP membership">
        <p>VIP membership is not available.</p>
      </section>
    )
  const price = formatMoney(offer.amountMinor, offer.currency)
  const subscribed = !!view && ['active', 'trialing', 'past_due'].includes(view.status)
  return (
    <section className="membership" aria-label="VIP membership">
      <header className="membership-head">
        <h3>
          VIP membership
          {catalog.mode === 'sandbox' && <span className="shop-sandbox">Test mode</span>}
        </h3>
        <p className="membership-price">
          <span className="money-tag">Real money</span> {price} <small>per month</small>
        </p>
      </header>

      <section className="membership-terms" aria-label="Billing terms">
        <h4>Billing terms</h4>
        <ul>
          <li>
            {price} {offer.currency.toUpperCase()} is charged when you subscribe and then
            automatically every month until you cancel.
          </li>
          <li>
            Cancel any time. Cancelling stops the next renewal; member benefits continue until the
            end of the month you have paid for.
          </li>
          <li>
            If a renewal payment fails, benefits last until the end of the paid month while you
            update your payment method.
          </li>
          <li>
            Payment, invoices and your payment method are handled on Stripe&apos;s secure pages.
            MUTANT.IO never sees your card details.
          </li>
          <li>
            Member designs are cosmetic. Payments count toward your priority level, which adds
            starting mass and a higher cell mass limit in Endless arenas only; no matchmaking or
            ranking advantage.
          </li>
        </ul>
        {catalog.mode === 'sandbox' && <p>Test mode: no real money is charged.</p>}
      </section>

      {error && <p role="alert">{error}</p>}
      {checkout.error && <p role="alert">{checkout.error}</p>}

      <section className="membership-status" aria-label="Membership status">
        <h4>Your membership</h4>
        {!signedIn ? (
          <p>Sign in to a verified account to see or start a membership.</p>
        ) : view ? (
          <p role="status">{standing(view)}</p>
        ) : (
          <p role="status">Loading your membership…</p>
        )}
        <div className="membership-actions">
          {(!view || !subscribed) && (
            <OfferAction
              offer={offer}
              catalog={catalog}
              checkout={checkout}
              place="card"
              signIn={signIn}
            />
          )}
          {view?.canManageBilling && (
            <button
              className="shop-action"
              disabled={busy}
              onClick={() => void act(openBillingPortal)}
            >
              Manage billing
            </button>
          )}
          {view && subscribed && !view.cancelAtPeriodEnd && (
            <button
              className="shop-action"
              disabled={busy}
              onClick={() => void act(async () => setView(await setMembershipCancel(true)))}
            >
              Cancel at end of month
            </button>
          )}
          {view && subscribed && view.cancelAtPeriodEnd && (
            <button
              className="lobby-primary"
              disabled={busy}
              onClick={() => void act(async () => setView(await setMembershipCancel(false)))}
            >
              Keep my membership
            </button>
          )}
        </div>
      </section>

      <section className="membership-benefits" aria-label="Benefits">
        <h4>Benefits</h4>
        <ul>
          {(view?.benefits ?? membershipBenefits).map((b) => (
            <li key={b.id}>
              <strong>{b.title}</strong>
              <span>{b.description}</span>
              <small className={'membership-kind kind-' + b.kind}>
                {b.kind === 'permanent' ? 'Yours to keep' : 'While a member'}
              </small>
            </li>
          ))}
        </ul>
      </section>

      {view && (
        <section className="membership-rewards" aria-label="Member designs">
          <h4>Member designs</h4>
          <p>
            Member-only designs work while you are a member. Each paid month adds the next monthly
            design, which stays yours after you cancel.
          </p>
          <ul>
            {view.rewards.map((r) => {
              const item = cosmeticsById.get(r.id)
              if (!item) return null
              return (
                <li key={r.id} className={r.owned ? 'owned' : ''}>
                  <CosmeticPreview item={item} animated={r.owned} />
                  <strong>{item.name}</strong>
                  <small>
                    {r.kind === 'exclusive' ? 'Members only' : 'Monthly reward'} ·{' '}
                    {r.owned ? 'In your collection' : 'Not yet earned'}
                  </small>
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {insights && (
        <section className="membership-insights" aria-label="Personal insights">
          <h4>Your last {insights.days} days</h4>
          <dl className="membership-tiles">
            <div>
              <dt>Public lives</dt>
              <dd>{insights.totals.lives}</dd>
            </div>
            <div>
              <dt>Average survival</dt>
              <dd>{minutes(insights.totals.averageSeconds)}</dd>
            </div>
            <div>
              <dt>Longest life</dt>
              <dd>{minutes(insights.totals.longestSeconds)}</dd>
            </div>
            <div>
              <dt>Average peak mass</dt>
              <dd>{insights.totals.averagePeak}</dd>
            </div>
            <div>
              <dt>First places</dt>
              <dd>{insights.totals.firstPlaces}</dd>
            </div>
            <div>
              <dt>Players and bots absorbed</dt>
              <dd>{insights.totals.humans + insights.totals.bots}</dd>
            </div>
          </dl>
          {insights.daily.length > 0 ? (
            <table className="membership-daily">
              <caption>Daily breakdown</caption>
              <thead>
                <tr>
                  <th scope="col">Day</th>
                  <th scope="col">Lives</th>
                  <th scope="col">Peak mass</th>
                  <th scope="col">Time played</th>
                  <th scope="col">Best rank</th>
                </tr>
              </thead>
              <tbody>
                {insights.daily.map((d) => (
                  <tr key={d.day}>
                    <th scope="row">{d.day}</th>
                    <td>{d.lives}</td>
                    <td>{d.peak}</td>
                    <td>{minutes(d.seconds)}</td>
                    <td>{d.bestRank ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p>No public lives in this period yet.</p>
          )}
          {insights.species.length > 0 && (
            <p>
              Most played species:{' '}
              {insights.species.map((s) => `${s.species} (${s.lives})`).join(', ')}
            </p>
          )}
        </section>
      )}

      {view && view.periods.length > 0 && (
        <section className="membership-periods" aria-label="Billing history">
          <h4>Paid months</h4>
          <ul>
            {view.periods.map((p) => (
              <li key={p.paidAt}>
                {day(p.paidAt)} · {formatMoney(p.amountMinor, p.currency)} · until{' '}
                {day(p.periodEnd)}
                {p.reward && ` · ${cosmeticsById.get(p.reward)?.name ?? p.reward}`}
                {p.rewardCrystals > 0 && ` · ${p.rewardCrystals} crystals`}
                {p.refunded && ' · Refunded, access for this month ended'}
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  )
}
