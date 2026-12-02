import assert from 'node:assert/strict'
import { createHash, X509Certificate } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { connect } from 'node:tls'
import { chromium, devices, expect as playwrightExpect, webkit, type Page } from '@playwright/test'
import { arenaConfig, sandboxConfig } from '@mutant-io/game-config'

const origin = new URL(process.env.PLAYTEST_BASE_URL || 'https://localhost:18443')
assert.equal(origin.protocol, 'https:')
const expect = playwrightExpect.configure({ timeout: 20000 })
const webKitTouch = process.argv.includes('--webkit-touch')
const output = join('.tools', 'stage10', origin.hostname, ...(webKitTouch ? ['webkit-touch'] : []))
await mkdir(output, { recursive: true })
const args: string[] = []
const engineReadyMs: Record<string, number> = {}
const liveDiagnostics: Record<string, Record<string, string>> = {}
// Trust the single rehearsal leaf only after Node validates its hostname and the supplied test CA.
if (origin.hostname === 'localhost') {
  const leaf = await new Promise<Buffer>((resolve, reject) => {
    const socket = connect(
      { host: origin.hostname, port: Number(origin.port), servername: origin.hostname },
      () => {
        const cert = socket.getPeerCertificate()
        socket.end()
        resolve(cert.raw)
      },
    )
    socket.once('error', reject)
  })
  const key = new X509Certificate(leaf).publicKey.export({ type: 'spki', format: 'der' })
  args.push(
    '--ignore-certificate-errors-spki-list=' + createHash('sha256').update(key).digest('base64'),
  )
}
const browser = await chromium.launch({ args })
const desktop = await browser.newContext({ viewport: { width: 1366, height: 768 } })
const touchBrowser = webKitTouch ? await webkit.launch() : browser
const mobile = await touchBrowser.newContext({
  ...(webKitTouch ? devices['iPhone 13'] : {}),
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 2,
})
const webKitFallbacks: string[] = []
if (webKitTouch)
  await mobile.addInitScript(() => {
    const events: string[] = []
    Object.defineProperty(window, 'fieldRuntimeErrors', { value: events })
    window.addEventListener('error', (e) => events.push(e.message))
    window.addEventListener('unhandledrejection', (e) => events.push(String(e.reason)))
  })
const a = await desktop.newPage(),
  b = await mobile.newPage()
const errors: string[] = [],
  sockets: string[] = []
