import { expect, test, type Page } from '@playwright/test'

const stat = (page: Page, label: string) => page.locator('output[aria-label="' + label + '"]')
const value = async (page: Page, label: string) => Number(await stat(page, label).textContent())
const poll = { intervals: [80, 150, 250], timeout: 15_000 }
const toolsToggle = (page: Page) => page.locator('.sandbox-tools summary')

async function enter(page: Page) {
  await page.goto('/')
  await page.getByRole('button', { name: 'Play sandbox' }).click()
  await expect(page.locator('canvas[aria-label="Playable local specimen arena"]')).toBeVisible({
    timeout: 15_000,
  })
  await expect.poll(() => value(page, 'Arena tick'), poll).toBeGreaterThan(0)
}

async function waitTicks(page: Page, ticks: number) {
  const start = await value(page, 'Arena tick')
  await expect.poll(() => value(page, 'Arena tick'), poll).toBeGreaterThanOrEqual(start + ticks)
}

test('mouse steering survives buttons, a dialog and leaving the window until explicit keyboard release', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'Pointer and desktop focus behavior')
  await enter(page)
  const surface = page.getByLabel('Local arena controls')
  const box = await surface.boundingBox()
  if (!box) throw Error('Arena surface missing')
  const x = () => value(page, 'World X')
  const start = await x()
  await page.mouse.move(box.x + box.width * 0.74, box.y + box.height * 0.52)
  await expect.poll(x, poll).toBeGreaterThan(start + 25)
  const tools = page.getByRole('button', { name: 'Refill tools' })
  await tools.hover()
  const over = await x()
  await expect.poll(x, poll).toBeGreaterThan(over + 25)
  await tools.click()
  const dialog = page.getByRole('dialog', { name: 'Refill tools' })
  await expect(dialog).toBeVisible()
  const opened = await x()
  await page.mouse.move(-3, -3)
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await expect.poll(x, poll).toBeGreaterThan(opened + 25)
  await page.keyboard.press('Escape')
  await surface.focus()
  await page.keyboard.down('ArrowRight')
  await page.keyboard.up('ArrowRight')
  await waitTicks(page, 14)
  const stopped = await x()
  await waitTicks(page, 8)
  expect(await x()).toBe(stopped)
})

async function viewportFits(page: Page) {
  await expect
    .poll(
      () =>
        page.locator('canvas').evaluate((canvas) => {
          if (!(canvas instanceof HTMLCanvasElement)) return false
          const box = canvas.getBoundingClientRect()
          const ceiling = Math.min(2, window.devicePixelRatio)
          const floor = Math.min(ceiling, Math.max(1, ceiling * 0.5))
          const density = canvas.width / box.width
          return (
            box.x === 0 &&
            box.y === 0 &&
            box.width === innerWidth &&
            box.height === innerHeight &&
            density >= floor - 1 / box.width &&
            density <= ceiling + 1 / box.width &&
            Math.abs(canvas.height - box.height * density) <= 1 + box.height / box.width &&
            document.documentElement.scrollWidth === innerWidth &&
            document.documentElement.scrollHeight === innerHeight
          )
        }),
      poll,
    )
    .toBe(true)
}

test.setTimeout(70_000)
test.afterEach(async ({ page }) => {
  expect((await page.pageErrors()).map((error) => error.message)).toEqual([])
})

test('device steering feeds on the starter trail, consumes a dummy and brakes on release', async ({
  page,
}, info) => {
  await enter(page)
  await viewportFits(page)
  await page.screenshot({ path: info.outputPath('local-arena.png') })
  const mobile = info.project.name === 'mobile'
  const touch = mobile ? await page.context().newCDPSession(page) : undefined
  if (touch) {
    const stick = await page.getByRole('group', { name: 'Movement joystick' }).boundingBox()
    if (!stick) throw new Error('Expected a visible joystick')
    const x = stick.x + stick.width / 2,
      y = stick.y + stick.height / 2
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: x + stick.width * 0.38, y }],
    })
  } else {
    const { width, height } = page.viewportSize()!
    await page.mouse.move(width * 0.79, height / 2)
  }
  await expect.poll(() => value(page, 'Cells consumed'), poll).toBeGreaterThan(0)
  if (touch) {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await touch.detach()
  } else {
    await page.keyboard.press('ArrowRight')
  }
  const released = await value(page, 'World X')
  await waitTicks(page, 8)
  const stopped = await value(page, 'World X')
  expect(stopped).toBeGreaterThanOrEqual(released)
  await waitTicks(page, 8)
  expect(await value(page, 'World X')).toBe(stopped)
  expect(await value(page, 'Food eaten')).toBeGreaterThan(0)
  expect(await value(page, 'Player mass')).toBeGreaterThan(40)
  await page.setViewportSize(mobile ? { width: 844, height: 390 } : { width: 1024, height: 700 })
  await viewportFits(page)
  expect(await value(page, 'World X')).toBe(stopped)
  await page.getByRole('button', { name: 'Exit sandbox' }).click()
  await expect(page.getByRole('heading', { name: 'Observation Field' })).toBeVisible()
})

