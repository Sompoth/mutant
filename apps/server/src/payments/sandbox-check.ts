import { randomUUID } from 'node:crypto'
import { readPaymentConfig } from './config.js'
import { StripeProvider } from './stripe-provider.js'
import { checkProviderSetup, describeSetup } from './setup.js'

/**
 * `pnpm payments:sandbox-check [--session]`: confirms a Stripe sandbox matches this deployment's
 * configuration before anyone enables payments. Sandbox only: a live key or live mode is refused.
 * It reads the same variables as the server and prints no secret.
 *
 * With `--session` it also creates one hosted Checkout Session for the smallest enabled offer,
 * prints its sandbox URL and payment methods, and expires it unless `--keep` is given. The session
 * names a throwaway order ID, so its webhook events are acknowledged as `unknown-session`.
 */
async function main() {
  if (process.env.PAYMENT_MODE === 'live') throw Error('Sandbox check only: PAYMENT_MODE is live.')
  const config = readPaymentConfig({ ...process.env, PAYMENTS_ENABLED: 'true' })
  if (!config || config.mode !== 'sandbox') throw Error('Sandbox check only.')
  const provider = new StripeProvider(config)
  console.log(`Stripe API ${provider.apiVersion}, sandbox, origin ${config.publicOrigin}`)
  console.log(`Mapped offers: ${[...config.priceIds.keys()].join(', ') || 'none'}`)
  const setup = await checkProviderSetup(provider, config.priceIds, config.publicOrigin, {
    webhookForwarded: config.webhookForwarded,
  })
  const findings = describeSetup(setup)
  for (const line of findings) console.log('  problem: ' + line)
  if (!findings.length) console.log('Prices and webhook endpoint match this deployment.')
  if (process.argv.includes('--session')) {
    const offer = [...config.priceIds.keys()].find((o) => !setup.unavailable.has(o))
    if (!offer) throw Error('No mapped offer passed verification.')
    const order = randomUUID()
    const session = await provider.createCheckout({
      order,
      attempt: randomUUID(),
      account: randomUUID(),
      offer,
      priceId: config.priceIds.get(offer)!,
      subscription: offer === 'membership.vip',
      customer: null,
      successUrl: `${config.publicOrigin}/?purchase=${order}&result=success`,
      cancelUrl: `${config.publicOrigin}/?purchase=${order}&result=cancel`,
      expiresAt: new Date(Date.now() + 31 * 60_000),
    })
    const read = await provider.retrieveCheckout(session.id)
    console.log(
      `Session ${session.id} for ${offer}: ${session.amountSubtotal} ${session.currency}, livemode ${session.livemode}, status ${read.status}`,
    )
    console.log('Hosted page: ' + session.url)
    if (!process.argv.includes('--keep')) {
      const closed = await provider.expireCheckout(session.id)
      console.log('Expired the test session: ' + closed.status)
    }
  }
  process.exitCode = setup.problems.length ? 1 : 0
}

main().catch((error: unknown) => {
  // Stripe may echo part of a rejected key. Anything key-shaped is removed before printing.
  const message = error instanceof Error ? error.message : 'Sandbox check failed.'
  console.error(message.replace(/\b(sk|rk|pk)_(test|live)_\S+|whsec_\S+/g, '[redacted]'))
  process.exitCode = 1
})
