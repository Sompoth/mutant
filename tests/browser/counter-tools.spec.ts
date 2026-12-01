import { expect, test } from '@playwright/test'
import { counterToolIds, counterTools } from '@mutant-io/game-config'

test('uses every counter-tool from the arena controls with independent cooldowns', async ({
  page,
  isMobile,
}) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Play sandbox' }).click()
  const tools = page.getByRole('group', { name: 'Counter-tools' })
  await expect(tools).toBeVisible()
  const bounds = await tools.boundingBox()
  const slot = await page.locator('.ability-slot').boundingBox()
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
    if (isMobile) await button.tap()
    else await page.keyboard.press(tool.key)
    await expect(button).toBeDisabled()
    await expect(button).toContainText(/\d+s/)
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
