import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { productsById } from '@mutant-io/game-config'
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

/** Set CHECKOUT_SCREENSHOTS to a directory to keep the review captures. */
async function capture(page: Page, name: string, info: TestInfo) {
  const dir = process.env.CHECKOUT_SCREENSHOTS
  if (dir) await mkdir(resolve(dir), { recursive: true })
  await page.screenshot({ path: dir ? resolve(dir, name) : info.outputPath(name) })
}
async function fits(page: Page) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true)
}
/** A port for the game server, chosen first so the site origin can be the payment return origin. */
async function freePort() {
  const probe = createServer()
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r))
  const port = (probe.address() as { port: number }).port
  await new Promise<void>((r) => probe.close(() => r()))
  return port
}

/**
 * Hosted Checkout from the shop through Stripe's return addresses. The Stripe API is a local stand-in
 * driven by the real SDK, and the hosted page at checkout.stripe.com is intercepted: the browser is
 * sent back to the game exactly as Stripe would after a payment or a cancellation.
 */
test('buys through hosted Checkout with confirmation, cancellation, pending and failure states', async ({
  page,
  isMobile,
}, info) => {
  test.setTimeout(120_000)
  const db = await testDatabase()
  const fake = await new FakeStripe().listen()
  const port = await freePort()
  let game: ReturnType<typeof createGameServer> | undefined
  let site: Awaited<ReturnType<typeof openArenaSite>> | undefined
  try {
    site = await openArenaSite('http://127.0.0.1:' + port, process.env.LOBBY_RELEASE_DIR)
    const { origin } = site
    fake.registerWebhook(origin + webhookPath, subscribedEvents)
    const enabled = new Map(
      ['crystals.pack-500', 'bundle.starter', 'battle-pass.premium'].map((id) => [
        id,
        fakePriceIds.get(id)!,
      ]),
    )
    const provider = new StripeProvider(
      { mode: 'sandbox', secretKey: fakeSecretKey, webhookSecret: fakeWebhookSecret },
      fake.client(),
    )
    const store = new PaymentStore(db.sql, provider, enabled, origin)
    await store.syncPriceMappings()
    expect(await store.verifySetup()).toEqual([])
    game = createGameServer({ handleSignals: false, progression: db.service, payments: store })
    await game.multiplayer.listen(port, '127.0.0.1')

    // The hosted page: each visit is answered as the player's choice on Stripe's side.
    let choice: 'pay' | 'cancel' | 'return-unpaid' = 'cancel'
    const visited: string[] = []
    await page.context().route('https://checkout.stripe.com/**', async (route) => {
      const id = new URL(route.request().url()).pathname.split('/').pop()!
      visited.push(id)
      const session = fake.sessions.get(id)!
      if (choice === 'pay') fake.pay(id)
      const back = choice === 'cancel' ? session.cancel_url : session.success_url
      await route.fulfill({ status: 303, headers: { location: back } })
    })

    // A guest account cannot start a checkout: it is asked to sign in instead.
    const guestKey = await db.repo.session()
    await db.repo.authenticate(guestKey)
    await page.context().addCookies([{ name: 'mutant_guest', value: guestKey, url: origin }])
    await page.goto(origin)
    await page.getByRole('button', { name: 'Shop', exact: true }).click()
    let dialog = page.getByRole('dialog', { name: 'Shop' })
    let offers = dialog.getByRole('region', { name: 'Premium offers' })
    await expect(offers.getByText('Test mode', { exact: true })).toBeVisible()
    await expect(offers.getByText(/never sees your card details/)).toBeVisible()
    // Offers that cannot be bought are not listed.
    await expect(offers.getByRole('listitem').filter({ hasText: '7,000 Crystals' })).toHaveCount(0)
    await expect(offers.getByText('Not yet available')).toHaveCount(0)
    const pack = offers.getByRole('listitem').filter({ hasText: '500 Crystals' }).first()
    await pack.getByRole('button', { name: 'Buy $4.99' }).click()
    await expect(pack.getByRole('group', { name: 'Sign in to purchase' })).toBeVisible()
    await expect(pack.getByRole('button', { name: 'Continue to secure checkout' })).toHaveCount(0)
    await pack.getByRole('button', { name: 'Cancel' }).click()
    expect(fake.creates).toHaveLength(0)

    // A verified, signed-in account.
    const key = await db.repo.session()
    const account = await db.repo.authenticate(key)
    await db.sql`insert into identities(account,email,google_sub) values(${account},${randomUUID() + '@example.test'},${randomUUID()})`
    await db.sql`update guest_sessions set authenticated_at=now() where account=${account}`
    await page.context().addCookies([{ name: 'mutant_guest', value: key, url: origin }])
    await page.goto(origin)
    await page.getByRole('button', { name: 'Shop', exact: true }).click()
    dialog = page.getByRole('dialog', { name: 'Shop' })
    offers = dialog.getByRole('region', { name: 'Premium offers' })

    // Confirmation names the item and price. Cancel returns to the list without contacting Stripe.
    const card = offers.getByRole('listitem').filter({ hasText: '500 Crystals' }).first()
    await card.getByRole('button', { name: 'Buy $4.99' }).click()
    const confirm = card.getByRole('group', { name: 'Confirm purchase' })
    await expect(confirm).toContainText('Buy 500 Crystals? $4.99 once.')
    await expect(confirm.getByRole('button', { name: 'Continue to secure checkout' })).toBeFocused()
    await offers.scrollIntoViewIfNeeded()
    await fits(page)
    await capture(page, `checkout-confirm-${isMobile ? 'mobile' : 'desktop'}.png`, info)
    await confirm.getByRole('button', { name: 'Cancel' }).click()
    await expect(confirm).toHaveCount(0)

    // Loading state, then the secure redirect. The player cancels on Stripe's page.
    fake.createDelayMs = 900
    await card.getByRole('button', { name: 'Buy $4.99' }).click()
    const proceed = card.getByRole('button', { name: 'Continue to secure checkout' })
    await proceed.click()
    const opening = card.getByRole('button', { name: 'Opening checkout…' })
    await expect(opening).toBeDisabled()
    await expect(offers.getByText('Opening secure checkout…')).toBeVisible()
    // Impatient clicks on the busy button send nothing more.
    await opening.dispatchEvent('click')
    await opening.dispatchEvent('click')
    await capture(page, `checkout-loading-${isMobile ? 'mobile' : 'desktop'}.png`, info)
    await page.waitForURL(/[?&]purchase=.+&result=cancel/)
    // Repeated clicks while opening sent a single checkout.
    expect(fake.creates).toHaveLength(1)
    fake.createDelayMs = 0
    let status = page.getByRole('dialog', { name: 'Purchase status' })
    await expect(status.getByRole('heading', { name: 'Checkout cancelled' })).toBeVisible()
    await expect(status).toContainText('No payment was taken.')
    await expect(status).toContainText('500 Crystals')
    expect(fake.sessions.get(visited[0]!)!.status).toBe('expired')
    await fits(page)
    await capture(page, `checkout-cancelled-${isMobile ? 'mobile' : 'desktop'}.png`, info)

    // Back to the shop; the return parameters leave the address bar.
    await status.getByRole('button', { name: 'Try again in the shop' }).click()
    dialog = page.getByRole('dialog', { name: 'Shop' })
    await expect(dialog).toBeVisible()
    expect(new URL(page.url()).searchParams.has('purchase')).toBe(false)

    // Stripe sends the player back before confirming. The screen waits for the server.
    choice = 'return-unpaid'
    offers = dialog.getByRole('region', { name: 'Premium offers' })
    const starter = offers.getByRole('listitem').filter({ hasText: 'Starter Bundle' })
    await starter.getByRole('button', { name: 'Buy $1.99' }).click()
    await starter.getByRole('button', { name: 'Continue to secure checkout' }).click()
    await page.waitForURL(/[?&]purchase=.+&result=success/)
    status = page.getByRole('dialog', { name: 'Purchase status' })
    await expect(status.getByRole('heading', { name: 'Confirming your payment…' })).toBeVisible()
    const order = new URL(page.url()).searchParams.get('purchase')!
    const [pending] = await db.sql`select status from payment_orders where id=${order}`
    expect(pending!.status).toBe('open')
    await fits(page)
    await capture(page, `checkout-pending-${isMobile ? 'mobile' : 'desktop'}.png`, info)
    // Stripe confirms; the status screen picks it up from the server.
    fake.pay(visited.at(-1)!)
    await expect(status.getByRole('heading', { name: 'Purchase complete' })).toBeVisible({
      timeout: 15_000,
    })
    await expect(status).toContainText('Starter Bundle is on your account.')
    await capture(page, `checkout-complete-${isMobile ? 'mobile' : 'desktop'}.png`, info)
    // Reloading the return address cannot grant again.
    await page.reload()
    await expect(
      page
        .getByRole('dialog', { name: 'Purchase status' })
        .getByRole('heading', { name: 'Purchase complete' }),
    ).toBeVisible()
    const grants =
      await db.sql`select count(*)::int n from purchase_fulfillments f join payment_orders o on o.id=f.order_id where o.account=${account}`
    expect(grants[0]!.n).toBe(1)

    // The shop now lists the starter bundle as owned instead of for sale.
    choice = 'pay'
    await page
      .getByRole('dialog', { name: 'Purchase status' })
      .getByRole('button', { name: 'Return to shop' })
      .click()
    dialog = page.getByRole('dialog', { name: 'Shop' })
    offers = dialog.getByRole('region', { name: 'Premium offers' })
    const owned = offers.getByRole('listitem').filter({ hasText: 'Starter Bundle' })
    await expect(owned.getByText('Owned', { exact: true })).toBeVisible()
    await expect(owned.getByRole('button', { name: /^Buy / })).toHaveCount(0)

    // Stripe is unreachable: the player is told nothing was charged and stays in the shop.
    fake.failCreates = true
    const retry = offers.getByRole('listitem').filter({ hasText: '500 Crystals' }).first()
    await retry.getByRole('button', { name: 'Buy $4.99' }).click()
    await retry.getByRole('button', { name: 'Continue to secure checkout' }).click()
    await expect(offers.getByRole('alert')).toHaveText(
      'Checkout is unavailable. No payment was taken.',
    )
    await capture(page, `checkout-failed-${isMobile ? 'mobile' : 'desktop'}.png`, info)
    fake.failCreates = false

    // Paid in one go: the crystals arrive and the wallet shows them.
    await retry.getByRole('button', { name: 'Buy $4.99' }).click()
    await retry.getByRole('button', { name: 'Continue to secure checkout' }).click()
    await page.waitForURL(/[?&]purchase=.+&result=success/)
    status = page.getByRole('dialog', { name: 'Purchase status' })
    await expect(status.getByRole('heading', { name: 'Purchase complete' })).toBeVisible({
      timeout: 15_000,
    })
    await status.getByRole('button', { name: 'Close', exact: true }).click()
    // The starter bundle bought above includes crystals too.
    const starterCrystals = productsById.get('bundle.starter')!.grant.crystals ?? 0
    await expect(page.getByLabel(/^Premium crystals: /)).toHaveAttribute(
      'aria-label',
      'Premium crystals: ' + (starterCrystals + 500),
    )
    // Only Stripe's hosted page was ever visited for payment.
    expect(visited.every((id) => id.startsWith('cs_test_'))).toBe(true)
  } finally {
    if (site) await site.site.close()
    if (game) await game.multiplayer.gracefullyShutdown(false).catch(() => {})
    await fake.close()
    await db.close()
  }
})

