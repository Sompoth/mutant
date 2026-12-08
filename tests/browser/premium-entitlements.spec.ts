import { expect, test, type Page } from '@playwright/test'
import {
  capture,
  enabledOffers,
  fits,
  hostedCheckout,
  openShop,
  premiumServer,
  signedInPage,
  type Premium,
} from './premium-harness.js'

/** Signs and delivers one Stripe event straight to the game server's webhook. */
async function deliver(premium: Premium, type: string, object: object) {
  const { payload, signature } = premium.fake.event(type, object)
  const r = await fetch(premium.gameOrigin + '/payments/stripe/webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Stripe-Signature': signature },
    body: payload,
  })
  expect(r.status, payload).toBe(200)
  return ((await r.json()) as { outcome: string }).outcome
}
const membershipDialog = (page: Page) => page.getByRole('dialog', { name: 'VIP membership' })

test('VIP membership: terms before purchase, activation from a verified invoice, cancellation and billing', async ({
  browser,
  isMobile,
}, info) => {
  test.setTimeout(180_000)
  const premium = await premiumServer({ membershipAudience: 'everyone' }, [
    ...enabledOffers,
    'membership.vip',
  ])
  const size = isMobile ? 'mobile' : 'desktop'
  try {
    await premium.db.sql`update commercial_products set enabled=true where id='membership.vip'`
    const player = await premium.verified()
    const context = await signedInPage(browser, premium, player.key, isMobile)
    const page = await context.newPage()
    await hostedCheckout(page, premium)
    await context.route('https://billing.stripe.com/**', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<title>Stripe billing</title><h1>Billing portal</h1>',
      }),
    )
    await page.goto(premium.origin)

    // The shop lists the membership with its renewal terms and links to the membership page.
    const shop = await openShop(page)
    const vip = shop
      .getByRole('region', { name: 'VIP membership' })
      .getByRole('listitem')
      .filter({ hasText: 'VIP Membership' })
    await expect(vip).toContainText('$4.99')
    await expect(vip).toContainText('Billed monthly')
    await vip.getByRole('button', { name: 'Membership details' }).click()
    let dialog = membershipDialog(page)
    await expect(dialog.getByRole('region', { name: 'Billing terms' })).toContainText(
      'automatically every month until you cancel',
    )
    await expect(dialog.getByText('You are not a member.')).toBeVisible()
    await expect(dialog.getByRole('region', { name: 'Benefits' })).toContainText('Yours to keep')
    await fits(page)
    await capture(page, `vip-terms-${size}.png`, info, true)

    // Subscribing confirms price, interval, renewal and cancellation before leaving for Stripe.
    await dialog.getByRole('button', { name: 'Subscribe $4.99/month' }).click()
    const confirm = dialog.getByRole('group', { name: 'Confirm purchase' })
    await expect(confirm).toContainText('$4.99 per month')
    await expect(confirm).toContainText('until you cancel')
    await expect(confirm).toContainText('Payments count toward your Endless priority level.')
    await capture(page, `vip-confirm-${size}.png`, info)
    await confirm.getByRole('button', { name: 'Subscribe on secure checkout' }).click()
    await page.waitForURL(/[?&]purchase=.+&result=success/)
    const order = new URL(page.url()).searchParams.get('purchase')!

    // The redirect alone grants nothing. Stripe's paid invoice does.
    const sub = [...premium.fake.subscriptions.values()].find((s) => s.metadata.order === order)!
    const invoice = [...premium.fake.invoices.values()].find((i) => i.subscription === sub.id)!
    const status = page.getByRole('dialog', { name: 'Purchase status' })
    await expect(status).toBeVisible()
    const session = [...premium.fake.sessions.values()].find(
      (s) => s.client_reference_id === order,
    )!
    expect(['subscription-started', 'ignored']).toContain(
      await deliver(premium, 'checkout.session.completed', session),
    )
    expect(await deliver(premium, 'invoice.paid', premium.fake.invoiceObject(invoice.id))).toBe(
      'fulfilled',
    )
    await deliver(premium, 'customer.subscription.updated', premium.fake.subscriptionObject(sub.id))
    await expect(status.getByRole('heading', { name: 'Purchase complete' })).toBeVisible({
      timeout: 20_000,
    })

    // The membership page, as Stripe's portal would return to it.
    await page.goto(premium.origin + '/?membership=1')
    dialog = membershipDialog(page)
    await expect(dialog.getByText(/^Active\. Renews on /)).toBeVisible()
    await expect(dialog.getByRole('region', { name: 'Member designs' })).toContainText(
      'In your collection',
    )
    await expect(dialog.getByRole('region', { name: 'Personal insights' })).toContainText(
      'Your last 30 days',
    )
    await expect(dialog.getByRole('region', { name: 'Billing history' })).toContainText('$4.99')
    await fits(page)
    await capture(page, `vip-active-${size}.png`, info, true)

    // Cancel at the end of the paid month, then keep it, then cancel again.
    await dialog.getByRole('button', { name: 'Cancel at end of month' }).click()
    await expect(dialog.getByText(/^Cancelled\. You keep member benefits until /)).toBeVisible()
    expect(sub.cancel_at_period_end).toBe(true)
    await dialog.getByRole('button', { name: 'Keep my membership' }).click()
    await expect(dialog.getByText(/^Active\. Renews on /)).toBeVisible()
    expect(sub.cancel_at_period_end).toBe(false)
    await dialog.getByRole('button', { name: 'Cancel at end of month' }).click()
    await expect(dialog.getByRole('button', { name: 'Keep my membership' })).toBeVisible()
    await capture(page, `vip-cancelled-${size}.png`, info)

    // Billing is managed on Stripe's Customer Portal.
    await dialog.getByRole('button', { name: 'Manage billing' }).click()
    await page.waitForURL(/^https:\/\/billing\.stripe\.com\//)
    expect(premium.fake.portalSessions.at(-1)!.return_url).toBe(premium.origin + '/?membership=1')
    await context.close()
  } finally {
    await premium.close()
  }
})

