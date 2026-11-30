import { expect, test } from '@playwright/test'

test('renders a healthy full-viewport canvas at the device size', async ({ page }, testInfo) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Observation Field' })).toBeVisible()
  await expect(page.getByText('Server online', { exact: true }).first()).toBeVisible()
  await expect(page.getByText('Engine ready', { exact: true }).first()).toBeVisible()
  const canvas = page.locator('canvas')
  await expect(canvas).toBeVisible()
  const layout = await canvas.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    return {
      viewport: [window.innerWidth, window.innerHeight],
      canvas: [rect.x, rect.y, rect.width, rect.height],
      document: [document.documentElement.scrollWidth, document.documentElement.scrollHeight],
    }
  })
  expect(layout.canvas).toEqual([0, 0, ...layout.viewport])
  expect(layout.document).toEqual(layout.viewport)
  expect(errors).toEqual([])
  await page.screenshot({ path: testInfo.outputPath('observation-field.png') })
})

test('controls adjust the camera and toggle development diagnostics', async ({ page }) => {
  await page.goto('/')
  const zoom = page.getByLabel('Camera zoom', { exact: true })
  await expect(zoom).toHaveText('100%')
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
  await expect(zoom).toHaveText('125%')
  await page.getByRole('button', { name: 'Zoom out', exact: true }).click()
  await page.getByRole('button', { name: 'Zoom out', exact: true }).click()
  await expect(zoom).toHaveText('75%')
  await page.getByRole('button', { name: 'Reset view', exact: true }).click()
  await expect(zoom).toHaveText('100%')

  const diagnostics = page.getByRole('button', { name: 'Diagnostics', exact: true })
  const initiallyOpen = await diagnostics.getAttribute('aria-expanded')
  await diagnostics.click()
  await expect(diagnostics).toHaveAttribute('aria-expanded', String(initiallyOpen !== 'true'))
  await diagnostics.click()
  await expect(diagnostics).toHaveAttribute('aria-expanded', String(initiallyOpen === 'true'))
})

test('keeps the viewport usable when the health check fails', async ({ page }) => {
  await page.route('**/health', (route) => route.fulfill({ status: 503, body: 'Unavailable' }))
  await page.goto('/')
  await expect(page.getByText('Server offline', { exact: true }).first()).toBeVisible()
  await expect(page.locator('canvas')).toBeVisible()
})
