import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { capture, fits, premiumServer, signedInPage, type Premium } from './premium-harness.js'

/** A completed sandbox purchase through the game server and a signed webhook. */
async function purchase(premium: Premium, key: string, offer: string) {
  const opened = await fetch(premium.gameOrigin + '/payments/checkout', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Mutant-Request': '1',
      cookie: 'mutant_guest=' + key,
    },
    body: JSON.stringify({ offer, requestId: randomUUID() }),
  })
  expect(opened.status).toBe(200)
  const { order } = (await opened.json()) as { order: string }
  const session = [...premium.fake.sessions.values()].find((s) => s.client_reference_id === order)!
  const paid = premium.fake.pay(session.id)
  const event = premium.fake.event('checkout.session.completed', paid)
  const delivered = await fetch(premium.gameOrigin + '/payments/stripe/webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Stripe-Signature': event.signature },
    body: event.payload,
  })
  expect(delivered.status).toBe(200)
  return { order, paymentIntent: paid.payment_intent! }
}

test('a payment owner reviews figures, finds an order and confirms a refund', async ({
  browser,
  isMobile,
}, info) => {
  test.setTimeout(120_000)
  const size = isMobile ? 'mobile' : 'desktop'
  const ownerEmail = 'owner-' + randomUUID() + '@example.test'
  const owners = new Set<string>()
  const premium = await premiumServer({ adminEmails: new Set([ownerEmail]), paymentOwners: owners })
  try {
    const buyer = await premium.verified()
    const owner = await premium.verified(ownerEmail)
    owners.add(owner.account)
    const kept = await purchase(premium, buyer.key, 'crystals.pack-1200')
    const bought = await purchase(premium, buyer.key, 'crystals.pack-500')
    expect(kept.order).not.toBe(bought.order)

    const context = await signedInPage(browser, premium, owner.key, isMobile)
    const page = await context.newPage()
    page.on('dialog', (d) => void d.accept())
    await page.goto(premium.origin + '/admin.html#payments')
    const figures = page.getByRole('region', { name: 'Payment figures' })
    await expect(figures.locator('.tile').filter({ hasText: 'Successful payments' })).toContainText(
      '2',
    )
    await expect(figures.locator('.tile').filter({ hasText: 'Gross revenue' })).toContainText(
      '$14.98',
    )
    // Fees are reported only once Stripe confirms them.
    await expect(figures.locator('.tile').filter({ hasText: 'Net proceeds' })).toContainText(
      'Incomplete',
    )
    await figures.getByRole('button', { name: 'Verify fees with Stripe' }).click()
    await expect(figures.locator('.tile').filter({ hasText: 'Processing fees' })).toContainText(
      'Verified with Stripe',
    )
    await fits(page)
    await capture(page, `finance-dashboard-${size}.png`, info, true)

    // Search by Stripe payment ID and open the evidence page.
    await page
      .getByRole('navigation', { name: 'Payment sections' })
      .getByRole('button', { name: 'Orders' })
      .click()
    const orders = page.getByRole('region', { name: 'Orders' })
    await orders.getByLabel('Search').fill(bought.paymentIntent)
    await orders.getByRole('button', { name: 'Search' }).click()
    await expect(orders.getByRole('row')).toHaveCount(2)
    await orders.getByRole('row').nth(1).getByRole('link').first().click()
    const detail = page.getByRole('region', { name: 'Order detail' })
    await expect(detail.getByRole('heading', { name: /500 Crystals/ })).toBeVisible()
    await expect(detail).toContainText('Verified email')
    await expect(detail).toContainText('500 crystals')

    // Preview, then confirm by typing the exact phrase.
    const form = detail.getByRole('form', { name: 'Refund' })
    await form.getByLabel('Note for the audit log').fill('Bought by mistake, asked within a day')
    await form.getByRole('button', { name: 'Preview refund' }).click()
    const confirm = detail.getByRole('group', { name: 'Confirm refund' })
    await expect(confirm).toContainText('Full refund of $4.99')
    await expect(confirm).toContainText('takes back 500 of 500 purchased crystals')
    const issue = confirm.getByRole('button', { name: 'Issue refund' })
    await expect(issue).toBeDisabled()
    await capture(page, `finance-refund-confirm-${size}.png`, info)
    await confirm.getByRole('textbox').fill('REFUND 4.99 USD')
    await issue.click()
    await expect(detail.getByRole('cell', { name: /^succeeded/ })).toBeVisible()
    await expect(detail).toContainText('Nothing remains refundable on this order.')
    await expect(detail).toContainText('reversed after refund: 500 of 500 crystals')
    await fits(page)
    await capture(page, `finance-order-refunded-${size}.png`, info, true)
    expect(premium.fake.refunds.size).toBe(1)
    const [wallet] = await premium.db.sql`select crystals from profiles where id=${buyer.account}`
    expect(wallet!.crystals).toBe(1200)

    await page.goto(premium.origin + '/admin.html#audit')
    await expect(page.getByRole('region', { name: 'Audit log' })).toContainText('finance.refund')
    await context.close()
  } finally {
    await premium.close()
  }
})
