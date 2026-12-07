import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { createGameServer } from '../../apps/server/src/server.js'
import { testDatabase } from '../../apps/server/test/database.js'
import { openArenaSite } from './arena-site.js'

/** Set ANALYTICS_SCREENSHOTS to a directory to keep the review captures. */
async function capture(page: Page, name: string, info: TestInfo) {
  const dir = process.env.ANALYTICS_SCREENSHOTS
  if (dir) await mkdir(resolve(dir), { recursive: true })
  const file = info.project.name + '-' + name
  await page.screenshot({ path: dir ? resolve(dir, file) : info.outputPath(file), fullPage: true })
}

test('records consented screen views, honours the Settings switch and shows the dashboard only to its owner', async ({
  page,
}, info) => {
  test.setTimeout(90_000)
  const db = await testDatabase()
  const game = createGameServer({
    handleSignals: false,
    progression: db.service,
    analyticsOwners: new Set(['owner@example.test']),
  })
  let site: Awaited<ReturnType<typeof openArenaSite>> | undefined
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const address = game.httpServer.address()
    if (!address || typeof address === 'string') throw Error('Missing arena listener')
    site = await openArenaSite('http://127.0.0.1:' + address.port)
    const { origin } = site
    await page.goto(origin)
    await expect(page.getByRole('button', { name: 'Settings' })).toBeVisible()

    // The guest account is created on first use. Opening the Shop is one, and it reports a view.
    await page.getByRole('button', { name: 'Shop', exact: true }).click()
    const shop = page.getByRole('dialog', { name: 'Shop' })
    await expect(shop).toBeVisible()
    // Browser automation marks its own account as internal test traffic.
    const account = async () => {
      const [row] = await db.sql<
        { id: string; analytics_cohort: string; analytics_opt_out: boolean }[]
      >`select id, analytics_cohort, analytics_opt_out from profiles where closed_at is null order by created_at desc limit 1`
      return row
    }
    await expect.poll(async () => (await account())?.analytics_cohort).toBe('internal')
    const id = (await account())!.id

    const views = (name: string) =>
      db.sql`select detail from analytics_events where account=${id} and name=${name}`
    await expect
      .poll(async () => {
        await db.repo.analytics.flush()
        return (await views('shop_viewed')).length
      })
      .toBe(1)
    await page.keyboard.press('Escape')
    await expect(shop).toBeHidden()

    // Turning analytics off deletes this account's events and stops new ones.
    await page.getByRole('button', { name: 'Settings' }).click()
    const toggle = page.getByLabel('Product analytics for this account')
    await expect(toggle).toBeEnabled()
    await expect(toggle).toBeChecked()
    await expect(page.getByRole('link', { name: 'Privacy policy' })).toHaveAttribute(
      'href',
      '/privacy.html',
    )
    await capture(page, 'settings-privacy.png', info)
    await toggle.uncheck()
    await expect.poll(async () => (await account())?.analytics_opt_out).toBe(true)
    await db.repo.analytics.flush()
    expect(await db.sql`select 1 from analytics_events where account=${id}`).toHaveLength(0)
    await toggle.check()
    await expect.poll(async () => (await account())?.analytics_opt_out).toBe(false)
    await page.getByRole('button', { name: 'Close settings' }).click()

    // A guest sees no figures.
    await page.goto(origin + '/admin.html')
    await expect(page.getByText('available only to the operator account')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Active players' })).toHaveCount(0)

    // The same browser after it has signed in with a listed, verified email.
    await db.sql`insert into identities(account,email,password_hash) values(${id},'owner@example.test','fixture')`
    await db.sql`update guest_sessions set authenticated_at=now() where account=${id}`
    await page.reload()
    await expect(page.getByRole('note')).toContainText('Development server')
    await page.getByLabel('Traffic').selectOption('internal')
    await page.getByRole('button', { name: 'Apply' }).click()
    const active = page.getByRole('region', { name: 'Active players' })
    await expect(active).toBeVisible()
    for (const name of [
      'Retention cohorts',
      'Registration funnel',
      'Economy health',
      'Server performance',
    ])
      await expect(page.getByRole('region', { name })).toBeVisible()
    // Today is incomplete and the opt-out removed earlier rows. The section shows an empty state or
    // a cohort whose Day 1 cell is still blank, never an invented rate.
    await expect(page.getByRole('region', { name: 'Retention cohorts' })).toContainText(
      /No recorded data|—/,
    )
    await capture(page, 'dashboard.png', info)
    const download = page.waitForEvent('download')
    await page
      .getByRole('region', { name: 'Registration funnel' })
      .getByRole('link', { name: 'Export CSV' })
      .click()
    expect((await download).suggestedFilename()).toMatch(/^mutant-funnel-internal-.*\.csv$/)

    await page.goto(origin + '/privacy.html')
    await expect(page.getByRole('heading', { name: 'Privacy policy' })).toBeVisible()
    await expect(page.getByText('400 days, then deleted automatically.')).toBeVisible()
    await capture(page, 'privacy.png', info)
  } finally {
    await site?.site.close()
    await game.multiplayer.gracefullyShutdown(false)
    await db.close()
  }
})
