import { expect, test, type Page } from '@playwright/test'
import { counterToolIds, counterTools, type CounterTool } from '@mutant-io/game-config'

test('uses every counter-tool from the arena controls with independent cooldowns', async ({
  page,
  isMobile,
}) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Play sandbox' }).click()
  const tools = page.getByRole('group', { name: 'Counter-tools' })
  await expect(tools).toBeVisible()
  const bounds = await tools.boundingBox()
  const slot = await page.getByRole('group', { name: 'Abilities' }).boundingBox()
  if (bounds && slot)
    expect(
      bounds.y + bounds.height <= slot.y ||
        slot.y + slot.height <= bounds.y ||
        bounds.x + bounds.width <= slot.x ||
        slot.x + slot.width <= bounds.x,
    ).toBe(true)
  for (const id of counterToolIds) {
    const tool = counterTools[id],
      button = tools.getByRole('button', { name: tool.name, exact: true })
    await expect(button).toBeEnabled()
    await expect(button).toContainText('1 use')
    if (isMobile) await button.tap()
    else await page.keyboard.press(tool.key)
    await expect(button).toBeDisabled()
    await expect(button).toContainText(/\d+s/)
    await expect(button).toContainText('0 uses')
  }
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth === innerWidth &&
        document.documentElement.scrollHeight === innerHeight,
    ),
  ).toBe(true)
  expect(await page.pageErrors()).toEqual([])
})

for (const mode of ['sandbox', 'private arena'] as const)
  test('refills counter-tools with mass through ' + mode, async ({ page, isMobile }, info) => {
    await page.goto('/')
    if (mode === 'sandbox') {
      await page.getByRole('button', { name: 'Play sandbox' }).click()
    } else {
      await page.getByLabel('Guest name').fill('Shopper')
      await page.getByRole('button', { name: 'Create private room' }).click()
      await page.getByLabel('AI opponents').uncheck()
      await page.getByLabel('World events').selectOption('off')
      await page.getByRole('button', { name: 'Create arena' }).click()
    }
    const refill = page.getByRole('button', { name: 'Refill tools' })
    const tools = page.getByRole('group', { name: 'Counter-tools' })
    const dust = tools.getByRole('button', { name: 'Reveal Dust', exact: true })
    await expect(dust).toContainText('1 use')
    if (isMobile) await dust.tap()
    else await page.keyboard.press('2')
    await expect(dust).toContainText('0 uses')
    await refill.click()
    const shop = page.getByRole('dialog', { name: 'Refill tools' })
    const buy = shop.getByRole('button', { name: 'Buy Reveal Dust pack' })
    await expect(shop).toBeVisible()
    await expect(buy).toContainText('2 uses')
    await expect(buy).toContainText('8 mass')
    await expect(shop.locator('#refill-stock-dust')).toHaveText('0 uses left')
    await page.keyboard.press('1')
    await expect(shop.locator('#refill-stock-disruptor')).toHaveText('1 use left')
    const balance = shop.getByLabel('Available to spend')
    const before = parseInt((await balance.textContent())!)
    if (isMobile) await buy.tap()
    else await buy.click()
    await expect(shop.locator('#refill-stock-dust')).toHaveText('2 uses left')
    await expect
      .poll(async () => parseInt((await balance.textContent())!))
      .toBeLessThanOrEqual(before - counterTools.dust.pack.cost)
    if (isMobile) await buy.tap()
    else await buy.press('Enter')
    await expect(shop.locator('#refill-stock-dust')).toHaveText('4 uses left')
    await expect(shop.locator('#refill-stock-wave')).toHaveText('1 use left')
    if (mode === 'sandbox') {
      await expect(shop.getByRole('button', { name: 'Buy Repulse Wave pack' })).toBeDisabled()
      await page.screenshot({ path: info.outputPath('counter-tool-refills.png') })
    }
    if (isMobile) await page.touchscreen.tap(4, 4)
    else await page.keyboard.press('Escape')
    await expect(shop).toHaveCount(0)
    await expect(dust).toContainText('4 uses')
    await expect(tools.getByRole('button', { name: 'Disruptor' })).toBeEnabled()
    expect(await page.pageErrors()).toEqual([])
  })

