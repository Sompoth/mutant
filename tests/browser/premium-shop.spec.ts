import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { expect, test, type Browser, type Page, type TestInfo } from '@playwright/test'
import { createGameServer } from '../../apps/server/src/server.js'
import { PaymentStore } from '../../apps/server/src/payments/orders.js'
import { StripeProvider } from '../../apps/server/src/payments/stripe-provider.js'
import { subscribedEvents, webhookPath } from '../../apps/server/src/payments/provider.js'
import { testDatabase } from '../../apps/server/test/database.js'
import {
  FakeStripe,
  fakePriceIds,
  fakeSecretKey,
  fakeWebhookSecret,
} from '../../apps/server/test/fake-stripe.js'
import { openArenaSite } from './arena-site.js'

/** Set PREMIUM_SCREENSHOTS to a directory to keep the review captures. */
async function capture(page: Page, name: string, info: TestInfo, fullPage = false) {
  const dir = process.env.PREMIUM_SCREENSHOTS
  if (dir) await mkdir(resolve(dir), { recursive: true })
  await page.screenshot({ path: dir ? resolve(dir, name) : info.outputPath(name), fullPage })
}
async function fits(page: Page) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true)
}
async function freePort() {
  const probe = createServer()
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r))
  const port = (probe.address() as { port: number }).port
  await new Promise<void>((r) => probe.close(() => r()))
  return port
}

/** Offers an operator would enable for the premium shop. VIP stays unmapped, as it is unreleased. */
const enabledOffers = [
  'crystals.pack-500',
  'crystals.pack-1200',
  'crystals.pack-2600',
  'bundle.starter',
  'bundle.legendary',
  'battle-pass.premium',
  'room.customization',
]

async function premiumServer(options: Partial<Parameters<typeof createGameServer>[0]> = {}) {
  const db = await testDatabase()
  const fake = await new FakeStripe().listen()
  const port = await freePort()
  const site = await openArenaSite('http://127.0.0.1:' + port, process.env.LOBBY_RELEASE_DIR)
  fake.registerWebhook(site.origin + webhookPath, subscribedEvents)
  const store = new PaymentStore(
    db.sql,
    new StripeProvider(
      { mode: 'sandbox', secretKey: fakeSecretKey, webhookSecret: fakeWebhookSecret },
      fake.client(),
    ),
    new Map(enabledOffers.map((id) => [id, fakePriceIds.get(id)!])),
    site.origin,
  )
  await store.syncPriceMappings()
  expect(await store.verifySetup()).toEqual([])
  const game = createGameServer({
    handleSignals: false,
    progression: db.service,
    payments: store,
    supportEmail: 'help@example.test',
    ...options,
  })
  await game.multiplayer.listen(port, '127.0.0.1')
  async function verified(email = randomUUID() + '@example.test') {
    const key = await db.repo.session()
    const account = await db.repo.authenticate(key)
    await db.sql`insert into identities(account,email,google_sub) values(${account},${email},${randomUUID()})`
    await db.sql`update guest_sessions set authenticated_at=now() where account=${account}`
    return { key, account }
  }
  return {
    db,
    fake,
    site,
    game,
    origin: site.origin,
    gameOrigin: 'http://127.0.0.1:' + port,
    verified,
    async close() {
      await site.site.close()
      await game.multiplayer.gracefullyShutdown(false).catch(() => {})
      await fake.close()
      await db.close()
    },
  }
}
type Premium = Awaited<ReturnType<typeof premiumServer>>

