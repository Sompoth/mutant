/**
 * Live interaction check with two independent Chromium guests in one private room without AI.
 * Guest A forages, ejects and splits while guest B watches. Reads the player-facing F3 panel for
 * local prediction confirmation and rejection counts. PLAYTEST_BASE_URL selects the deployment.
 */
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium, expect, type Page } from '@playwright/test'

const origin = process.env.PLAYTEST_BASE_URL ?? 'https://playmutant.io'
const browser = await chromium.launch()
const errors: string[] = []
try {
  const contexts = await Promise.all(
    [0, 1].map(() => browser.newContext({ viewport: { width: 1366, height: 768 } })),
  )
  const [a, b] = (await Promise.all(contexts.map((c) => c.newPage()))) as [Page, Page]
  for (const page of [a, b]) page.on('pageerror', (e) => errors.push(e.message))
  // A private room without AI keeps the measurement about the guest's own interactions.
  await a.goto(origin + '/?playtest=internal')
  await a.getByLabel('Guest name').fill('QA live host')
  await a.getByRole('button', { name: 'Create private room' }).click()
  await a.getByLabel('AI opponents').uncheck()
  await a.getByLabel('Human capacity').fill('2')
  await a.getByRole('button', { name: 'Create arena' }).click()
  await a.getByRole('button', { name: 'Room & invite' }).click()
  const invite = await a.getByLabel('Invitation link').inputValue()
  await a.getByRole('button', { name: 'Close dialog' }).click()
  await b.goto(invite)
  const join = b.getByRole('dialog', { name: 'Join room' })
  await join.getByLabel('Guest name').fill('QA live guest')
  await join.getByRole('button', { name: 'Join arena' }).click()
  for (const page of [a, b])
    await expect(page.getByLabel('Owned cells')).toHaveText('1', { timeout: 30000 })
  await expect(a.getByLabel('Connected players')).toHaveText('2', { timeout: 15000 })
  await expect(b.getByLabel('Room ID')).toHaveText((await a.getByLabel('Room ID').textContent())!)
  await a.getByRole('button', { name: 'Network diagnostics' }).click()
  const panel = a.getByRole('complementary', { name: 'Network diagnostics' })
  const read = async (key: string) =>
    (await panel
      .locator('div')
      .filter({ has: a.getByText(key, { exact: true }) })
      .locator('dd')
      .textContent()) ?? ''
  await a.getByLabel('Online arena controls').focus()
  for (const [key, ms] of [
    ['ArrowRight', 3500],
    ['ArrowDown', 2500],
    ['ArrowLeft', 3500],
    ['ArrowUp', 2500],
  ] as const) {
    await a.keyboard.down(key)
    await wait(ms)
    await a.keyboard.up(key)
  }
  const food = Number(await a.getByLabel('Food eaten').textContent())
  const box = (await a.getByLabel('Online arena controls').boundingBox())!
  for (let i = 0; i < 3; i++) {
    // Eject is on the left mouse button.
    await a.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await wait(400)
  }
  await a.keyboard.press('Space')
  await wait(2500)
  const counts = (await read('Predictions confirmed / rejected')).split(' / ').map(Number)
  const result = {
    origin,
    room: await a.getByLabel('Room ID').textContent(),
    connected: await b.getByLabel('Connected players').textContent(),
    rtt: await read('WebSocket RTT'),
    foodEaten: food,
    cellsAfterSplit: await a.getByLabel('Owned cells').textContent(),
    confirmation: await read('Prediction confirmation'),
    confirmed: counts[0],
    rejected: counts[1],
    pending: await read('Predicted actions pending'),
    correction: await read('Correction'),
    pageErrors: errors.length,
  }
  await mkdir('.tools/live', { recursive: true })
  await a.screenshot({ path: '.tools/live/interactions-a.png' })
  await b.screenshot({ path: '.tools/live/interactions-b.png' })
  console.info(JSON.stringify(result))
  assert(food > 0, 'guest should forage')
  assert((result.confirmed ?? 0) >= food, 'every eaten nutrient confirms a prediction')
  assert.equal(errors.length, 0)
} finally {
  await browser.close()
}
