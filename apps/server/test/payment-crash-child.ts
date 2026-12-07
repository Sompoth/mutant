import { createServer } from 'node:http'
import { connectDatabase } from '../src/progression/schema.js'
import { PaymentStore } from '../src/payments/orders.js'
import { PaymentsHttp } from '../src/payments/http.js'
import { StripeProvider } from '../src/payments/stripe-provider.js'
import { FakeStripe, fakeSecretKey, fakeWebhookSecret } from './fake-stripe.js'

/**
 * A payment webhook server in its own process, for the crash test in payment-fulfillment.test.ts.
 * The test kills this process while it is inside a fulfillment transaction.
 */
const env = process.env
const sql = connectDatabase(env.CRASH_DATABASE_URL!, env.CRASH_SCHEMA!)
const stripe = new FakeStripe()
stripe.port = Number(env.CRASH_STRIPE_PORT)
const store = new PaymentStore(
  sql,
  new StripeProvider(
    { mode: 'sandbox', secretKey: fakeSecretKey, webhookSecret: fakeWebhookSecret },
    stripe.client(),
  ),
  new Map(Object.entries(JSON.parse(env.CRASH_PRICE_IDS!) as Record<string, string>)),
  env.CRASH_ORIGIN!,
)
const http = new PaymentsHttp(sql, store)
const server = createServer((req, res) => void http.handle(req.url!.split('?')[0]!, req, res))
server.listen(0, '127.0.0.1', () => {
  const address = server.address()
  if (address && typeof address === 'object') console.log('ready ' + address.port)
})
