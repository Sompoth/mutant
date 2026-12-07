import { fileURLToPath } from 'node:url'
import { connectDatabase } from '../progression/schema.js'
import { readPaymentConfig } from './config.js'
import { PaymentStore } from './orders.js'
import { StripeProvider } from './stripe-provider.js'

/**
 * `pnpm payments:reconcile [--dry-run] [--min-age=<minutes>] [--limit=<n>]`
 *
 * Operator recovery. Compares open orders with Stripe and applies what Stripe reports: a paid
 * session is fulfilled once, an expired one is closed. It also retries due inbox events and closes
 * checkouts whose creation never finished. `--dry-run` reports Stripe's view without changing
 * anything. It needs the server's own database URL and Stripe key, so it runs only where the
 * server's secrets are (for example `docker compose exec server …`). It has no HTTP route.
 * Output lists order IDs and statuses only: no account, email or payment details.
 */
try {
  process.loadEnvFile(fileURLToPath(new URL('../../../../.env', import.meta.url)))
} catch (error) {
  if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
}

const flag = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1]
const config = readPaymentConfig(process.env)
if (!config) {
  console.error('Payments are disabled (PAYMENTS_ENABLED is not true). Nothing to reconcile.')
  process.exit(1)
}
const sql = connectDatabase()
try {
  const store = new PaymentStore(
    sql,
    new StripeProvider(config),
    config.priceIds,
    config.publicOrigin,
    () => new Date(),
    { checkoutEnabled: config.checkoutEnabled },
  )
  const summary = await store.reconcileOrders({
    olderThanMs: Number(flag('min-age') ?? 0) * 60_000,
    limit: Number(flag('limit') ?? 500),
    apply: !process.argv.includes('--dry-run'),
    trigger: 'operator',
  })
  console.info(JSON.stringify({ mode: store.mode, ...summary }, null, 2))
  if (summary.errors || summary.paidUnfulfilled || summary.review) process.exitCode = 2
} catch (error) {
  const message = error instanceof Error ? error.message : 'Reconciliation failed.'
  console.error(message.replace(/\b(sk|rk|pk)_(test|live)_\S+|whsec_\S+/g, '[redacted]'))
  process.exitCode = 1
} finally {
  await sql.end()
}