for (const page of [a, b]) {
  page.on('pageerror', (err) => {
    // WebKit also reports this caught exception from the SDK's Node-headers feature detection.
    if (
      webKitTouch &&
      page === b &&
      err.message === "Wrong protocol for WebSocket '[object Object]'"
    )
      webKitFallbacks.push(err.message)
    else errors.push(err.name + ': ' + err.message)
  })
  page.on('websocket', (ws) => sockets.push(new URL(ws.url()).protocol))
}
async function shot(page: Page, name: string) {
  assert.equal(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth === innerWidth &&
        document.documentElement.scrollHeight === innerHeight,
    ),
    true,
  )
  await page.screenshot({ path: join(output, name + '.png') })
}
try {
  for (const [page, label] of [
    [a, 'desktop'],
    [b, 'mobile'],
  ] as const) {
    const started = performance.now()
    await page.goto(origin.origin + '/?playtest=internal')
    await expect(page.getByText('Engine ready', { exact: true })).toBeVisible({ timeout: 45000 })
    engineReadyMs[label] = Math.round(performance.now() - started)
    await expect(page.getByText('Server online', { exact: true })).toBeVisible()
    await shot(page, label + '-lobby')
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByLabel('Share anonymous playtest activity').check()
    await page.getByRole('button', { name: 'Close settings' }).click()
  }
  await a.getByLabel('Guest name').fill('Release host')
  await a.getByRole('button', { name: 'Create private room' }).click()
  await a.getByLabel('AI opponents').uncheck()
  await a.getByLabel('Human capacity').fill('2')
  await a.getByLabel('Password (optional)').fill('field-check')
  await a.getByRole('button', { name: 'Create arena' }).click()
  await a.getByRole('button', { name: 'Room & invite' }).click()
  const invite = await a.getByLabel('Invitation link').inputValue()
  assert.equal(new URL(invite).origin, origin.origin)
  await a.getByRole('button', { name: 'Close dialog' }).click()
  await b.goto(invite)
  const joinDialog = b.getByRole('dialog', { name: 'Join room' })
  await joinDialog.getByLabel('Guest name').fill('Release guest')
  await joinDialog.getByLabel('Room password').fill('incorrect')
  await joinDialog.getByRole('button', { name: 'Join arena' }).click()
  await expect(joinDialog.getByRole('alert')).toContainText('Incorrect room password')
  await joinDialog.getByLabel('Room password').fill('field-check')
  await joinDialog.getByRole('button', { name: 'Join arena' }).click()
  await expect(b.getByLabel('Playable online specimen arena')).toBeVisible()
  await expect(a.getByLabel('Connected players')).toHaveText('2')
  await expect(b.getByLabel('Connected players')).toHaveText('2')
  await expect(b.getByLabel('Room ID')).toHaveText((await a.getByLabel('Room ID').textContent())!)
  for (const [page, label] of [
    [a, 'desktop'],
    [b, 'mobile'],
  ] as const) {
    await expect(page.getByLabel('Playable online specimen arena')).toBeVisible()
    await expect(page.getByText('AI diagnostics', { exact: true })).toHaveCount(0)
    await expect(page.getByText('Event tools', { exact: true })).toHaveCount(0)
    await shot(page, label + '-online')
    await page.getByRole('button', { name: 'Network diagnostics' }).click()
    const diagnostics = page.getByRole('complementary', { name: 'Network diagnostics' })
    for (const [key, unit] of [
      ['WebSocket RTT', 'ms'],
      ['Server ticks', 'Hz'],
      ['Snapshot payload', 'B'],
    ]) {
      await expect(
        diagnostics.locator('div').filter({ has: page.getByText(key!, { exact: true }) }),
      ).toContainText(new RegExp('\\d+ ' + unit))
    }
    const rows = () =>
      diagnostics
        .locator('dl')
        .evaluate((dl) =>
          Object.fromEntries(
            [...dl.querySelectorAll('div')].map((row) => [
              row.querySelector('dt')!.textContent!,
              row.querySelector('dd')!.textContent!,
            ]),
          ),
        )
    const measured = [
      'Client frames',
      'Frame time',
      'WebSocket RTT',
      'Arrival jitter',
      'Server ticks',
      'Tick work',
      'Snapshots',
      'Inbound / outbound',
      'Pending inputs',
      'Predicted actions pending',
      'Correction',
      'Buffer underruns',
      'Socket queue',
      'Visible entities',
    ]
    await expect
      .poll(async () => {
        const sampled = await rows()
        return measured.filter((key) => !sampled[key] || sampled[key]!.includes('—'))
      })
      .toEqual([])
    liveDiagnostics[label] = await rows()
    await shot(page, label + '-diagnostics')
    await diagnostics.getByRole('button', { name: 'Close network diagnostics' }).click()
  }
  const actorX = a.getByLabel('World X')
  const startX = Number(await actorX.textContent())
  const direction = startX < arenaConfig.size / 2 ? 1 : -1
  const observer = b.locator('svg circle[aria-label="Release host"]')
  await expect(observer).toBeAttached()
  const remoteX = Number(await observer.getAttribute('cx'))
  await a.getByLabel('Online arena controls').focus()
  const key = direction > 0 ? 'ArrowRight' : 'ArrowLeft'
  await a.keyboard.down(key)
  try {
    await expect
      .poll(async () => direction * (Number(await actorX.textContent()) - startX))
      .toBeGreaterThan(45)
  } finally {
    await a.keyboard.up(key)
  }
  await expect
    .poll(async () => direction * (Number(await observer.getAttribute('cx')) - remoteX))
    .toBeGreaterThan(0.2)
  await a.getByRole('button', { name: 'Ability shop', exact: true }).click()
  const shop = a.getByRole('region', { name: 'Ability shop' })
  await expect(shop.getByRole('button', { name: 'Buy Rapid Dash' })).toBeVisible()
  await shop.getByRole('button', { name: 'Close ability choices' }).click()
  await a.getByRole('button', { name: 'Split cell' }).click()
  await expect(a.getByLabel('Owned cells')).toHaveText('2')
  await expect(observer).toHaveText(/2 cells/)
  await b.getByRole('button', { name: 'Split cell' }).tap()
  await expect(b.getByLabel('Owned cells')).toHaveText('2')
  await expect(a.locator('svg circle[aria-label="Release guest"]')).toHaveText(/2 cells/)
  const touchSamples = webKitTouch
    ? await b.locator('canvas').evaluate(async (canvas) => {
        if (!(canvas instanceof HTMLCanvasElement)) throw Error('Missing mobile arena canvas')
        const samples: number[] = []
        const controller = new AbortController()
        const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
        const ext = gl?.getExtension('WEBGL_debug_renderer_info')
        const renderer = ext
          ? String(gl!.getParameter(ext.UNMASKED_RENDERER_WEBGL))
          : gl
            ? 'WebGL (masked)'
            : 'Canvas'
        const stalls: number[] = []
        const monitor = PerformanceObserver.supportedEntryTypes.includes('longtask')
          ? new PerformanceObserver((list) =>
              stalls.push(...list.getEntries().map((e) => e.duration)),
            )
          : undefined
        monitor?.observe({ type: 'longtask' })
        canvas.addEventListener('arena-profile', () => samples.push(performance.now()), {
          signal: controller.signal,
        })
        canvas.setAttribute('data-profile', '')
        try {
          await new Promise((resolve) => setTimeout(resolve, 6000))
        } finally {
          monitor?.disconnect()
          canvas.removeAttribute('data-profile')
          controller.abort()
        }
        if (samples.length < 10) throw Error('Too few measured mobile frames')
        return { renderer, samples, longTasks: monitor ? stalls.length : null }
      })
    : undefined
  function summarizeTouch(sample: NonNullable<typeof touchSamples>) {
    const { samples, renderer, longTasks } = sample
    const gaps = samples
        .slice(1)
        .map((v, i) => v - samples[i]!)
        .sort((a, b) => a - b),
      slow = gaps.slice(-Math.ceil(gaps.length * 0.01))
    const round = (n: number) => +n.toFixed(2)
    return {
      renderer,
      longTasks,
      frames: samples.length,
      averageFps: round((1000 * gaps.length) / (samples.at(-1)! - samples[0]!)),
      low1Fps: round((1000 * slow.length) / slow.reduce((a, b) => a + b, 0)),
      p95Ms: round(gaps[Math.ceil(0.95 * gaps.length) - 1]!),
    }
  }
  const touchRendering = touchSamples ? summarizeTouch(touchSamples) : undefined
  for (const page of [a, b]) await page.getByRole('button', { name: 'Leave arena' }).click()
  for (const [page, label] of [
    [a, 'desktop'],
    [b, 'mobile'],
  ] as const) {
    await page.getByRole('button', { name: 'Play sandbox' }).click()
    await expect(page.getByLabel('Playable local specimen arena')).toBeVisible()
    await expect(page.getByText('Lab tools', { exact: true })).toHaveCount(0)
    // Align with the seeded starting predator using the normal HUD coordinates on either viewport.
    const targetY = arenaConfig.size / 2 + sandboxConfig.threatOffsetY
    const worldY = page.getByLabel('World Y')
    for (let i = 0; i < 12; i++) {
      const error = targetY - Number(await worldY.textContent())
      if (Math.abs(error) < 12) break
      const key = error > 0 ? 'ArrowDown' : 'ArrowUp'
      await page.keyboard.down(key)
      await page.waitForTimeout(Math.max(35, Math.min(180, Math.abs(error) * 3)))
      await page.keyboard.up(key)
      await page.waitForTimeout(650)
    }
    expect(Math.abs(targetY - Number(await worldY.textContent()))).toBeLessThan(18)
    await page.keyboard.down('ArrowLeft')
    const death = page.getByRole('dialog', { name: 'Specimen absorbed' })
    try {
      await expect(death).toBeVisible({ timeout: 9000 })
    } finally {
      await page.keyboard.up('ArrowLeft')
    }
    await shot(page, label + '-death')
    await death.getByRole('button', { name: 'Play again' }).click()
    await expect(page.getByLabel('Owned cells')).toHaveText('1')
  }
  assert.ok(sockets.length >= 2 && sockets.every((s) => s === 'wss:'))
  const windowErrors = webKitTouch
    ? await b.evaluate(() => Reflect.get(window, 'fieldRuntimeErrors') as string[])
    : []
  console.info(
    JSON.stringify({
      origin: origin.origin,
      chromium: browser.version(),
      touchEngine: { name: touchBrowser.browserType().name(), version: touchBrowser.version() },
      touchSplitObserved: true,
      ...(touchRendering ? { touchRendering } : {}),
      engineReadyMs,
      independentBrowserContexts: 2,
      secureSockets: sockets.length,
      privateInvite: true,
      remoteMovement: true,
      remoteSplit: true,
      inPlayShop: true,
      wrongPasswordRejected: true,
      split: true,
      liveDiagnostics,
      deathAndRespawn: true,
      screenshots: output,
      pageErrors: errors.length,
      ...(webKitTouch ? { caughtSdkFallbackReports: webKitFallbacks.length, windowErrors } : {}),
    }),
  )
  assert.deepEqual(errors, [])
  assert.deepEqual(windowErrors, [])
} catch (error) {
  for (const [label, page] of [
    ['desktop', a],
    ['mobile', b],
  ] as const) {
    console.error(label, {
      engineReadyMs: engineReadyMs[label],
      alerts: await page.getByRole('alert').allTextContents(),
      sockets: sockets.length,
    })
  }
  throw error
} finally {
  if (touchBrowser !== browser) await touchBrowser.close()
  await browser.close()
}
