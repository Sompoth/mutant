import { commercialOffersById } from '@mutant-io/game-config'
import { commercialPolicyVersion } from '@mutant-io/shared'

export type PaymentMode = 'sandbox' | 'live'

/** Server-only payment settings. Secrets never leave this object and are never logged. */
export interface PaymentConfig {
  enabled: true
  mode: PaymentMode
  secretKey: string
  webhookSecret: string
  /** Offer ID → provider Price ID for the selected mode. */
  priceIds: ReadonlyMap<string, string>
  /** Canonical origin for Checkout return URLs. */
  publicOrigin: string
  /**
   * New purchases. `PAYMENT_CHECKOUT_ENABLED=false` pauses checkout while webhooks, fulfillment,
   * refunds and reconciliation for existing orders keep running.
   */
  checkoutEnabled: boolean
  /**
   * `STRIPE_TAX_ENABLED=true` asks Stripe Tax to calculate tax on the checkout page. Off unless set:
   * Stripe Tax is a paid service and needs registrations, an origin address and tax codes first
   * (docs/tax.md).
   */
  automaticTax: boolean
  /** True when `COMMERCIAL_POLICIES_APPROVED` names the current policy version. */
  policiesApproved: boolean
  /**
   * `STRIPE_SANDBOX_WEBHOOK_FORWARDING=true`: local sandbox staging only. Webhooks arrive through the
   * Stripe CLI (`stripe listen`), so no dashboard endpoint for this origin exists to verify. Refused
   * in live mode and in production.
   */
  webhookForwarded: boolean
}

const keyPrefix = {
  sandbox: /^(sk|rk)_test_[A-Za-z0-9]{8,}$/,
  live: /^(sk|rk)_live_[A-Za-z0-9]{8,}$/,
}

/**
 * Payments are disabled unless `PAYMENTS_ENABLED=true`. Sandbox and live settings are separate
 * variables, so a deployment switches mode without editing keys and never mixes them. A key from
 * the wrong mode, a missing webhook secret or an unknown offer is a startup error.
 */
export function readPaymentConfig(env: NodeJS.ProcessEnv): PaymentConfig | null {
  const enabled = env.PAYMENTS_ENABLED ?? 'false'
  if (enabled !== 'true' && enabled !== 'false')
    throw Error('PAYMENTS_ENABLED must be true or false.')
  if (enabled === 'false') return null
  const checkout = env.PAYMENT_CHECKOUT_ENABLED ?? 'true'
  if (checkout !== 'true' && checkout !== 'false')
    throw Error('PAYMENT_CHECKOUT_ENABLED must be true or false.')
  const mode = env.PAYMENT_MODE ?? 'sandbox'
  if (mode !== 'sandbox' && mode !== 'live') throw Error('PAYMENT_MODE must be sandbox or live.')
  const prefix = mode === 'sandbox' ? 'STRIPE_SANDBOX_' : 'STRIPE_LIVE_'
  const secretKey = env[prefix + 'SECRET_KEY']?.trim() ?? ''
  const webhookSecret = env[prefix + 'WEBHOOK_SECRET']?.trim() ?? ''
  if (!keyPrefix[mode].test(secretKey))
    throw Error(
      `${prefix}SECRET_KEY must be a ${mode === 'sandbox' ? 'test' : 'live'}-mode secret or restricted key.`,
    )
  if (!/^whsec_[A-Za-z0-9]{16,}$/.test(webhookSecret))
    throw Error(`${prefix}WEBHOOK_SECRET must be the endpoint's whsec_ signing secret.`)
  const origin = env.PUBLIC_ORIGIN
  if (!origin) throw Error('PUBLIC_ORIGIN is required for payment return URLs.')
  const url = new URL(origin)
  if (url.origin !== origin) throw Error('PUBLIC_ORIGIN must be a canonical origin.')
  const tax = env.STRIPE_TAX_ENABLED ?? 'false'
  if (tax !== 'true' && tax !== 'false') throw Error('STRIPE_TAX_ENABLED must be true or false.')
  const policiesApproved = readPoliciesApproved(env)
  const forwarding = env.STRIPE_SANDBOX_WEBHOOK_FORWARDING ?? 'false'
  if (forwarding !== 'true' && forwarding !== 'false')
    throw Error('STRIPE_SANDBOX_WEBHOOK_FORWARDING must be true or false.')
  if (forwarding === 'true' && (mode === 'live' || env.NODE_ENV === 'production'))
    throw Error('STRIPE_SANDBOX_WEBHOOK_FORWARDING is for local sandbox staging only.')
  if (mode === 'live') {
    if (url.protocol !== 'https:') throw Error('Live payments require an HTTPS PUBLIC_ORIGIN.')
    if (env.NODE_ENV !== 'production') throw Error('Live payments require NODE_ENV=production.')
    // Real customers buy only under terms the owner has read and approved.
    if (!policiesApproved)
      throw Error(
        `Live payments require COMMERCIAL_POLICIES_APPROVED=${commercialPolicyVersion} after the owner reviews the policy pages.`,
      )
  }
  return {
    enabled: true,
    mode,
    secretKey,
    webhookSecret,
    priceIds: readPriceIds(env[prefix + 'PRICE_IDS'], prefix + 'PRICE_IDS'),
    publicOrigin: origin,
    checkoutEnabled: checkout === 'true',
    automaticTax: tax === 'true',
    policiesApproved,
    webhookForwarded: forwarding === 'true',
  }
}

/**
 * COMMERCIAL_POLICIES_APPROVED: the policy version the owner reviewed. Any other value, including
 * an older version after the pages changed, leaves the pages marked as drafts.
 */
export function readPoliciesApproved(env: NodeJS.ProcessEnv) {
  const value = env.COMMERCIAL_POLICIES_APPROVED?.trim()
  if (!value) return false
  if (!/^\d{4}-\d\d-\d\d$/.test(value))
    throw Error(
      'COMMERCIAL_POLICIES_APPROVED must be a policy version such as ' +
        commercialPolicyVersion +
        '.',
    )
  return value === commercialPolicyVersion
}

/** A JSON object from offer ID to `price_…`. Offers without a price stay unpurchasable. */
export function readPriceIds(raw: string | undefined, name: string) {
  const ids = new Map<string, string>()
  if (!raw?.trim()) return ids
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw Error(name + ' must be a JSON object of offer IDs to Stripe Price IDs.')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw Error(name + ' must be a JSON object of offer IDs to Stripe Price IDs.')
  const used = new Set<string>()
  for (const [offer, price] of Object.entries(parsed)) {
    if (!commercialOffersById.has(offer)) throw Error(name + ' names an unknown offer: ' + offer)
    if (typeof price !== 'string' || !/^price_[A-Za-z0-9]{8,}$/.test(price))
      throw Error(name + ' has an invalid Price ID for ' + offer)
    if (used.has(price)) throw Error(name + ' maps one Price ID to two offers.')
    used.add(price)
    ids.set(offer, price)
  }
  return ids
}
