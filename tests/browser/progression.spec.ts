import { expect, test, type BrowserContext } from '@playwright/test'
import { Arena } from '@mutant-io/simulation'
import { createGameServer } from '../../apps/server/src/server.js'
import { testDatabase } from '../../apps/server/test/database.js'
import { openArenaSite } from './arena-site.js'

test('earns a cosmetic, confirms the purchase, returns and shows its emote to another guest', async ({
  page,
  browser,
  isMobile,
}, info) => {
  test.setTimeout(90000)
  const database = await testDatabase(),
    world = new Arena(1701, 0)
  const game = createGameServer({
    handleSignals: false,
    progression: database.service,
    arena: { createWorld: () => world, populationTarget: 0, protectionSeconds: 0 },
  })
  await game.multiplayer.listen(0, '127.0.0.1')
  const listen = game.httpServer.address()
  if (!listen || typeof listen === 'string') throw Error('Missing test listener')
  const { site, origin } = await openArenaSite('http://127.0.0.1:' + listen.port)
  const observer = await browser.newContext(),
    remote = await observer.newPage()
  let returning: BrowserContext | undefined
  const collect = () => page.getByRole('button', { name: 'Collection', exact: true }).click()
  const close = () => page.getByRole('button', { name: 'Close dialog' }).click()
  try {
    await page.goto(origin)
    await collect()
    await expect(page.getByLabel('Coin balance')).toHaveText('0 coins')
    await expect(page.getByRole('button', { name: 'Buy Hello Spore' })).toBeDisabled()
    await close()
    await page.getByRole('button', { name: 'Quick Play' }).click()
    await expect(page.getByLabel('Owned cells')).toHaveText('1')
    const player = [...world.players.values()][0]!,
      cell = [...player.cells][0]!
    for (let i = 0; i < 220; i++) world.addFood(cell)
    await expect(page.getByLabel('Food eaten')).toHaveText('220')
    await page.getByRole('button', { name: 'Leave arena' }).click()
    await expect
      .poll(async () => (await database.sql`select count(*)::int as n from life_receipts`)[0]?.n)
      .toBe(1)
    await collect()
    const coins = page.getByLabel('Coin balance')
    await expect(coins).toHaveText(/\d+ coins/)
    const initial = parseInt((await coins.textContent())!, 10)
    await page.getByRole('button', { name: 'Buy Hello Spore' }).click()
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(coins).toHaveText(initial + ' coins')
    await page.getByRole('button', { name: 'Buy Hello Spore' }).click()
    await page.getByRole('button', { name: 'Confirm purchase' }).click()
    const afterPurchase = initial === 11 ? '1 coin' : initial - 10 + ' coins'
    await expect(coins).toHaveText(afterPurchase)
    await page.getByRole('button', { name: 'Equip Hello Spore', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Unequip Hello Spore' })).toBeVisible()
    await page.getByRole('heading', { name: 'Collection' }).scrollIntoViewIfNeeded()
    if (!isMobile) await page.setViewportSize({ width: 1366, height: 768 })
    await page.screenshot({ path: info.outputPath('collection.png') })
    if (!isMobile) {
      await page.setViewportSize({ width: 1920, height: 1080 })
      await page.screenshot({ path: info.outputPath('collection-wide.png') })
    }
    const storageState = await page.context().storageState()
    expect(storageState.cookies.find((c) => c.name === 'mutant_guest')?.expires).toBeGreaterThan(
      Date.now() / 1000,
    )
    expect(await page.pageErrors()).toEqual([])
    await page.close()
    returning = await browser.newContext({
      storageState,
      isMobile,
      hasTouch: isMobile,
      viewport: info.project.use.viewport ?? null,
    })
    const resumed = await returning.newPage()
    await resumed.goto(origin)
    await resumed.getByRole('button', { name: 'Collection', exact: true }).click()
    await expect(resumed.getByRole('button', { name: 'Unequip Hello Spore' })).toBeVisible()
    await expect(resumed.getByLabel('Coin balance')).toHaveText(afterPurchase)
    await resumed.getByRole('button', { name: 'Close dialog' }).click()
    await resumed.getByRole('button', { name: 'Quick Play' }).click()
    await expect(resumed.getByLabel('Owned cells')).toHaveText('1')
    await remote.goto(origin)
    await remote.getByRole('button', { name: 'Collection', exact: true }).click()
    await expect(remote.getByLabel('Coin balance')).toHaveText('0 coins')
    await expect(remote.getByRole('button', { name: 'Buy Hello Spore' })).toBeDisabled()
    await remote.getByRole('button', { name: 'Close dialog' }).click()
    await remote.getByRole('button', { name: 'Quick Play' }).click()
    await expect(remote.getByLabel('Connected players')).toHaveText('2')
    await resumed.getByRole('button', { name: 'Quick messages' }).click()
    await resumed.getByRole('button', { name: 'Hello!' }).click()
    await expect(remote.locator('.arena-signals')).toContainText('✿ Hello!')
    expect(await resumed.pageErrors()).toEqual([])
  } finally {
    await returning?.close()
    await observer.close()
    await page.close()
    await game.multiplayer.gracefullyShutdown(false)
    await site.close()
    await database.close()
  }
})
