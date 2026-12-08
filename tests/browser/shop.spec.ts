import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { createGameServer } from '../../apps/server/src/server.js'
import { ProgressionService } from '../../apps/server/src/progression/service.js'
import { reconcile } from '../../apps/server/src/progression/schema.js'
import { adjustBalance, reconcilePurchases } from '../../apps/server/src/progression/shop.js'
import { testDatabase } from '../../apps/server/test/database.js'
import { openArenaSite } from './arena-site.js'

/** Set SHOP_SCREENSHOTS to a directory to keep the review captures. */
async function capture(page: Page, name: string, info: TestInfo) {
  const dir = process.env.SHOP_SCREENSHOTS
  if (dir) await mkdir(resolve(dir), { recursive: true })
  await page.screenshot({ path: dir ? resolve(dir, name) : info.outputPath(name) })
}
async function fits(page: Page) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true)
}

test('browses, previews, buys with confirmation, refuses short balances and equips across sessions', async ({
  page,
  browser,
  isMobile,
}, info) => {
  test.setTimeout(120_000)
  const clock = () => new Date()
  const db = await testDatabase(clock)
  const directory = await mkdtemp(join(tmpdir(), 'mutant-shop-browser-'))
  const service = new ProgressionService(db.repo, directory, false)
  const game = createGameServer({ handleSignals: false, progression: service })
  const otherContext = await browser.newContext({
    viewport: page.viewportSize()!,
    isMobile,
    hasTouch: isMobile,
  })
  let site: Awaited<ReturnType<typeof openArenaSite>> | undefined
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const addr = game.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('Missing shop listener')
    site = await openArenaSite('http://127.0.0.1:' + addr.port, process.env.LOBBY_RELEASE_DIR)
    const key = await db.repo.session(),
      owner = await db.repo.authenticate(key)
    await adjustBalance(db.sql, {
      source: randomUUID(),
      account: owner,
      currency: 'coins',
      amount: 60,
      reason: 'browser fixture',
      at: clock(),
    })
    for (const context of [page.context(), otherContext])
      await context.addCookies([{ name: 'mutant_guest', value: key, url: site.origin }])

    await page.goto(site.origin)
    await page.getByRole('button', { name: 'Shop', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Shop' })
    const wallet = dialog.getByLabel('Currency balances')
    await expect(wallet).toContainText('60 coins')
    await expect(wallet).toContainText('0 crystals')
    const featured = dialog.getByRole('region', { name: 'Featured' })
    await expect(featured.getByRole('listitem')).toHaveCount(5)
    const details = dialog.getByRole('region', { name: 'Product details' })
    const catalog = dialog.getByRole('region', { name: 'Catalog' })
    // Real prices and real availability only: no countdowns, discounts or premium checkout.
    await expect(
      dialog.getByText(/% off|\bwas \d|\bonly \d+ left|\breviews?\b|\bsold\b/i),
    ).toHaveCount(0)
    const offers = dialog.getByRole('region', { name: 'Premium offers' })
    // Payments are off: no unavailable offer is listed, only the note.
    await expect(offers.getByText('No real-money purchase is available yet.')).toBeVisible()
    await expect(offers.getByText('Not yet available')).toHaveCount(0)
    await expect(offers.getByRole('button', { name: /^Buy / })).toHaveCount(0)

    // Filters by category and rarity.
    await dialog.getByLabel('Rarity').selectOption('Mythic')
    const cards = catalog.getByRole('listitem')
    await expect(cards).toHaveCount(3)
    for (const name of await cards.allTextContents()) expect(name).toMatch(/Mythic/)
    await dialog.getByLabel('Rarity').selectOption('all')
    await dialog.getByLabel('Category').selectOption('nucleus')
    await expect(cards).toHaveCount(4)

    // A large interactive preview responds to the keyboard and pointer.
    const stage = dialog.getByRole('img', { name: /preview/ })
    const body = stage.locator('.organism-body')
    const before = await body.getAttribute('style')
    await stage.focus()
    await page.keyboard.press('ArrowRight')
    await expect(body).not.toHaveAttribute('style', before!)
    const box = (await stage.boundingBox())!
    expect(box.width).toBeGreaterThanOrEqual(isMobile ? 240 : 320)
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.3, { steps: 4 })
    await page.mouse.up()
    await dialog.getByRole('button', { name: 'Titan', exact: true }).click()
    await expect(stage).toHaveAccessibleName(/^Titan preview/)

    // Insufficient balance: the buy button is disabled with a clear shortfall.
    await catalog.getByRole('button', { name: /^Quasar Heart, Legendary/ }).click()
    await expect(details.getByRole('heading', { name: 'Quasar Heart' })).toBeVisible()
    await expect(details.getByText('Permanent listing')).toBeVisible()
    await expect(details.getByRole('button', { name: 'Buy for 150 coins' })).toBeDisabled()
    await expect(details.getByText('You need 90 coins more.')).toBeVisible()
    await expect(stage).toHaveAccessibleName(/wearing Quasar Heart/)

    // Purchase with confirmation, then equip.
    await catalog.getByRole('button', { name: /^Helix Nucleus, Rare/ }).click()
    await details.getByRole('button', { name: 'Buy for 38 coins' }).click()
    const confirm = details.getByRole('group', { name: 'Confirm purchase' })
    await expect(confirm).toContainText('Your balance will be 22 coins.')
    await expect(confirm.getByRole('button', { name: 'Confirm purchase' })).toBeFocused()
    await fits(page)
    await capture(page, info.project.name + '-shop-confirm.png', info)
    await confirm.getByRole('button', { name: 'Confirm purchase' }).click()
    await expect(
      dialog.getByText('Purchased Helix Nucleus. It is in your inventory.'),
    ).toBeVisible()
    await expect(wallet).toContainText('22 coins')
    await details.getByRole('button', { name: 'Equip', exact: true }).click()
    await expect(details.getByText('Owned · Equipped')).toBeVisible()
    await expect(
      catalog.getByRole('button', { name: 'Helix Nucleus, Rare Nucleus effect, equipped' }),
    ).toBeVisible()

    // A limited collection states its real end date.
    await dialog.getByLabel('Category').selectOption('all')
    await catalog.getByRole('button', { name: /^Plasma Ribbon, Epic/ }).click()
    await expect(details.getByText(/^Listed in Bioluminescence until .+ UTC$/)).toBeVisible()
    await fits(page)
    await capture(page, info.project.name + '-shop.png', info)

    // A second session on the same account sees the purchase and equipment, and cannot buy twice.
    const other = await otherContext.newPage()
    await other.goto(site.origin)
    const statuses = await other.evaluate(async () => {
      const post = (body: object) =>
        fetch('/arena-net/account/buy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Mutant-Request': '1' },
          body: JSON.stringify(body),
        }).then((r) => r.status)
      return [
        await post({ item: 'helix-nucleus' }),
        await post({ item: 'quasar-heart' }),
        await post({ item: 'ember-core', price: 1, currency: 'coins' }),
      ]
    })
    expect(statuses).toEqual([200, 409, 409])
    await other.getByRole('button', { name: 'Shop', exact: true }).click()
    const otherDialog = other.getByRole('dialog', { name: 'Shop' })
    await otherDialog.getByRole('button', { name: 'Owned', exact: true }).click()
    await expect(
      otherDialog
        .getByRole('region', { name: 'Catalog' })
        .getByRole('button', { name: 'Helix Nucleus, Rare Nucleus effect, equipped' }),
    ).toBeVisible()
    const profile = await db.repo.profile(owner)
    expect(profile.coins).toBe(22)
    expect(profile.equipped).toEqual({ nucleus: 'helix-nucleus' })
    expect(await reconcile(db.sql)).toEqual([])
    expect(await reconcilePurchases(db.sql)).toEqual([])
  } finally {
    await otherContext.close()
    await page.close()
    await site?.site.close()
    await game.multiplayer.gracefullyShutdown(false)
    await service.outbox.close()
    await rm(directory, { recursive: true, force: true })
    await db.close()
  }
})

