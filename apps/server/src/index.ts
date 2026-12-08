import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { PostgresProgress } from './progression/postgres.js'
import { connectDatabase } from './progression/schema.js'
import { ProgressionService } from './progression/service.js'
import { Operations } from './operations.js'
import { readServerConfig, readArenaOptions, readDevelopmentGrants } from './config.js'
import { createGameServer } from './server.js'
import { readPaymentConfig } from './payments/config.js'
import { StripeProvider } from './payments/stripe-provider.js'
import { PaymentStore } from './payments/orders.js'
import { startPaymentJobs } from './payments/jobs.js'

if (process.argv.includes('--load-env')) {
  try {
    process.loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url)))
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
  }
}

const { host, port } = readServerConfig(process.env)
const sql = connectDatabase()
const repository = new PostgresProgress(sql)
const progression = new ProgressionService(
  repository,
  resolve(process.env.RECEIPT_DIR || '.receipts'),
  process.env.COOKIE_SECURE === 'true',
  { developmentGrants: readDevelopmentGrants(process.env) },
)
const operations = new Operations(sql, () => repository.ready())
progression.outbox.onRetry = () => {
  if (++operations.counts.receiptRetries === 1 || operations.counts.receiptRetries % 20 === 0)
    operations.log('receipt_retry', { attempts: operations.counts.receiptRetries })
}
void repository.ready().catch(() => operations.log('storage_unavailable'))
// Payments stay off unless PAYMENTS_ENABLED=true. A misconfigured key or mode stops start-up.
const paymentConfig = readPaymentConfig(process.env)
const payments = paymentConfig
  ? new PaymentStore(
      sql,
      new StripeProvider(paymentConfig),
      paymentConfig.priceIds,
      paymentConfig.publicOrigin,
      () => new Date(),
      {
        checkoutEnabled: paymentConfig.checkoutEnabled,
        webhookForwarded: paymentConfig.webhookForwarded,
      },
    )
  : null
if (payments)
  void repository
    .ready()
    .then(async () => {
      // Fulfillment and recovery start first: they do not depend on new purchases being allowed.
      startPaymentJobs(payments, { log: (event, fields) => operations.log(event, fields) })
      await payments.syncPriceMappings()
      // Checkout stays closed until the Stripe account matches this mode, its prices and its webhook.
      const problems = await payments.verifySetup()
      operations.log(problems.length ? 'payments_setup_incomplete' : 'payments_enabled', {
        mode: payments.mode,
        offers: paymentConfig!.priceIds.size,
        checkout: payments.checkoutEnabled ? 'open' : 'paused',
        ...(problems.length ? { problems: problems.join('; ').slice(0, 900) } : {}),
      })
    })
    .catch(() => operations.log('payment_setup_failed'))
// Ranked season rewards settle once ratings are final. Every process may run this: the database
// lock and the settlement row make a second run pay nothing.
const settleRanked = () =>
  void repository
    .settleRankedSeasons()
    .then((paid) => paid && operations.log('ranked_season_settled', { rewards: paid }))
    .catch(() => operations.log('ranked_settlement_failed'))
settleRanked()
const settlement = setInterval(settleRanked, 10 * 60_000)
settlement.unref()
const { multiplayer, ranked } = createGameServer({
  handleSignals: true,
  operations,
  progression,
  payments,
  arena: readArenaOptions(
    process.env,
    process.argv.includes('--load-env') || process.env.NODE_ENV === 'development',
  ),
})
multiplayer.onShutdown(async () => {
  operations.log('shutdown')
  clearInterval(settlement)
  await progression.outbox.close()
  try {
    await ranked?.close()
  } finally {
    await sql.end()
  }
})
try {
  await multiplayer.listen(port, host)
  operations.log('listening', { port })
} catch (error) {
  await multiplayer.gracefullyShutdown(false)
  throw error
}