test('shows a private order as not found and keeps the status screen reachable by keyboard', async ({
  page,
}) => {
  test.setTimeout(60_000)
  const db = await testDatabase()
  const fake = await new FakeStripe().listen()
  const port = await freePort()
  let game: ReturnType<typeof createGameServer> | undefined
  let site: Awaited<ReturnType<typeof openArenaSite>> | undefined
  try {
    site = await openArenaSite('http://127.0.0.1:' + port, process.env.LOBBY_RELEASE_DIR)
    fake.registerWebhook(site.origin + webhookPath, subscribedEvents)
    const store = new PaymentStore(
      db.sql,
      new StripeProvider(
        { mode: 'sandbox', secretKey: fakeSecretKey, webhookSecret: fakeWebhookSecret },
        fake.client(),
      ),
      new Map([['crystals.pack-500', fakePriceIds.get('crystals.pack-500')!]]),
      site.origin,
    )
    await store.syncPriceMappings()
    await store.verifySetup()
    game = createGameServer({ handleSignals: false, progression: db.service, payments: store })
    await game.multiplayer.listen(port, '127.0.0.1')
    // Another player's order, opened by a different verified account.
    const owner = await db.repo.authenticate(await db.repo.session())
    await db.sql`insert into identities(account,email,google_sub) values(${owner},${randomUUID() + '@example.test'},${randomUUID()})`
    const { order } = await store.checkout(owner, 'crystals.pack-500', null)
    const key = await db.repo.session()
    const viewer = await db.repo.authenticate(key)
    await db.sql`insert into identities(account,email,google_sub) values(${viewer},${randomUUID() + '@example.test'},${randomUUID()})`
    await db.sql`update guest_sessions set authenticated_at=now() where account=${viewer}`
    await page.context().addCookies([{ name: 'mutant_guest', value: key, url: site.origin }])
    await page.goto(site.origin + '/?purchase=' + order + '&result=success')
    const status = page.getByRole('dialog', { name: 'Purchase status' })
    await expect(status.getByRole('alert')).toHaveText(
      'This purchase was not found on the signed-in account.',
    )
    // Keyboard: Escape closes the screen and clears the address.
    await page.keyboard.press('Escape')
    await expect(status).toHaveCount(0)
    expect(new URL(page.url()).searchParams.has('purchase')).toBe(false)
  } finally {
    if (site) await site.site.close()
    if (game) await game.multiplayer.gracefullyShutdown(false).catch(() => {})
    await fake.close()
    await db.close()
  }
})