test('renders purchased procedural designs in the arena with the organism outline and labels intact', async ({
  page,
}, info) => {
  test.setTimeout(90_000)
  const clock = () => new Date()
  const db = await testDatabase(clock)
  const directory = await mkdtemp(join(tmpdir(), 'mutant-shop-arena-'))
  const service = new ProgressionService(db.repo, directory, false)
  const game = createGameServer({
    handleSignals: false,
    progression: service,
    arena: { populationTarget: 6, protectionSeconds: 0 },
  })
  let site: Awaited<ReturnType<typeof openArenaSite>> | undefined
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const addr = game.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('Missing arena listener')
    site = await openArenaSite('http://127.0.0.1:' + addr.port, process.env.LOBBY_RELEASE_DIR)
    const key = await db.repo.session(),
      owner = await db.repo.authenticate(key)
    await adjustBalance(db.sql, {
      source: randomUUID(),
      account: owner,
      currency: 'coins',
      amount: 400,
      reason: 'browser fixture',
      at: clock(),
    })
    for (const item of ['tiger-filament', 'quasar-heart', 'cilia-crown', 'plasma-ribbon']) {
      await db.repo.buy(owner, item)
      await db.repo.equip(owner, item, false)
    }
    await page.context().addCookies([{ name: 'mutant_guest', value: key, url: site.origin }])
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(site.origin)
    await page.getByRole('button', { name: 'Quick Play' }).click()
    await expect(page.getByLabel('Owned cells')).toHaveText('1', { timeout: 25_000 })
    await page.mouse.move(200, 200)
    await page.waitForTimeout(1500)
    await capture(page, info.project.name + '-arena-cosmetics.png', info)
    expect(errors).toEqual([])
  } finally {
    await page.close()
    await site?.site.close()
    await game.multiplayer.gracefullyShutdown(false)
    await service.outbox.close()
    await rm(directory, { recursive: true, force: true })
    await db.close()
  }
})
