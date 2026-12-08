import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { expect, type Browser, type Page, type TestInfo } from '@playwright/test'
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

/**
 * Shared by the premium browser specs: a game server with payments against the local Stripe
 * stand-in, served through the release site, plus capture and checkout helpers.
 */
/** Set PREMIUM_SCREENSHOTS to a directory to keep the review captures. */
export async function capture(page: Page, name: string, info: TestInfo, fullPage = false) {
  const dir = process.env.PREMIUM_SCREENSHOTS
  if (dir) await mkdir(resolve(dir), { recursive: true })
  await page.screenshot({ path: dir ? resolve(dir, name) : info.outputPath(name), fullPage })
}
export async function fits(page: Page) {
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

/** Offers an operator would enable for the premium shop. VIP stays unmapped unless a test maps it. */
export const enabledOffers = [
  'crystals.pack-500',
  'crystals.pack-1200',
  'crystals.pack-2600',
  'bundle.starter',
  'bundle.legendary',
  'battle-pass.premium',
  'room.customization',
]

export async function premiumServer(
  options: Partial<Parameters<typeof createGameServer>[0]> = {},
  offers: readonly string[] = enabledOffers,
) {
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
    new Map(offers.map((id) => [id, fakePriceIds.get(id)!])),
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
export type Premium = Awaited<ReturnType<typeof premiumServer>>

/** Stripe's hosted page pays at once and returns the browser, as a completed payment would. */
export async function hostedCheckout(page: Page, premium: Premium) {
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
export async function openShop(page: Page) {
  await page.getByRole('button', { name: 'Shop', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Shop' })
  await expect(dialog.getByRole('region', { name: 'Premium offers' })).toBeVisible()
  return dialog
}
export async function signedInPage(
  browser: Browser,
  premium: Premium,
  key: string,
  isMobile: boolean,
) {
  const context = await browser.newContext(
    isMobile
      ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
      : { viewport: { width: 1440, height: 900 } },
  )
  await context.addCookies([{ name: 'mutant_guest', value: key, url: premium.origin }])
  return context
}
