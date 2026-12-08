import { expect, test } from '@playwright/test'
import { policyPages } from '@mutant-io/shared'
import { capture, fits, openShop, premiumServer, signedInPage } from './premium-harness.js'

/**
 * Stage 11.7: the commercial policy pages are reachable from the lobby, the shop and every purchase
 * confirmation, say they are drafts until the owner approves them, and fit a narrow screen.
 */
test('policy pages: drafts, links from the lobby, shop and purchase confirmation', async ({
  page,
  browser,
  isMobile,
}, info) => {
  test.setTimeout(120_000)
  const premium = await premiumServer()
  const size = isMobile ? 'mobile' : 'desktop'
  try {
    await page.goto(premium.origin)
    const lobbyLinks = page.getByRole('navigation', { name: 'Terms and policies' })
    for (const p of policyPages)
      await expect(lobbyLinks.getByRole('link', { name: p.title })).toHaveAttribute('href', p.path)

    for (const p of policyPages) {
      await page.goto(premium.origin + p.path)
      await expect(page.getByRole('heading', { level: 1, name: p.title })).toBeVisible()
      // Unapproved: every page says it is a draft and not in force.
      await expect(page.getByRole('note').first()).toContainText('Draft')
      await expect(
        page.getByRole('navigation', { name: 'Policies' }).getByRole('link', { name: p.title }),
      ).toHaveAttribute('aria-current', 'page')
      await expect(page.locator('footer')).toContainText(/Policy version \d{4}-\d\d-\d\d\./)
      await fits(page)
    }
    // The support address comes from server configuration, never from the page source.
    await page.goto(premium.origin + '/support.html')
    await expect(page.getByRole('link', { name: 'help@example.test' })).toHaveAttribute(
      'href',
      'mailto:help@example.test',
    )
    await capture(page, `policy-support-${size}.png`, info, true)
    await page.goto(premium.origin + '/virtual-currency.html')
    await expect(page.getByText(/cannot be redeemed for cash/)).toBeVisible()
    await expect(page.getByText(/not transferable/)).toBeVisible()
    await capture(page, `policy-virtual-currency-${size}.png`, info, true)
    await page.goto(premium.origin + '/terms.html')
    await expect(page.getByText(/There are no paid random\s+rewards/)).toBeVisible()
    await capture(page, `policy-terms-${size}.png`, info, true)

    // A signed-in buyer sees the terms that apply before continuing to Stripe.
    const buyer = await premium.verified()
    const context = await signedInPage(browser, premium, buyer.key, isMobile)
    const shopper = await context.newPage()
    await shopper.goto(premium.origin)
    const dialog = await openShop(shopper)
    await expect(dialog.getByRole('navigation', { name: 'Shop policies' })).toBeVisible()
    const pack = dialog
      .getByRole('region', { name: 'Crystal packs' })
      .getByRole('listitem')
      .filter({ hasText: '500 Crystals' })
      .first()
    await pack.getByRole('button', { name: 'Buy $4.99' }).click()
    const confirm = pack.getByRole('group', { name: 'Confirm purchase' })
    await expect(confirm).toContainText(
      'cannot be transferred to another account or exchanged for cash',
    )
    await expect(confirm).toContainText('added to your account as soon as the payment is confirmed')
    const terms = confirm.getByRole('navigation', { name: 'Purchase terms' })
    for (const name of ['Terms of Service', 'Refund Policy', 'Virtual Currency Terms'])
      await expect(terms.getByRole('link', { name })).toBeVisible()
    await expect(terms.getByRole('link', { name: 'Subscription Terms' })).toHaveCount(0)
    await confirm.scrollIntoViewIfNeeded()
    await capture(shopper, `purchase-terms-${size}.png`, info)
    await fits(shopper)
    await context.close()
  } finally {
    await premium.close()
  }
})

test('approved policies drop the draft notice', async ({ page, isMobile }) => {
  test.skip(isMobile, 'The approval switch is not layout-dependent.')
  const premium = await premiumServer({ policiesApproved: true })
  try {
    await page.goto(premium.origin + '/refund-policy.html')
    const status = page.locator('[data-policy-status]')
    await expect(status).toHaveAttribute('data-approved', 'true')
    await expect(status).not.toContainText('Draft')
  } finally {
    await premium.close()
  }
})
