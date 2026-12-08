import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import {
  capture,
  fits,
  hostedCheckout,
  openShop,
  premiumServer,
  signedInPage,
} from './premium-harness.js'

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
    await expect(
      dialog.getByText(/Designs are cosmetic\. Real-money purchases raise your/),
    ).toBeVisible()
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
    // The membership has no Stripe price here, so it is not listed at all.
    await expect(offers.getByRole('region', { name: 'VIP membership' })).toHaveCount(0)
    await expect(offers.getByText('Not yet available')).toHaveCount(0)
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
    await expect(record).toContainText('Access ended after refund')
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
