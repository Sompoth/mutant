import { expect, test } from '@playwright/test'
import { createGameServer } from '../../apps/server/src/server.js'
import { testDatabase } from '../../apps/server/test/database.js'
import { openArenaSite } from './arena-site.js'

test('an admin manages a player, sees it in the audit log, and a guest sees no portal', async ({
  page,
}) => {
  test.setTimeout(90_000)
  const db = await testDatabase()
  const game = createGameServer({
    handleSignals: false,
    progression: db.service,
    adminEmails: new Set(['admin@example.test']),
    analyticsOwners: new Set(),
  })
  let site: Awaited<ReturnType<typeof openArenaSite>> | undefined
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const address = game.httpServer.address()
    if (!address || typeof address === 'string') throw Error('Missing arena listener')
    site = await openArenaSite('http://127.0.0.1:' + address.port)
    const { origin } = site

    // A player to manage, with a public name to search for.
    const player = await db.repo.authenticate(await db.repo.session())
    await db.sql`insert into social_players(account,username,label,visibility) values(${player},'kelprunner','Kelp Runner','public')`

    // A guest is never shown the portal or any player data.
    await page.goto(origin)
    await page.getByRole('button', { name: 'Shop', exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'Shop' })).toBeVisible()
    // Wait for the guest session before leaving the game page.
    await expect
      .poll(async () => (await db.sql`select 1 from profiles where id<>${player}`).length)
      .toBe(1)
    await page.goto(origin + '/admin.html')
    await expect(page.getByText('available only to the operator account')).toBeVisible()
    await expect(page.getByRole('navigation', { name: 'Admin sections' })).toHaveCount(0)

    // The same browser after signing in with the configured admin email.
    const [me] =
      await db.sql`select id from profiles where id<>${player} and closed_at is null order by created_at desc limit 1`
    await db.sql`insert into identities(account,email,password_hash) values(${me!.id},'admin@example.test','fixture')`
    await db.sql`update guest_sessions set authenticated_at=now() where account=${me!.id}`
    await page.reload()
    const nav = page.getByRole('navigation', { name: 'Admin sections' })
    await expect(nav).toBeVisible()
    await expect(page.getByText('admin@example.test')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Seasons' })).toBeVisible()

    // Keyboard: open Players from the section links.
    await nav.getByRole('link', { name: 'Players' }).focus()
    await page.keyboard.press('Enter')
    await page.getByLabel('Search by email, username, name or account ID').fill('kelp')
    await page.getByRole('button', { name: 'Search' }).click()
    await page.getByRole('link', { name: 'kelprunner' }).click()
    await expect(page.getByRole('heading', { name: 'kelprunner' })).toBeVisible()

    page.on('dialog', (d) => void d.accept())
    const adjust = page.locator('form.action').filter({ hasText: 'Adjust balance' })
    await adjust.getByLabel('Amount (negative to remove)').fill('25')
    await adjust.getByLabel('Reason').fill('Lost purchase support ticket')
    await adjust.getByRole('button', { name: 'Adjust balance' }).click()
    await expect(adjust.getByRole('status')).toHaveText('Done. Recorded in the audit log.')
    await expect(page.getByText('+25 coins · Lost purchase support ticket')).toBeVisible()
    expect(
      (await db.sql`select coins from profiles where id=${player}`)[0]!.coins,
    ).toBeGreaterThanOrEqual(25)
    // Crystals are bought with money: an admin who is not a payment owner cannot add them, and
    // the Payments section is not shown.
    await adjust.getByLabel('Currency').selectOption('crystals')
    await adjust.getByLabel('Amount (negative to remove)').fill('25')
    await adjust.getByLabel('Reason').fill('Lost purchase support ticket')
    await adjust.getByRole('button', { name: 'Adjust balance' }).click()
    await expect(adjust.getByText('Only a payment owner can adjust crystals.')).toBeVisible()
    await expect(nav.getByRole('link', { name: 'Payments' })).toHaveCount(0)

    await nav.getByRole('link', { name: 'Audit log' }).click()
    const audit = page.getByRole('region', { name: 'Audit log' })
    await expect(audit).toContainText('player.adjust')
    await expect(audit).toContainText('admin@example.test')

    await nav.getByRole('link', { name: 'Admins' }).click()
    await expect(page.getByRole('cell', { name: 'admin@example.test (you)' })).toBeVisible()
    await expect(page.getByRole('cell', { name: 'Permanent' })).toBeVisible()

    // The analytics dashboard sits inside the portal for admins.
    await nav.getByRole('link', { name: 'Analytics' }).click()
    await expect(page.getByRole('region', { name: 'Product analytics' })).toBeVisible()
    expect(await db.sql`select 1 from admin_audit where action='player.adjust'`).toHaveLength(1)
  } finally {
    await site?.site.close()
    await game.multiplayer.gracefullyShutdown(false)
    await db.close()
  }
})
