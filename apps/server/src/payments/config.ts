import { commercialOffersById } from '@mutant-io/game-config'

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
  if (mode === 'live') {
    if (url.protocol !== 'https:') throw Error('Live payments require an HTTPS PUBLIC_ORIGIN.')
    if (env.NODE_ENV !== 'production') throw Error('Live payments require NODE_ENV=production.')
  }
  return {
    enabled: true,
    mode,
    secretKey,
    webhookSecret,
    priceIds: readPriceIds(env[prefix + 'PRICE_IDS'], prefix + 'PRICE_IDS'),
    publicOrigin: origin,
    checkoutEnabled: checkout === 'true',
  }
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
