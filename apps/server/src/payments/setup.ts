import { commercialOffersById } from '@mutant-io/game-config'
import { subscribedEvents, webhookPath, type PaymentProvider } from './provider.js'

export interface ProviderSetup {
  /** Problems that close checkout entirely: payment results could not reach this deployment. */
  problems: string[]
  /** Offers whose configured price is wrong for this deployment, with the reason. */
  unavailable: Map<string, string>
}

/**
 * Compares the provider account with this deployment: every Price ID must exist in the deployment's
 * mode at the catalog amount, currency and interval, and one enabled webhook endpoint for this
 * origin must receive every subscribed event rendered in the adapter's API version.
 */
export async function checkProviderSetup(
  provider: PaymentProvider,
  priceIds: ReadonlyMap<string, string>,
  publicOrigin: string,
  options: { webhookForwarded?: boolean } = {},
): Promise<ProviderSetup> {
  const problems: string[] = []
  const unavailable = new Map<string, string>()
  const live = provider.mode === 'live'
  for (const [offerId, priceId] of priceIds) {
    const offer = commercialOffersById.get(offerId)!
    try {
      const price = await provider.retrievePrice(priceId)
      const reason =
        price.livemode !== live
          ? 'price belongs to the other mode'
          : !price.active
            ? 'price is archived'
            : price.unitAmount !== offer.amountMinor || price.currency !== offer.currency
              ? 'price amount or currency differs from the catalog'
              : price.interval !== (offer.billing === 'monthly' ? 'month' : null)
                ? 'price billing interval differs from the catalog'
                : provider.automaticTax &&
                    price.taxBehavior !== 'inclusive' &&
                    price.taxBehavior !== 'exclusive'
                  ? 'price has no tax behavior, which Stripe Tax requires'
                  : null
      if (reason) unavailable.set(offerId, reason)
    } catch {
      unavailable.set(offerId, 'price could not be read')
    }
  }
  const url = publicOrigin + webhookPath
  // Local sandbox staging: the Stripe CLI forwards signed events, and the mode is sandbox only.
  if (options.webhookForwarded) {
    if (live) problems.push('webhook forwarding is not allowed in live mode')
    return { problems, unavailable }
  }
  try {
    const endpoint = (await provider.webhookEndpoints()).find((e) => e.url === url && e.enabled)
    if (!endpoint) problems.push('no enabled webhook endpoint for ' + url)
    else {
      const missing = subscribedEvents.filter(
        (e) => !endpoint.events.includes(e) && !endpoint.events.includes('*'),
      )
      if (missing.length) problems.push('webhook endpoint lacks ' + missing.join(', '))
      if (endpoint.apiVersion !== provider.apiVersion)
        problems.push(
          `webhook endpoint API version ${endpoint.apiVersion ?? 'account default'} is not ${provider.apiVersion}`,
        )
    }
  } catch {
    problems.push('webhook endpoints could not be read')
  }
  return { problems, unavailable }
}

/** One line per finding, for logs and the operator check. Contains no secrets. */
export const describeSetup = (s: ProviderSetup) => [
  ...s.problems,
  ...[...s.unavailable].map(([offer, reason]) => offer + ': ' + reason),
]