test('splits, ejects and naturally merges through the keyboard and touch actions', async ({
  page,
}, info) => {
  await enter(page)
  const desktop = info.project.name === 'desktop'
  if (desktop) await page.keyboard.press('Space')
  else await page.getByRole('button', { name: 'Split cell' }).tap()
  await expect(stat(page, 'Owned cells')).toHaveText('2')
  // Left click on the arena also ejects (see evolution.spec); the button keeps steering idle here.
  if (desktop) await page.getByRole('button', { name: 'Eject mass' }).click()
  else await page.getByRole('button', { name: 'Eject mass' }).tap()
  // A nearby hazard or dummy can absorb a pellet before the next HUD sample.
  await expect(page.locator('.field-notification')).toHaveText('Mass ejected')
  await expect(stat(page, 'Owned cells')).toHaveText('1', { timeout: 25_000 })
  if (desktop) {
    await page.getByLabel('Steering mode').selectOption('wasd')
    const y = await value(page, 'World Y')
    await page.keyboard.down('w')
    await expect.poll(() => value(page, 'World Y'), poll).toBeLessThan(y - 25)
    await page.keyboard.up('w')
    await waitTicks(page, 8)
    const stopped = await value(page, 'World Y')
    await page.getByRole('button', { name: 'Eject mass' }).click()
    await expect(page.locator('.field-notification')).toHaveText('Mass ejected')
    expect(await value(page, 'World Y')).toBe(stopped)
    await toolsToggle(page).click()
    const x = await value(page, 'World X')
    await page.keyboard.down('d')
    await expect.poll(() => value(page, 'World X'), poll).toBeGreaterThan(x + 20)
    await page.getByRole('spinbutton', { name: 'Seed' }).focus()
    const focusedX = await value(page, 'World X')
    await expect.poll(() => value(page, 'World X'), poll).toBeGreaterThan(focusedX + 20)
    await page.keyboard.up('d')
    await waitTicks(page, 8)
    const releasedX = await value(page, 'World X')
    await waitTicks(page, 8)
    expect(await value(page, 'World X')).toBe(releasedX)
  }
})

test('holds the eject button from first contact and stops on release or touch cancellation', async ({
  page,
  isMobile,
}) => {
  const epoch = new Date('2025-01-01T00:00:00Z')
  await page.clock.install({ time: epoch })
  await page.addInitScript(() => {
    localStorage.setItem('mutant.presentation.v1', JSON.stringify({ controls: 'wasd' }))
  })
  await enter(page)
  const box = await page.getByRole('button', { name: 'Eject mass' }).boundingBox()
  if (!box) throw Error('Missing eject control')
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2
  const touch = isMobile ? await page.context().newCDPSession(page) : undefined
  await page.clock.pauseAt(new Date(+epoch + 60_000))
  const before = await value(page, 'Player mass')
  if (touch) {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  } else {
    await page.mouse.move(x, y)
    await page.mouse.down()
  }
  await page.clock.runFor(80)
  expect(await value(page, 'Player mass')).toBe(before - 4)
  await page.clock.runFor(360)
  const held = await value(page, 'Player mass')
  expect(held).toBeLessThanOrEqual(before - 12)
  if (touch) {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
    await touch.detach()
  } else {
    await page.mouse.up()
  }
  await page.clock.runFor(600)
  expect(await value(page, 'Player mass')).toBe(held)
})

