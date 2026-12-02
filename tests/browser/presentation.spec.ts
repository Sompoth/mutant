import { expect, test, type Page } from '@playwright/test'

const canvas = (page: Page) => page.locator('canvas[aria-label="Playable local specimen arena"]')
const field = (page: Page) => page.locator('.field-notification')
async function enter(page: Page) {
  await page.getByRole('button', { name: 'Play sandbox' }).click()
  await expect(canvas(page)).toBeVisible()
}
async function fits(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth === innerWidth &&
          document.documentElement.scrollHeight === innerHeight,
      ),
    )
    .toBe(true)
}
test.setTimeout(125_000)

test('captures the field, settings, live HUD and death at the stage gate sizes', async ({
  page,
}, info) => {
  const sizes =
    info.project.name === 'mobile'
      ? [[390, 844]]
      : [
          [1366, 768],
          [1920, 1080],
        ]
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width: width!, height: height! })
    const prefix = width + 'x' + height + '-'
    await page.goto('/')
    await expect(page.getByText('Engine ready', { exact: true })).toBeVisible()
    await fits(page)
    await page.screenshot({ path: info.outputPath(prefix + 'menu.png') })
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Field settings' })
    await expect(dialog).toBeVisible()
    await page.screenshot({ path: info.outputPath(prefix + 'settings.png') })
    await dialog.getByRole('button', { name: 'Close settings' }).click()
    await enter(page)
    await expect(page.getByLabel('Local rank')).toHaveText(/^#\d+$/)
    await expect(page.getByRole('img', { name: /Arena map/ })).toBeVisible()
    await expect(page.getByText('Ping N/A')).toBeVisible()
    await expect(page.getByLabel('Frame rate', { exact: true })).toHaveText(/^[1-9]\d*$/)
    await fits(page)
    await page.screenshot({ path: info.outputPath(prefix + 'play.png') })
    await page.getByRole('button', { name: 'Split cell' }).click()
    await expect(field(page)).toHaveText('Cell divided')
    await expect(page.locator('.merge-state')).toBeVisible()
    await page.screenshot({ path: info.outputPath(prefix + 'split.png') })
    await expect(field(page)).toHaveText('Cells recombined', { timeout: 25_000 })
    // Set the heading explicitly before placing a dummy along it on either viewport.
    await page.keyboard.down('ArrowRight')
    await expect
      .poll(async () => Number(await page.getByLabel('World X').textContent()))
      .toBeGreaterThan(6010)
    await page.keyboard.up('ArrowRight')
    await page.locator('.sandbox-tools summary').click()
    await page.getByRole('button', { name: 'Large dummy' }).click()
    await page.locator('.sandbox-tools summary').click()
    await page.keyboard.down('ArrowRight')
    const death = page.getByRole('dialog', { name: 'Specimen absorbed' })
    await expect(death).toBeVisible({ timeout: 15000 })
    await page.keyboard.up('ArrowRight')
    await fits(page)
    await page.screenshot({ path: info.outputPath(prefix + 'death.png') })
    await death.getByRole('button', { name: 'Play again' }).click()
    await expect(field(page)).toHaveText('Specimen spawned')
    await expect(page.getByLabel('Owned cells')).toHaveText('1')
  }
  expect(await page.pageErrors()).toEqual([])
})

test('applies and remembers presets and motion, honors the OS and keeps settings keys out of play', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  await enter(page)
  await expect(canvas(page)).toHaveAttribute('data-motion', 'reduced')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const quality = page.getByRole('combobox', { name: 'Graphics quality' }),
    motion = page.getByRole('combobox', { name: 'Motion', exact: true })
  for (const preset of ['medium', 'ultra', 'high', 'low']) {
    await quality.selectOption(preset)
    await expect(canvas(page)).toHaveAttribute('data-quality', preset)
  }
  await motion.selectOption('full')
  await expect(canvas(page)).toHaveAttribute('data-motion', 'full')
  await page.getByRole('button', { name: 'Close settings' }).focus()
  const x = page.locator('output[aria-label="World X"]')
  const initialX = await x.textContent()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('w')
  await expect(x).toHaveText(initialX!)
  await expect(page.locator('output[aria-label="Ejected pellets"]')).toHaveText('0')
  await expect(field(page)).not.toHaveText('Mass ejected')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Field settings' })).toHaveCount(0)
  await page.reload()
  await enter(page)
  await expect(canvas(page)).toHaveAttribute('data-quality', 'low')
  await expect(canvas(page)).toHaveAttribute('data-motion', 'full')
  expect(
    await canvas(page).evaluate(
      (c) =>
        c instanceof HTMLCanvasElement &&
        c.width >= c.clientWidth * 0.75 - 1 &&
        c.width <= c.clientWidth + 1,
    ),
  ).toBe(true)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await motion.selectOption('system')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(canvas(page)).toHaveAttribute('data-motion', 'full')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(canvas(page)).toHaveAttribute('data-motion', 'reduced')
  expect(await page.pageErrors()).toEqual([])
})

test('gates Web Audio on a gesture and controls real music and action voices independently', async ({
  page,
}) => {
  // Intercept the browser audio primitive. All game inputs still go through the public UI.
  await page.addInitScript(() => {
    const start = OscillatorNode.prototype.start
    const notes: number[] = []
    const levels = [0, 0],
      makeGain = BaseAudioContext.prototype.createGain
    let buses = 0
    BaseAudioContext.prototype.createGain = function () {
      const gain = makeGain.call(this)
      if (buses < 2) {
        const index = buses++,
          meter = this.createAnalyser()
        // Keep a complete short action cue available even between slow rendered frames.
        meter.fftSize = 32768
        gain.connect(meter)
        const samples = new Float32Array(meter.fftSize)
        setInterval(() => {
          meter.getFloatTimeDomainData(samples)
          let peak = levels[index]!
          for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
          levels[index] = peak
        }, 80)
      }
      return gain
    }
    Object.defineProperty(window, 'recordedPeakLevels', { value: levels })
    Object.defineProperty(window, 'recordedFrequencies', { value: notes })
    OscillatorNode.prototype.start = function (when?: number) {
      notes.push(this.frequency.value)
      return start.call(this, when)
    }
  })
  const count = () =>
    page.evaluate(() => Reflect.get(window, 'recordedFrequencies').length as number)
  await page.goto('/')
  await expect(page.getByText('Engine ready', { exact: true })).toBeVisible()
  expect(await count()).toBe(0)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const effects = page.getByRole('slider', { name: /Sound effects/ }),
    music = page.getByRole('slider', { name: /Ambient music/ })
  await effects.focus()
  await effects.press('Home')
  await music.focus()
  await music.press('End')
  await expect.poll(count).toBe(8)
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, 'recordedPeakLevels')[1] as number))
    .toBeGreaterThan(0.001)
  await page.getByRole('button', { name: 'Close settings' }).click()
  await enter(page)
  await page.getByRole('button', { name: 'Split cell' }).click()
  await expect(page.getByLabel('Owned cells')).toHaveText('2')
  expect(await count()).toBe(8)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await music.focus()
  await music.press('Home')
  await effects.focus()
  await effects.press('End')
  await page.getByRole('button', { name: 'Close settings' }).click()
  const before = await count()
  await page.getByRole('button', { name: 'Eject mass' }).click()
  await expect.poll(count).toBeGreaterThan(before)
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, 'recordedPeakLevels')[0] as number))
    .toBeGreaterThan(0.001)
  expect(await page.pageErrors()).toEqual([])
})