// Compare the rendered pixels with the same field before the keypress. HUD cooldowns alone
// cannot establish that a bolt leaves the cell or that a pulse travels across the canvas.
async function visibleReach(page: Page, before: Buffer, after: Buffer, tool: CounterTool) {
  return page.evaluate(
    async ({ before, after, tool }) => {
      async function pixels(data: string) {
        const img = new Image()
        img.src = 'data:image/png;base64,' + data
        await img.decode()
        const canvas = document.createElement('canvas')
        canvas.width = img.width
        canvas.height = img.height
        const ctx = canvas.getContext('2d')!
        ctx.drawImage(img, 0, 0)
        return ctx.getImageData(0, 0, img.width, img.height)
      }
      const [base, image] = await Promise.all([pixels(before), pixels(after)])
      let count = 0,
        distance = 0
      for (let i = 0; i < image.data.length; i += 4) {
        const r = image.data[i]!,
          g = image.data[i + 1]!,
          b = image.data[i + 2]!
        const matches =
          tool === 'disruptor'
            ? r > 90 && r < 180 && g > 214 && b > 242
            : tool === 'dust'
              ? r > 172 && g > 106 && r > g + 30 && b > 213 && b > r + 18
              : r > 152 && g > 226 && b > 192 && g > r + 34 && g > b + 9
        if (
          !matches ||
          Math.abs(base.data[i]! - r) +
            Math.abs(base.data[i + 1]! - g) +
            Math.abs(base.data[i + 2]! - b) <
            80
        )
          continue
        const x = ((i / 4) % image.width) - image.width / 2,
          y = Math.floor(i / 4 / image.width) - image.height / 2
        count++
        distance += Math.hypot(x, y)
      }
      return { count, meanDistance: count ? distance / count : 0 }
    },
    { before: before.toString('base64'), after: after.toString('base64'), tool },
  )
}

for (const motion of ['full', 'reduced'] as const)
  test('renders each tool on low graphics with ' + motion + ' motion', async ({ page }, info) => {
    // Freeze the arena between captures to compare the same two animation ages on each device.
    const epoch = new Date('2025-01-01T00:00:00Z')
    await page.clock.install({ time: epoch })
    await page.addInitScript((mode) => {
      localStorage.setItem(
        'mutant.presentation.v1',
        JSON.stringify({ quality: 'low', motion: mode, controls: 'wasd' }),
      )
    }, motion)
    await page.goto('/')
    await page.getByRole('button', { name: 'Play sandbox' }).click()
    const canvas = page.getByLabel('Playable local specimen arena')
    await expect(canvas).toBeVisible()
    await expect(page.getByLabel('Frame rate', { exact: true })).toHaveText(/^[1-9]\d*$/)
    const bounds = (await canvas.boundingBox())!
    const capture = (path?: string) =>
      page.screenshot({ clip: bounds, scale: 'css', ...(path && { path }) })
    await page.clock.pauseAt(new Date(+epoch + 60_000))
    for (const tool of counterToolIds) {
      const base = await capture()
      await page.keyboard.press(counterTools[tool].key)
      await page.clock.runFor(112)
      const early = await visibleReach(page, base, await capture(), tool)
      await page.clock.runFor(224)
      const later = await visibleReach(
        page,
        base,
        await capture(info.outputPath(tool + '.png')),
        tool,
      )
      expect(early.count, tool + ' launch pixels').toBeGreaterThan(25)
      expect(later.count, tool + ' travel pixels').toBeGreaterThan(35)
      if (motion === 'full')
        expect(later.meanDistance, tool + ' traveled outward').toBeGreaterThan(
          early.meanDistance + 8,
        )
      else
        expect(
          Math.abs(later.meanDistance - early.meanDistance),
          tool + ' stationary cue',
        ).toBeLessThan(4)
      await page.clock.runFor(1000)
    }
    expect(await page.pageErrors()).toEqual([])
  })