test('lab controls change the world, a hazard fractures a large cell, and seeded reset starts a new arena', async ({
  page,
}, info) => {
  await enter(page)
  await toolsToggle(page).click()
  const mass = page.getByRole('spinbutton', { name: 'Player mass' })
  await mass.fill('120')
  await mass.press('ArrowUp')
  await expect(mass).toHaveValue('121')
  await waitTicks(page, 5)
  expect(await value(page, 'World Y')).toBe(6000)
  await page.getByRole('button', { name: 'Set mass' }).click()
  await expect(page.getByText('Mass set.', { exact: true })).toBeVisible()
  await expect(stat(page, 'Player mass')).toHaveText(/^(120|121)$/)
  await page.getByRole('button', { name: 'Place food' }).click()
  await page.getByRole('button', { name: 'Small dummy' }).click()
  await page.getByRole('button', { name: 'Place hazard' }).click()
  await page.getByLabel('Collision bounds').check()
  await page.getByLabel('Spatial buckets').check()
  await toolsToggle(page).click()
  const diagnostics = page.getByLabel('Collision diagnostics')
  await diagnostics.check()
  const decision = page.getByLabel('Absorption decision')
  await expect(decision).toContainText('Host center / reach')
  await expect(decision).toContainText('Contact 1/')
  await page.getByRole('button', { name: 'Next contact' }).click()
  await expect(decision).toContainText('Contact 2/')
  await page.screenshot({ path: info.outputPath('absorption-diagnostics.png') })
  await diagnostics.uncheck()
  await page.getByLabel('Local arena controls').focus()
  await page.keyboard.down('ArrowRight')
  await expect.poll(() => value(page, 'Owned cells'), poll).toBeGreaterThan(1)
  await page.keyboard.up('ArrowRight')
  await page.screenshot({ path: info.outputPath('hazard-fracture.png') })
  await toolsToggle(page).click()
  await page.getByRole('spinbutton', { name: 'Seed' }).fill('888')
  await page.getByRole('button', { name: 'Reset arena' }).click()
  await expect(page.getByText('Seed 888', { exact: true })).toBeVisible()
  await expect(stat(page, 'Owned cells')).toHaveText('1')
  await expect(stat(page, 'Player mass')).toHaveText(/^(39|40)$/)
  expect(await value(page, 'World X')).toBe(6000)
  expect(await value(page, 'Food eaten')).toBe(0)
})

test('plays locally through two deaths and respawns while the server is unavailable', async ({
  page,
  isMobile,
}, info) => {
  await page.route('**/health', (route) => route.fulfill({ status: 503, body: 'Unavailable' }))
  await enter(page)
  await expect(page.getByText('Server offline', { exact: true }).first()).toBeVisible()
  if (!isMobile) await page.getByLabel('Steering mode').selectOption('wasd')
  for (let life = 0; life < 2; life++) {
    // A new life can pass completely through the dummy while its spawn shield is active.
    if (life) await expect(page.getByText(/^Spawn shield ·/)).toHaveCount(0, { timeout: 8000 })
    // Lab tools place the dummy along the last aim. Establish the heading on each fresh spawn.
    await page.keyboard.down('ArrowRight')
    await waitTicks(page, 2)
    await page.keyboard.up('ArrowRight')
    await toolsToggle(page).click()
    await page.getByRole('button', { name: 'Large dummy' }).click()
    await toolsToggle(page).click()
    const approach = { x: await value(page, 'World X'), y: await value(page, 'World Y') }
    await page.keyboard.down('ArrowRight')
    const summary = page.getByRole('dialog', { name: 'Specimen absorbed' })
    await expect(summary).toBeVisible({ timeout: 15_000 })
    await page.keyboard.up('ArrowRight')
    const deathTick = await value(page, 'Arena tick')
    await waitTicks(page, 5)
    if (!life) {
      await page.screenshot({ path: info.outputPath('death-summary.png') })
      await toolsToggle(page).click()
      await page.getByRole('button', { name: 'Reset arena' }).click({ trial: true })
      await toolsToggle(page).click()
    }
    await summary.getByRole('button', { name: 'Play again' }).click()
    await expect(summary).toHaveCount(0)
    await expect(stat(page, 'Owned cells')).toHaveText('1')
    expect(await value(page, 'Player mass')).toBeGreaterThanOrEqual(39)
    expect(
      Math.hypot(
        (await value(page, 'World X')) - approach.x,
        (await value(page, 'World Y')) - approach.y,
      ),
    ).toBeGreaterThan(2000)
    expect(await value(page, 'Arena tick')).toBeGreaterThan(deathTick)
    expect(await value(page, 'World X')).not.toBe(6000)
  }
})