test('VIP membership stays hidden on a server where it is not approved', async ({ page }, info) => {
  const premium = await premiumServer({ membershipAudience: 'off' }, [
    ...enabledOffers,
    'membership.vip',
  ])
  try {
    await premium.db.sql`update commercial_products set enabled=true where id='membership.vip'`
    const player = await premium.verified()
    await page
      .context()
      .addCookies([{ name: 'mutant_guest', value: player.key, url: premium.origin }])
    await page.goto(premium.origin)
    const shop = await openShop(page)
    await expect(shop.getByRole('region', { name: 'VIP membership' })).toHaveCount(0)
    await expect(
      shop.getByRole('navigation', { name: 'Shop sections' }).getByRole('button', { name: 'VIP' }),
    ).toHaveCount(0)
    await page.goto(premium.origin + '/?membership=1')
    await expect(membershipDialog(page).getByText('VIP membership is not available.')).toBeVisible()
    await capture(page, 'vip-hidden.png', info)
  } finally {
    await premium.close()
  }
})

test('premium Battle Pass: one-time seasonal purchase from the pass, delivered with reached tiers', async ({
  browser,
  isMobile,
}, info) => {
  test.setTimeout(120_000)
  const premium = await premiumServer()
  const size = isMobile ? 'mobile' : 'desktop'
  try {
    const player = await premium.verified()
    const context = await signedInPage(browser, premium, player.key, isMobile)
    const page = await context.newPage()
    await hostedCheckout(page, premium)
    await page.goto(premium.origin)
    await page.getByRole('button', { name: 'Battle Pass', exact: true }).click()
    let pass = page.getByRole('dialog', { name: 'Battle Pass' })
    const buy = pass.getByRole('region', { name: 'Buy premium' })
    await expect(buy).toContainText('one-time purchase, does not renew')
    await buy.getByRole('button', { name: 'Buy $9.99' }).click()
    const confirm = buy.getByRole('group', { name: 'Confirm purchase' })
    await expect(confirm).toContainText('does not renew')
    await expect(confirm).toContainText('already reached unlock at once')
    await fits(page)
    await capture(page, `pass-confirm-${size}.png`, info)
    await confirm.getByRole('button', { name: 'Continue to secure checkout' }).click()
    await page.waitForURL(/[?&]purchase=.+&result=success/)
    const status = page.getByRole('dialog', { name: 'Purchase status' })
    await expect(status.getByRole('heading', { name: 'Purchase complete' })).toBeVisible({
      timeout: 20_000,
    })
    await page.goto(premium.origin)
    await page.getByRole('button', { name: 'Battle Pass', exact: true }).click()
    pass = page.getByRole('dialog', { name: 'Battle Pass' })
    await expect(pass.getByText('Premium track active')).toBeVisible()
    await expect(pass.getByText(/A one-time purchase that does not renew/)).toBeVisible()
    await expect(pass.getByRole('region', { name: 'Buy premium' })).toHaveCount(0)
    await fits(page)
    await capture(page, `pass-owned-${size}.png`, info)
    await context.close()
  } finally {
    await premium.close()
  }
})
