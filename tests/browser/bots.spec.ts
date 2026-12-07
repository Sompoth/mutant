import { expect, test } from '@playwright/test'

test('a bot-enabled private room shows moving AI, separate occupancy and visible decisions', async ({
  page,
}, info) => {
  test.setTimeout(45_000)
  await page.goto('/')
  await page.getByLabel('Guest name').fill('Observer')
  await page.getByRole('button', { name: 'Create private room' }).click()
  await page.getByLabel('Human capacity').fill('40')
  await page.getByLabel('AI opponents').check()
  await page.getByRole('button', { name: 'Create arena' }).click()
  const stat = (label: string) => page.locator('output[aria-label="' + label + '"]')
  await expect(stat('Connected players')).toHaveText('1', { timeout: 15000 })
  const contacts = page.locator('svg circle[aria-label^="AI · "]')
  await expect.poll(() => contacts.count(), { timeout: 12000 }).toBeGreaterThan(0)
  const firstName = (await contacts.first().getAttribute('aria-label'))!
  const observed = page.locator('svg circle[aria-label="' + firstName + '"]')
  const started = await observed.getAttribute('cx')
  await expect.poll(() => observed.getAttribute('cx', { timeout: 1500 })).not.toBe(started)
  const ranks = page.getByRole('button', { name: 'Room leaderboard' })
  if ((await ranks.getAttribute('aria-expanded')) === 'false') await ranks.click()
  await expect(page.locator('#standings')).toContainText('AI · ')
  await page.screenshot({ path: info.outputPath('one-human-arena.png') })
  await page.locator('.bot-debug summary').click()
  const decisions = page.getByRole('list', { name: 'Visible AI decisions' })
  await expect(decisions.getByRole('listitem').first()).toContainText('normal')
  await expect
    .poll(async () => Number(await stat('AI opponents').textContent()), { timeout: 14000 })
    .toBeGreaterThanOrEqual(35)
  await expect(stat('Connected players')).toHaveText('1')
  await page.screenshot({ path: info.outputPath('visible-ai-decisions.png') })
  await expect(page.locator('body')).toBeVisible()
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth === innerWidth &&
        document.documentElement.scrollHeight === innerHeight,
    ),
  ).toBe(true)
  expect(await page.pageErrors()).toEqual([])
  await page.getByRole('button', { name: 'Leave arena' }).click()
})
