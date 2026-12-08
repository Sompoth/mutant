/**
 * `pnpm sandbox:stripe`: end-to-end purchases against the real Stripe sandbox (test mode).
 *
 * Isolation: a fresh PostgreSQL schema that is dropped afterwards, a local game server and site,
 * and Stripe test mode only. Nothing touches production data, and sandbox purchases can only reach
 * the throwaway accounts this run creates. Webhooks arrive through the Stripe CLI (`stripe listen`),
 * which forwards signed sandbox events to the local server.
 *
 * Payments use Stripe's documented test cards on Stripe's own hosted Checkout page
 * (https://docs.stripe.com/testing). No real card data is used. The secret key is read from
 * STRIPE_SANDBOX_SECRET_KEY (a `sk_test_`/`rk_test_` key) and is never printed; the CLI receives it
 * through its environment, not its arguments.
 *
 * Results go to stdout as JSON, and captures to SANDBOX_SCREENSHOTS (default
 * docs/screenshots/stage-11-sandbox). The run needs `pnpm db:up` and the Stripe CLI (STRIPE_CLI to
 * override its path).
 */
import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { chromium, type BrowserContext, type Page } from '@playwright/test'
import { Stripe } from '../../apps/server/test/stripe-client.js'
import { commercialOffers, premiumPassOffer, vipOffer } from '@mutant-io/game-config'
import { createGameServer } from '../../apps/server/src/server.js'
import { PaymentStore } from '../../apps/server/src/payments/orders.js'
import { PaymentOperations } from '../../apps/server/src/payments/operations.js'
import { StripeProvider } from '../../apps/server/src/payments/stripe-provider.js'
import { subscribedEvents, webhookPath } from '../../apps/server/src/payments/provider.js'
import { readPriceIds } from '../../apps/server/src/payments/config.js'
import { startPaymentJobs } from '../../apps/server/src/payments/jobs.js'
import { reconcile } from '../../apps/server/src/progression/schema.js'
import { testDatabase } from '../../apps/server/test/database.js'
import { openArenaSite } from '../browser/arena-site.js'

const run = promisify(execFile)
const key = process.env.STRIPE_SANDBOX_SECRET_KEY ?? ''
if (!/^(sk|rk)_test_/.test(key)) {
  console.error('STRIPE_SANDBOX_SECRET_KEY must be a Stripe test-mode key.')
  process.exit(1)
}
const priceIds = readPriceIds(process.env.STRIPE_SANDBOX_PRICE_IDS, 'STRIPE_SANDBOX_PRICE_IDS')
const cli = process.env.STRIPE_CLI ?? 'stripe'
const shots = resolve(process.env.SANDBOX_SCREENSHOTS ?? 'docs/screenshots/stage-11-sandbox')
const stripe = new Stripe(key)
const redact = (s: string) => s.replace(/\b(sk|rk|pk)_(test|live)_\S+|whsec_\S+/g, '[redacted]')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Stripe's documented test cards. https://docs.stripe.com/testing */
const cards = {
  success: '4242424242424242',
  declined: '4000000000000002',
  authenticate: '4000002760003184',
}

interface Result {
  scenario: string
  ok: boolean
  detail: string
}
const results: Result[] = []
async function scenario(name: string, body: () => Promise<string>) {
  const started = Date.now()
  try {
    const detail = await body()
    results.push({ scenario: name, ok: true, detail: `${detail} (${Date.now() - started} ms)` })
    console.error(`PASS ${name}: ${detail}`)
  } catch (e) {
    const detail = redact(e instanceof Error ? e.message : String(e))
    results.push({ scenario: name, ok: false, detail })
    console.error(`FAIL ${name}: ${detail}`)
  }
}
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message)
}
async function until<T>(
  read: () => Promise<T | null | undefined | false>,
  what: string,
  ms = 60_000,
) {
  const end = Date.now() + ms
  for (;;) {
    const value = await read()
    if (value) return value
    if (Date.now() > end) throw Error('Timed out waiting for ' + what)
    await sleep(500)
  }
}
async function freePort() {
  const probe = createServer()
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r))
  const port = (probe.address() as { port: number }).port
  await new Promise<void>((r) => probe.close(() => r()))
  return port
}