/** Stripe's hosted page pays at once and returns the browser, as a completed payment would. */
async function hostedCheckout(page: Page, premium: Premium) {
  const visited: string[] = []
  await page.context().route('https://checkout.stripe.com/**', async (route) => {
    const id = new URL(route.request().url()).pathname.split('/').pop()!
    visited.push(id)
    premium.fake.pay(id)
    await route.fulfill({
      status: 303,
      headers: { location: premium.fake.sessions.get(id)!.success_url },
    })
  })
  // Stripe's receipt pages.
  await page.context().route('https://pay.stripe.com/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<title>Stripe receipt</title><h1>Receipt</h1>',
    }),
  )
  return visited
}
async function openShop(page: Page) {
  await page.getByRole('button', { name: 'Shop', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Shop' })
  await expect(dialog.getByRole('region', { name: 'Premium offers' })).toBeVisible()
  return dialog
}
async function signedInPage(browser: Browser, premium: Premium, key: string, isMobile: boolean) {
  const context = await browser.newContext(
    isMobile
      ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
      : { viewport: { width: 1440, height: 900 } },
  )
  await context.addCookies([{ name: 'mutant_guest', value: key, url: premium.origin }])
  return context
}

test('premium shop: sections, previews, sign-in, purchase, delivery and history for two accounts', async ({
  page,
  browser,
  isMobile,
}, info) => {
  test.setTimeout(180_000)
  const premium = await premiumServer()
  const size = isMobile ? 'mobile' : 'desktop'
  try {
    // A first-time visitor (an unverified guest) browses the premium shop.
    await page.goto(premium.origin)
    let dialog = await openShop(page)
    const offers = dialog.getByRole('region', { name: 'Premium offers' })
    for (const section of [
      'Crystal packs',
      'Starter bundle',
      'Legendary cosmetic bundles',
      'Premium Battle Pass',
      'VIP membership',
    ])
      await expect(offers.getByRole('region', { name: section })).toBeVisible()
    // Private room customization is unreleased: hidden even though a Stripe price is mapped.
    await expect(offers.getByRole('region', { name: 'Private room customization' })).toHaveCount(0)
    await expect(
      dialog
        .getByRole('navigation', { name: 'Shop sections' })
        .getByRole('button', { name: 'Rooms' }),
    ).toHaveCount(0)
    await expect(dialog.getByText('Private Room Customization')).toHaveCount(0)
    await expect(dialog.getByRole('region', { name: 'Featured offers' })).toBeVisible()
    await expect(dialog.getByText(/Cosmetic only: no design or purchase changes/)).toBeVisible()
    const wallet = dialog.getByLabel('Currency balances')
    await expect(wallet.getByText('Earned', { exact: true })).toBeVisible()
    await expect(wallet.getByText('Premium', { exact: true })).toBeVisible()
    // Server prices, labelled as real money; no invented discounts, scarcity or countdowns.
    const pack = offers
      .getByRole('region', { name: 'Crystal packs' })
      .getByRole('listitem')
      .filter({ hasText: '500 Crystals' })
      .first()
    await expect(pack).toContainText('Real money')
    await expect(pack).toContainText('$4.99')
    await expect(
      dialog.getByText(/% off|\bwas \$|\bonly \d+ left|\bsale\b|\bends in\b|\bhurry\b/i),
    ).toHaveCount(0)
    // The unreleased membership is listed at its server price but cannot be bought.
    const vip = offers.getByRole('region', { name: 'VIP membership' }).getByRole('listitem')
    await expect(vip).toContainText('Not yet available')
    await expect(vip.getByRole('button', { name: /^Buy / })).toHaveCount(0)
    // Jump links reach each section.
    await dialog
      .getByRole('navigation', { name: 'Shop sections' })
      .getByRole('button', { name: 'Bundles' })
      .click()
    const legendary = offers
      .getByRole('region', { name: 'Legendary cosmetic bundles' })
      .getByRole('listitem')
      .first()
    await expect(legendary).toBeInViewport()
    await expect(legendary).toContainText('Quasar Heart')
    await expect(legendary).toContainText('Legendary')
    await fits(page)
    await capture(page, `premium-sections-${size}.png`, info)

    // Previewing a bundle dresses the large organism in every design it contains.
    await legendary.getByRole('button', { name: 'Preview on organism' }).click()
    const bundle = dialog.getByRole('region', { name: 'Bundle preview' })
    await expect(bundle.getByRole('heading', { name: 'Legendary Cosmetic Bundle' })).toBeVisible()
    await expect(bundle).toContainText('Void Collapse')
    await expect(dialog.getByRole('img', { name: /preview/ })).toBeVisible()
    await expect(legendary.getByRole('button', { name: 'Previewing' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await dialog.getByRole('img', { name: /preview/ }).scrollIntoViewIfNeeded()
    await capture(page, `premium-bundle-preview-${size}.png`, info)

    // A guest is asked to sign in, and nothing is sent to Stripe.
    await bundle.getByRole('button', { name: 'Buy $14.99' }).click()
    const gate = bundle.getByRole('group', { name: 'Sign in to purchase' })
    await expect(gate.getByRole('button', { name: 'Sign in to buy' })).toBeFocused()
    await capture(page, `premium-sign-in-${size}.png`, info)
    await gate.getByRole('button', { name: 'Sign in to buy' }).click()
    await expect(page.getByRole('dialog', { name: 'Field network' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Guest account' })).toBeVisible()
    expect(premium.fake.creates).toHaveLength(0)

    // Player A, signed in, buys the starter bundle from the featured offers.
    const alice = await premium.verified()
    const aliceContext = await signedInPage(browser, premium, alice.key, isMobile)
    const a = await aliceContext.newPage()
    const visited = await hostedCheckout(a, premium)
    await a.goto(premium.origin)
    await expect(a.getByLabel(/^Premium crystals: /)).toHaveAttribute(
      'aria-label',
      'Premium crystals: 0',
    )
    dialog = await openShop(a)
    const featured = dialog.getByRole('region', { name: 'Featured offers' })
    const starter = featured.getByRole('listitem').filter({ hasText: 'Starter Bundle' })
    await starter.getByRole('button', { name: 'Buy $1.99' }).click()
    const confirm = starter.getByRole('group', { name: 'Confirm purchase' })
    await expect(confirm).toContainText('Nothing is added until the payment is confirmed.')
    await capture(a, `premium-confirm-${size}.png`, info)
    await confirm.getByRole('button', { name: 'Continue to secure checkout' }).click()
    await a.waitForURL(/[?&]purchase=.+&result=success/)
    let status = a.getByRole('dialog', { name: 'Purchase status' })
    await expect(status.getByRole('heading', { name: 'Purchase complete' })).toBeVisible({
      timeout: 15_000,
    })
    const added = status.getByLabel('Added to your account')
    await expect(added).toContainText('+60 crystals')
    await expect(added).toContainText('Reef Lattice')
    // The wallet refreshes from the server once delivery is confirmed.
    await expect(a.getByLabel(/^Premium crystals: /)).toHaveAttribute(
      'aria-label',
      'Premium crystals: 60',
    )
    await fits(a)
    await capture(a, `premium-delivered-${size}.png`, info)
    expect(visited.every((id) => id.startsWith('cs_test_'))).toBe(true)

    // Purchase history from the status screen, with a Stripe receipt.
    await status.getByRole('button', { name: 'Purchase history' }).click()
    let history = a.getByRole('dialog', { name: 'Purchase history' })
    let record = history.getByRole('listitem').filter({ hasText: 'Starter Bundle' })
    await expect(record).toContainText('$1.99')
    await expect(record).toContainText('Paid')
    await expect(record).toContainText('Delivered')
    await expect(history.getByText('Test mode', { exact: true })).toBeVisible()
    const popup = a.waitForEvent('popup')
    await record.getByRole('button', { name: 'Receipt' }).click()
    const receipt = await popup
    await receipt.waitForURL(/^https:\/\/pay\.stripe\.com\/receipts\//)
    await receipt.close()
    await expect(record.getByRole('link', { name: 'Get help' })).toHaveAttribute(
      'href',
      /^mailto:help@example\.test\?subject=MUTANT\.IO%20purchase%20[0-9A-F]{8}/,
    )

    // A second purchase is refunded by the operator in Stripe; history shows it.
    await history.getByRole('button', { name: 'Close dialog' }).click()
    dialog = await openShop(a)
    const packA = dialog
      .getByRole('region', { name: 'Crystal packs' })
      .getByRole('listitem')
      .filter({ hasText: '500 Crystals' })
      .first()
    await packA.getByRole('button', { name: 'Buy $4.99' }).click()
    await packA.getByRole('button', { name: 'Continue to secure checkout' }).click()
    await a.waitForURL(/[?&]purchase=.+&result=success/)
    status = a.getByRole('dialog', { name: 'Purchase status' })
    await expect(status.getByRole('heading', { name: 'Purchase complete' })).toBeVisible({
      timeout: 15_000,
    })
    await expect(a.getByLabel(/^Premium crystals: /)).toHaveAttribute(
      'aria-label',
      'Premium crystals: 560',
    )
    const paid = premium.fake.sessions.get(visited.at(-1)!)!
    const refund = premium.fake.event('refund.created', {
      id: 're_' + randomUUID().replace(/-/g, ''),
      object: 'refund',
      amount: 499,
      currency: 'usd',
      payment_intent: paid.payment_intent,
      status: 'succeeded',
      reason: 'requested_by_customer',
    })
    const delivered = await fetch(premium.gameOrigin + '/payments/stripe/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': refund.signature },
      body: refund.payload,
    })
    expect(delivered.status).toBe(200)
    await status.getByRole('button', { name: 'Purchase history' }).click()
    history = a.getByRole('dialog', { name: 'Purchase history' })
    record = history.getByRole('listitem').filter({ hasText: '500 Crystals' })
    await expect(record).toContainText('Refunded')
    await expect(record).toContainText('Removed after refund')
    await expect(history.getByRole('listitem')).toHaveCount(2)
    await fits(a)
    await capture(a, `premium-history-${size}.png`, info)

    // Player B, independently signed in, sees none of A's purchases and cannot read A's order.
    const bob = await premium.verified()
    const bobContext = await signedInPage(browser, premium, bob.key, isMobile)
    const b = await bobContext.newPage()
    await b.goto(premium.origin)
    // Through the account page: Field network → Account → Purchase history.
    await b.getByRole('button', { name: 'My account' }).click()
    const field = b.getByRole('dialog', { name: 'Field network' })
    await field.getByRole('button', { name: 'Purchase history' }).click()
    const bobHistory = b.getByRole('dialog', { name: 'Purchase history' })
    await expect(bobHistory.getByText('No purchases yet.')).toBeVisible()
    const order = new URL(a.url()).searchParams.get('purchase') ?? paid.client_reference_id
    const peek = await b.evaluate(
      async (id) => (await fetch('/arena-net/payments/orders/' + id)).status,
      order,
    )
    expect(peek).toBe(404)
    const receiptPeek = await b.evaluate(
      async (id) => (await fetch('/arena-net/payments/orders/' + id + '/receipt')).status,
      order,
    )
    expect(receiptPeek).toBe(404)

    // Tablet: the shop at a medium width.
    if (!isMobile) {
      await a.setViewportSize({ width: 820, height: 1180 })
      await a.goto(premium.origin)
      dialog = await openShop(a)
      await fits(a)
      await capture(a, 'premium-shop-tablet.png', info)
    }
    await aliceContext.close()
    await bobContext.close()
  } finally {
    await premium.close()
  }
})

test('a sandbox limited to testers stays hidden from ordinary players', async ({
  page,
  browser,
  isMobile,
}, info) => {
  test.setTimeout(90_000)
  const adminEmail = randomUUID() + '@example.test'
  const premium = await premiumServer({
    paymentAudience: 'testers',
    adminEmails: new Set([adminEmail]),
  })
  try {
    const player = await premium.verified()
    await page
      .context()
      .addCookies([{ name: 'mutant_guest', value: player.key, url: premium.origin }])
    await page.goto(premium.origin)
    const dialog = await openShop(page)
    const offers = dialog.getByRole('region', { name: 'Premium offers' })
    await expect(offers.getByText('No real-money purchase is available yet.')).toBeVisible()
    await expect(offers.getByText('Test mode', { exact: true })).toHaveCount(0)
    await expect(offers.getByRole('button', { name: /^Buy / })).toHaveCount(0)
    await capture(page, `premium-sandbox-hidden-${isMobile ? 'mobile' : 'desktop'}.png`, info)

    const tester = await premium.verified(adminEmail)
    const context = await signedInPage(browser, premium, tester.key, isMobile)
    const t = await context.newPage()
    await t.goto(premium.origin)
    const testerOffers = (await openShop(t)).getByRole('region', { name: 'Premium offers' })
    await expect(testerOffers.getByText('Test mode', { exact: true })).toBeVisible()
    await expect(testerOffers.getByRole('button', { name: 'Buy $4.99' }).first()).toBeVisible()
    await context.close()
  } finally {
    await premium.close()
  }
})