/** The CLI's signing secret for forwarded events, read without printing it. */
async function cliSecret() {
  const { stdout } = await run(cli, ['listen', '--print-secret'], {
    env: { ...process.env, STRIPE_API_KEY: key },
  })
  const secret = stdout.trim()
  check(/^whsec_/.test(secret), 'The Stripe CLI did not return a webhook signing secret.')
  return secret
}
let listener: ChildProcess | null = null
let forwarded = 0
async function startListener(target: string) {
  const child = spawn(
    cli,
    ['listen', '--latest', '--events', subscribedEvents.join(','), '--forward-to', target],
    { env: { ...process.env, STRIPE_API_KEY: key }, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  listener = child
  await new Promise<void>((ok, fail) => {
    const timer = setTimeout(() => fail(Error('stripe listen did not become ready')), 30_000)
    const watch = (chunk: Buffer) => {
      const text = chunk.toString()
      forwarded += (text.match(/<--\s+\[2\d\d\]/g) ?? []).length
      for (const line of text.split('\n'))
        if (/-->|<--/.test(line)) console.error('stripe listen: ' + redact(line.trim()))
      if (/Ready!/.test(text)) {
        clearTimeout(timer)
        ok()
      }
    }
    child.stdout!.on('data', watch)
    child.stderr!.on('data', watch)
    child.on('exit', () => fail(Error('stripe listen exited')))
  })
}
async function stopListener() {
  const child = listener
  listener = null
  if (!child || child.exitCode !== null) return
  await new Promise<void>((r) => {
    child.once('exit', () => r())
    child.kill()
  })
}

async function main() {
  await mkdir(shots, { recursive: true })
  const db = await testDatabase()
  const port = await freePort()
  const site = await openArenaSite('http://127.0.0.1:' + port)
  const origin = site.origin
  const secret = await cliSecret()
  const provider = new StripeProvider({ mode: 'sandbox', secretKey: key, webhookSecret: secret })
  const store = new PaymentStore(db.sql, provider, priceIds, origin, () => new Date(), {
    webhookForwarded: true,
  })
  await store.syncPriceMappings()
  // Offers the run sells, including the membership, enabled only in this throwaway schema.
  await db.sql`update commercial_products set enabled=true where id = any(${[...priceIds.keys()]})`
  // The same background jobs production runs: inbox retries every 15 s and order reconciliation.
  const jobs = startPaymentJobs(store, {
    log: (event, fields) => console.error('job ' + event + ' ' + JSON.stringify(fields ?? {})),
  })
  const setup = await store.verifySetup()
  check(!setup.length, 'Sandbox setup problems: ' + setup.join('; '))
  const ownerKey = await db.repo.session()
  const owner = await db.repo.authenticate(ownerKey)
  let game = createGameServer({
    handleSignals: false,
    progression: db.service,
    payments: store,
    supportEmail: 'support@example.test',
    membershipAudience: 'everyone',
    paymentOwners: new Set([owner]),
  })
  await game.multiplayer.listen(port, '127.0.0.1')
  // The server listens without the public `/arena-net` prefix, which the edge proxy removes.
  const webhook = `http://127.0.0.1:${port}${webhookPath.replace(/^\/arena-net/, '')}`
  await startListener(webhook)
  const browser = await chromium.launch()
  const api = `http://127.0.0.1:${port}`

  async function buyer() {
    const k = await db.repo.session()
    const account = await db.repo.authenticate(k)
    await db.sql`insert into identities(account,email,google_sub) values(${account},${randomUUID() + '@example.test'},${randomUUID()})`
    await db.sql`update guest_sessions set authenticated_at=now() where account=${account}`
    return { key: k, account, cookie: 'mutant_guest=' + k }
  }
  async function context(b: { key: string }): Promise<BrowserContext> {
    const c = await browser.newContext({ viewport: { width: 1280, height: 900 } })
    await c.addCookies([{ name: 'mutant_guest', value: b.key, url: origin }])
    return c
  }
  async function checkout(b: { cookie: string }, offer: string, season?: string) {
    const r = await fetch(api + '/payments/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mutant-Request': '1', cookie: b.cookie },
      body: JSON.stringify({
        offer,
        quantity: 1,
        requestId: randomUUID(),
        ...(season ? { season } : {}),
      }),
    })
    const body = (await r.json()) as { order?: string; url?: string; error?: string }
    return { status: r.status, ...body }
  }
  const order = async (id: string) =>
    (await db.sql`select * from payment_orders where id=${id}`)[0] as Record<string, unknown>
  const crystals = async (account: string) =>
    Number((await db.sql`select crystals from profiles where id=${account}`)[0]!.crystals)
  const sessionOf = async (id: string) =>
    String(
      (
        await db.sql`select provider_session from payment_attempts where order_id=${id} order by created_at desc limit 1`
      )[0]!.provider_session,
    )

  /** Fills Stripe's hosted Checkout page with a test card and submits it. */
  async function pay(page: Page, card: string, capture?: string) {
    try {
      await fill(page, card, capture)
    } catch (e) {
      await page
        .screenshot({ path: resolve(shots, `failed-pay-${Date.now()}.png`) })
        .catch(() => {})
      throw e
    }
  }
  async function fill(page: Page, card: string, capture?: string) {
    await page.waitForURL(/checkout\.stripe\.com/, { timeout: 30_000 })
    // Checkout renders Stripe's Payment Element in an iframe; find the frame holding the form.
    const form = await until(
      async () => {
        for (const f of page.frames())
          if (
            await f
              .getByText('Card', { exact: true })
              .first()
              .isVisible()
              .catch(() => false)
          )
            return f
        return null
      },
      'the payment form',
      30_000,
    )
    const number = form.locator('#payment-numberInput')
    if (!(await number.isVisible().catch(() => false)))
      await form.getByText('Card', { exact: true }).first().click()
    await number.waitFor({ timeout: 15_000 })
    const email = form.locator('#linkAuthentication-emailInput')
    // A returning customer's email is already filled in and locked.
    if (await email.isEditable().catch(() => false))
      await email.fill(`sandbox+${randomUUID()}@example.com`)
    await number.fill(card)
    await form.locator('#payment-expiryInput').fill('12 / 34')
    await form.locator('#payment-cvcInput').fill('123')
    const name = form.locator('#payment-nameInput')
    if (await name.isVisible().catch(() => false)) await name.fill('Sandbox Tester')
    const country = form.locator('#payment-countryInput')
    if (await country.isVisible().catch(() => false)) await country.selectOption('US')
    const postal = form.locator('#payment-postalCodeInput')
    if (await postal.isVisible().catch(() => false)) await postal.fill('10001')
    // Link would save the test card and ask for a phone number: decline it.
    const link = form.locator('#payment-linkOptInInput')
    if (await link.isChecked().catch(() => false)) await link.uncheck({ force: true })
    if (capture) await page.screenshot({ path: resolve(shots, capture) })
    const submit = form.locator('[data-testid="payment-form-submit-button"]')
    if (await submit.isVisible().catch(() => false)) await submit.click()
    else
      await page
        .getByRole('button', { name: /^(Pay|Subscribe)/ })
        .first()
        .click()
  }
  /** Completes Stripe's test 3D Secure challenge. */
  async function authenticate(page: Page) {
    const end = Date.now() + 60_000
    while (Date.now() < end) {
      for (const frame of page.frames()) {
        const button = frame
          .locator('#test-source-authorize-3ds, button:has-text("Complete")')
          .first()
        if (
          (await button.isVisible().catch(() => false)) &&
          (await button.isEnabled().catch(() => false))
        ) {
          // Let the challenge finish rendering, then approve it as the cardholder would.
          await sleep(1500)
          await page.screenshot({ path: resolve(shots, 'sandbox-3ds-challenge.png') })
          await button.click().catch(() => {})
          await sleep(3000)
          if (!/checkout\.stripe\.com/.test(page.url())) return
        }
      }
      await sleep(500)
    }
    if (!/checkout\.stripe\.com/.test(page.url())) return
    await page.screenshot({ path: resolve(shots, 'failed-3ds.png') })
    throw Error('3D Secure challenge did not complete')
  }
  async function eventsFor(session: string, type: string) {
    const list = await stripe.events.list({ type, limit: 20 })
    return list.data.filter(
      (e: { data: { object: unknown } }) => (e.data.object as { id?: string }).id === session,
    )
  }
  async function resend(event: string) {
    await run(cli, ['events', 'resend', event, '--webhook-endpoint', ''], {
      env: { ...process.env, STRIPE_API_KEY: key },
    }).catch(async () => {
      // A CLI-forwarded event has no dashboard endpoint to resend to: replay its signed payload.
      const e = await stripe.events.retrieve(event)
      const payload = JSON.stringify(e)
      const header = stripe.webhooks.generateTestHeaderString({ payload, secret })
      const r = await fetch(webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Stripe-Signature': header },
        body: payload,
      })
      check(r.ok, 'replayed event refused: ' + r.status)
    })
  }

  const alice = await buyer()
  let firstOrder = ''

  await scenario('product selection and Stripe Checkout creation (shop UI)', async () => {
    const c = await context(alice)
    const page = await c.newPage()
    await page.goto(origin)
    await page.getByRole('button', { name: 'Shop', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Shop' })
    const pack = dialog
      .getByRole('region', { name: 'Crystal packs' })
      .getByRole('listitem')
      .filter({ hasText: '500 Crystals' })
      .first()
    await pack.getByRole('button', { name: 'Buy $4.99' }).click()
    await page.screenshot({ path: resolve(shots, 'sandbox-confirm.png') })
    await pack.getByRole('button', { name: 'Continue to secure checkout' }).click()
    await page.waitForURL(/checkout\.stripe\.com/, { timeout: 30_000 })
    const [row] =
      await db.sql`select id from payment_orders where account=${alice.account} order by created_at desc limit 1`
    firstOrder = String(row!.id)
    const session = await stripe.checkout.sessions.retrieve(await sessionOf(firstOrder), {
      expand: ['line_items'],
    })
    check(session.livemode === false, 'session is live')
    check(session.amount_subtotal === 499, 'subtotal ' + session.amount_subtotal)
    check(session.client_reference_id === firstOrder, 'reference mismatch')
    await page.screenshot({ path: resolve(shots, 'sandbox-hosted-checkout.png') })
    ;(globalThis as { alicePage?: Page }).alicePage = page
    return `order ${firstOrder.slice(0, 8)}, session ${session.id.slice(0, 14)}…, $4.99 test mode`
  })

  await scenario('successful test payment, webhook delivery and fulfillment', async () => {
    const page = (globalThis as { alicePage?: Page }).alicePage!
    const before = await crystals(alice.account)
    await pay(page, cards.success, 'sandbox-card-filled.png')
    await page.waitForURL(/[?&]purchase=.+&result=success/, { timeout: 60_000 })
    await until(async () => (await order(firstOrder)).status === 'fulfilled', 'fulfillment')
    const events =
      await db.sql`select type,outcome from payment_events where order_id=${firstOrder}`
    check(
      events.some((e) => e.type === 'checkout.session.completed'),
      'no completed webhook recorded',
    )
    await page
      .getByText(/added to your account|Purchase complete|delivered/i)
      .first()
      .waitFor({ timeout: 30_000 })
      .catch(() => {})
    await page.screenshot({ path: resolve(shots, 'sandbox-purchase-complete.png') })
    const after = await crystals(alice.account)
    check(after === before + 500, `crystals ${before} -> ${after}`)
    return `fulfilled; crystals ${before} -> ${after}; events: ${events.map((e) => `${e.type}=${e.outcome}`).join(', ')}`
  })

  await scenario('duplicate webhook delivery creates no extra currency', async () => {
    const before = await crystals(alice.account)
    const [e] = await eventsFor(await sessionOf(firstOrder), 'checkout.session.completed')
    check(e, 'completed event not found at Stripe')
    await resend(e.id)
    await sleep(3000)
    const ledger =
      await db.sql`select count(*)::int n from currency_ledger where account=${alice.account} and currency='crystals' and amount>0`
    const after = await crystals(alice.account)
    check(after === before, `crystals changed ${before} -> ${after}`)
    return `replayed ${e.id.slice(0, 12)}…; balance stayed ${after}; ${ledger[0]!.n} crystal credit entries`
  })

  await scenario('declined payment', async () => {
    const b = await buyer()
    const r = await checkout(b, 'crystals.pack-1200')
    check(r.status === 200 && r.url, 'checkout ' + r.status)
    const c = await context(b)
    const page = await c.newPage()
    await page.goto(r.url!, { waitUntil: 'domcontentloaded', timeout: 60_000 })
    await pay(page, cards.declined)
    await until(
      async () => {
        for (const f of page.frames())
          if (
            await f
              .getByText(/declined/i)
              .first()
              .isVisible()
              .catch(() => false)
          )
            return true
        return false
      },
      'the decline message',
      30_000,
    )
    await page.screenshot({ path: resolve(shots, 'sandbox-declined.png') })
    await sleep(2000)
    const o = await order(r.order!)
    check(o.status === 'open' && !o.paid_at, 'declined order status ' + o.status)
    check((await crystals(b.account)) === 0, 'crystals granted after decline')
    await c.close()
    return 'Stripe showed the decline; order stayed open and unpaid; nothing granted'
  })

  await scenario('3D Secure authentication challenge', async () => {
    const b = await buyer()
    const r = await checkout(b, 'crystals.pack-1200')
    check(r.url, 'no url')
    const c = await context(b)
    const page = await c.newPage()
    await page.goto(r.url!, { waitUntil: 'domcontentloaded', timeout: 60_000 })
    await pay(page, cards.authenticate)
    await authenticate(page)
    await page.waitForURL(/[?&]purchase=.+&result=success/, { timeout: 60_000 })
    await until(async () => (await order(r.order!)).status === 'fulfilled', 'fulfillment')
    check((await crystals(b.account)) === 1200, 'crystals')
    await c.close()
    return 'challenge completed; fulfilled with 1,200 crystals'
  })

  await scenario('cancelled checkout', async () => {
    const b = await buyer()
    const r = await checkout(b, 'bundle.starter')
    const c = await context(b)
    const page = await c.newPage()
    await page.goto(r.url!, { waitUntil: 'domcontentloaded', timeout: 60_000 })
    await page.waitForURL(/checkout\.stripe\.com/)
    const back = page.locator('a[href*="result=cancel"]').first()
    if (await back.isVisible().catch(() => false)) await back.click()
    else await page.goto(`${origin}/?purchase=${r.order}&result=cancel`)
    await page.waitForURL(/result=cancel/)
    await until(async () => ['expired'].includes(String((await order(r.order!)).status)), 'expiry')
    const s = await stripe.checkout.sessions.retrieve(await sessionOf(r.order!))
    check(s.status === 'expired', 'Stripe session ' + s.status)
    // The once-per-account bundle is free to buy again.
    const again = await checkout(b, 'bundle.starter')
    check(again.status === 200, 'repurchase after cancel ' + again.status)
    await c.close()
    return 'order and Stripe session expired; product available again'
  })

  await scenario('expired checkout (Stripe-side expiry via webhook)', async () => {
    const b = await buyer()
    const r = await checkout(b, 'crystals.pack-500')
    const session = await sessionOf(r.order!)
    await stripe.checkout.sessions.expire(session)
    await until(async () => (await order(r.order!)).status === 'expired', 'expired webhook')
    const [ev] =
      await db.sql`select outcome from payment_events where type='checkout.session.expired' and order_id=${r.order!}`
    return 'checkout.session.expired applied: ' + (ev?.outcome ?? 'recorded')
  })

  const bob = await buyer()
  await scenario('browser closed after payment (webhook alone fulfils)', async () => {
    const r = await checkout(bob, 'bundle.starter')
    const c = await context(bob)
    const page = await c.newPage()
    await page.goto(r.url!, { waitUntil: 'domcontentloaded', timeout: 60_000 })
    await pay(page, cards.success)
    // Close the browser as soon as Stripe accepts the payment, before the return page loads.
    await until(
      async () =>
        (await stripe.checkout.sessions.retrieve(await sessionOf(r.order!))).payment_status ===
        'paid',
      'Stripe payment',
      60_000,
    )
    await c.close()
    await until(async () => (await order(r.order!)).status === 'fulfilled', 'webhook fulfillment')
    const items = await db.sql`select item from inventory where account=${bob.account}`
    check(items.length > 0, 'no designs delivered')
    const again = await checkout(bob, 'bundle.starter')
    check(again.status === 409, 'one-time bundle could be bought again: ' + again.status)
    return `fulfilled without a return visit; ${items.length} designs owned; repurchase refused (409)`
  })

  await scenario('delayed webhook delivery and restart recovery', async () => {
    await stopListener()
    const r = await checkout(bob, 'crystals.pack-500')
    const c = await context(bob)
    const page = await c.newPage()
    await page.goto(r.url!, { waitUntil: 'domcontentloaded', timeout: 60_000 })
    await pay(page, cards.success)
    await until(
      async () =>
        (await stripe.checkout.sessions.retrieve(await sessionOf(r.order!))).payment_status ===
        'paid',
      'Stripe payment',
      60_000,
    )
    await c.close()
    // The game restarts while the payment's webhook is still undelivered.
    await game.multiplayer.gracefullyShutdown(false).catch(() => {})
    check((await order(r.order!)).status === 'open', 'order changed with no webhook and no server')
    game = createGameServer({
      handleSignals: false,
      progression: db.service,
      payments: store,
      supportEmail: 'support@example.test',
      membershipAudience: 'everyone',
      paymentOwners: new Set([owner]),
    })
    await game.multiplayer.listen(port, '127.0.0.1')
    // Recovery: the periodic comparison of open orders with Stripe finds the paid session.
    const recovered = await store.reconcileOrders({ olderThanMs: 0 })
    check(
      (await order(r.order!)).status === 'fulfilled',
      'not recovered: ' + JSON.stringify(recovered),
    )
    const before = await crystals(bob.account)
    // The webhook arrives late, after recovery. It must change nothing.
    await startListener(webhook)
    const [e] = await eventsFor(await sessionOf(r.order!), 'checkout.session.completed')
    check(e, 'event missing')
    await resend(e.id)
    await sleep(3000)
    check((await crystals(bob.account)) === before, 'late webhook granted again')
    return `recovered by reconciliation (${recovered.fulfilled} fulfilled); late event changed nothing`
  })

  await scenario('Battle Pass premium unlock', async () => {
    const [season] =
      await db.sql`select id from seasons where starts_at<=now() and ends_at>now() order by starts_at desc limit 1`
    check(season, 'no active season in the staging schema')
    const r = await checkout(alice, premiumPassOffer, String(season.id))
    check(r.url, 'checkout ' + r.status + ' ' + (r.error ?? ''))
    const c = await context(alice)
    const page = await c.newPage()
    await page.goto(r.url!, { waitUntil: 'domcontentloaded', timeout: 60_000 })
    await pay(page, cards.success)
    await page.waitForURL(/result=success/, { timeout: 60_000 })
    await until(async () => (await order(r.order!)).status === 'fulfilled', 'fulfillment')
    const grants =
      await db.sql`select product from entitlement_grants where account=${alice.account} and product like 'battle-pass.%'`
    check(grants.length === 1, 'premium entitlement count ' + grants.length)
    await c.close()
    return `premium entitlement ${grants[0]!.product} granted`
  })

  await scenario('purchase history', async () => {
    const r = await fetch(api + '/payments/orders', { headers: { cookie: alice.cookie } })
    const body = (await r.json()) as { orders: { status: string; offer: string }[] }
    check(body.orders.filter((o) => o.status === 'fulfilled').length >= 2, 'history incomplete')
    const c = await context(alice)
    const page = await c.newPage()
    await page.goto(origin)
    await page.getByRole('button', { name: 'Shop', exact: true }).click()
    const history = page.getByRole('button', { name: /Purchase history/ })
    if (await history.isVisible().catch(() => false)) {
      await history.click()
      await page.getByText('500 Crystals').first().waitFor({ timeout: 10_000 })
      await page.screenshot({ path: resolve(shots, 'sandbox-purchase-history.png') })
    }
    await c.close()
    return `${body.orders.length} orders listed: ${body.orders.map((o) => `${o.offer}=${o.status}`).join(', ')}`
  })

  const ops = new PaymentOperations(db.sql, store)
  await scenario('partial refund through Stripe', async () => {
    const b = await buyer()
    const r = await checkout(b, 'crystals.pack-1200')
    const c = await context(b)
    const page = await c.newPage()
    await page.goto(r.url!, { waitUntil: 'domcontentloaded', timeout: 60_000 })
    await pay(page, cards.success)
    await until(async () => (await order(r.order!)).status === 'fulfilled', 'fulfillment')
    await c.close()
    const o = await order(r.order!)
    const preview = await ops.previewRefund(owner, {
      order: r.order!,
      paymentIntent: String(o.payment_intent),
      amountMinor: 300,
      policy: 'accidental-purchase',
      reason: 'Sandbox partial refund test',
    })
    await ops.confirmRefund(owner, preview.request, preview.confirmation)
    const refund = await until(async () => {
      const [x] =
        await db.sql`select status,amount_minor from payment_refunds where order_id=${r.order!}`
      return x?.status === 'succeeded' ? x : null
    }, 'refund webhook')
    check((await crystals(b.account)) === 1200, 'partial refund took crystals back')
    ;(globalThis as { refundBuyer?: typeof b; refundOrder?: string }).refundBuyer = b
    ;(globalThis as { refundOrder?: string }).refundOrder = r.order!
    return `refunded ${refund.amount_minor} of 999 cents; crystals kept (1,200)`
  })

  await scenario('full refund reverses unspent crystals', async () => {
    const b = (globalThis as { refundBuyer?: { account: string } }).refundBuyer!
    const id = (globalThis as { refundOrder?: string }).refundOrder!
    const o = await order(id)
    const preview = await ops.previewRefund(owner, {
      order: id,
      paymentIntent: String(o.payment_intent),
      amountMinor: null,
      policy: 'accidental-purchase',
      reason: 'Sandbox full refund test',
    })
    check(preview.amountMinor === 699, 'remaining refundable ' + preview.amountMinor)
    await ops.confirmRefund(owner, preview.request, preview.confirmation)
    await until(async () => (await order(id)).status === 'refunded', 'full refund applied')
    const left = await crystals(b.account)
    check(left === 0, 'crystals left ' + left)
    return 'remaining 699 cents refunded; order refunded; 1,200 unspent crystals reversed'
  })

  await scenario('VIP membership lifecycle (subscribe, cancel at period end, end)', async () => {
    check(priceIds.has(vipOffer), 'membership Price not mapped')
    const b = await buyer()
    const r = await checkout(b, vipOffer)
    check(r.url, 'checkout ' + r.status + ' ' + (r.error ?? ''))
    const c = await context(b)
    const page = await c.newPage()
    await page.goto(r.url!, { waitUntil: 'domcontentloaded', timeout: 60_000 })
    await pay(page, cards.success)
    await page.waitForURL(/result=success/, { timeout: 60_000 })
    const period = await until(async () => {
      const [p] =
        await db.sql`select subscription,period_end from subscription_periods where order_id=${r.order!}`
      return p ?? null
    }, 'invoice.paid period')
    const cancel = await fetch(api + '/payments/membership/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mutant-Request': '1', cookie: b.cookie },
      body: JSON.stringify({ cancel: true }),
    })
    check(cancel.ok, 'cancel ' + cancel.status)
    await until(async () => {
      const [s] =
        await db.sql`select cancel_at_period_end from payment_subscriptions where subscription=${period.subscription}`
      return s?.cancel_at_period_end === true
    }, 'cancel_at_period_end webhook')
    await stripe.subscriptions.cancel(String(period.subscription))
    await until(async () => {
      const [s] =
        await db.sql`select status from payment_subscriptions where subscription=${period.subscription}`
      return s?.status === 'canceled'
    }, 'subscription.deleted webhook')
    await c.close()
    return `paid month to ${new Date(period.period_end as Date).toISOString().slice(0, 10)}; set to cancel; cancelled`
  })

  await scenario('financial integrity', async () => {
    const orphans =
      await db.sql`select o.id from payment_orders o where o.status in ('fulfilled','refunded')
      and o.subscription is null and not exists(select 1 from purchase_fulfillments f where f.order_id=o.id)`
    const unpaid =
      await db.sql`select id from payment_orders where status in ('fulfilled','refunded') and paid_at is null`
    const duplicates =
      await db.sql`select order_id from purchase_fulfillments where invoice is null group by order_id having count(*)>1`
    const ledger = await reconcile(db.sql)
    const compared = await store.reconcileOrders({ olderThanMs: 0, apply: false })
    check(!orphans.length && !unpaid.length && !duplicates.length, 'integrity rows found')
    const [paid] =
      await db.sql`select count(*)::int n from payment_orders where paid_at is not null`
    check(paid!.n > 0, 'no paid orders to check')
    check(!ledger.length, 'ledger mismatches: ' + ledger.length)
    const [n] =
      await db.sql`select count(*)::int n from payment_orders where status in ('fulfilled','refunded')`
    return `${n!.n} paid orders: each has a verified payment and one fulfillment; ledger reconciles; Stripe comparison ${JSON.stringify(compared)}`
  })

  await browser.close()
  jobs()
  await stopListener()
  await game.multiplayer.gracefullyShutdown(false).catch(() => {})
  await site.site.close()
  const [{ n: events }] = (await db.sql`select count(*)::int n from payment_events`) as unknown as [
    { n: number },
  ]
  await db.close()
  console.log(
    JSON.stringify(
      {
        at: new Date().toISOString(),
        stripeApi: Stripe.API_VERSION,
        offers: commercialOffers.filter((o) => priceIds.has(o.id)).map((o) => o.id),
        webhookEventsRecorded: events,
        cliForwardedOk: forwarded,
        results,
      },
      null,
      2,
    ),
  )
  process.exitCode = results.every((r) => r.ok) ? 0 : 1
}

main().catch(async (e: unknown) => {
  console.error(redact(e instanceof Error ? (e.stack ?? e.message) : String(e)))
  await stopListener()
  process.exitCode = 1
})
