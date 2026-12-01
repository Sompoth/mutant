import os from 'node:os'
import { chromium, expect, type Browser, type Page } from '@playwright/test'
import { preview, type PreviewServer } from 'vite'
import { requestedWorldEvent } from './event-option.js'
import { publicWorld } from '../../apps/server/src/arena-room.js'
import { groupCenter, ticksFor, type Arena } from '@mutant-io/simulation'
import { createGameServer } from '../../apps/server/src/server.js'

async function measure(page: Page) {
  return page.evaluate(async () => {
    const canvas = document.querySelector('canvas')
    const output = document.querySelector<HTMLOutputElement>('output[aria-label="Frame rate"]')
    if (!canvas || !output) throw new Error('Missing arena instrumentation')
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
    const info = gl?.getExtension('WEBGL_debug_renderer_info')
    const gpu = info
      ? String(gl?.getParameter(info.UNMASKED_RENDERER_WEBGL))
      : 'Canvas or masked renderer'
    const frames = Number(output.dataset.frames),
      elapsed = Number(output.dataset.elapsedMs)
    const intervals: number[] = []
    const start = await new Promise<number>((resolve) => requestAnimationFrame(resolve))
    let previous = start
    while (previous - start < 4000) {
      const now = await new Promise<number>((resolve) => requestAnimationFrame(resolve))
      intervals.push(now - previous)
      previous = now
    }
    const endFrames = Number(output.dataset.frames),
      endMs = Number(output.dataset.elapsedMs)
    const frameCount = endFrames - frames,
      measuredMs = endMs - elapsed
    if (frameCount <= 0 || measuredMs <= 0) throw new Error('Renderer stopped during measurement')
    const rafDuration = intervals.reduce((a, b) => a + b, 0)
    intervals.sort((a, b) => a - b)
    return {
      gpu,
      frames: frameCount,
      measuredMs: Math.round(measuredMs),
      rendererFps: +((frameCount * 1000) / measuredMs).toFixed(1),
      browserFps: +((intervals.length * 1000) / rafDuration).toFixed(1),
      p95FrameMs: +intervals[Math.floor(intervals.length * 0.95)]!.toFixed(1),
    }
  })
}

const event = requestedWorldEvent(process.argv)
let liveWorld: Arena | undefined
const game = createGameServer({
  handleSignals: false,
  ...(event
    ? {
        arena: {
          populationTarget: 0,
          protectionSeconds: 0,
          createWorld: () => {
            liveWorld = publicWorld(1701)
            return liveWorld
          },
        },
      }
    : {}),
})
let browser: Browser | undefined, site: PreviewServer | undefined
try {
  await game.multiplayer.listen(0, '127.0.0.1')
  const address = game.httpServer.address()
  if (!address || typeof address === 'string') throw new Error('Missing server port')
  site = await preview({
    root: 'apps/client',
    configFile: false,
    preview: {
      host: '127.0.0.1',
      port: 0,
      strictPort: true,
      proxy: {
        '/health': 'http://127.0.0.1:' + address.port,
        '/arena-net': {
          target: 'http://127.0.0.1:' + address.port,
          ws: true,
          rewrite: (path) => path.replace(/^\/arena-net/, ''),
        },
      },
    },
  })
  const origin = site.resolvedUrls?.local[0]
  if (!origin) throw new Error('Missing production preview URL')
  browser = await chromium.launch(
    process.argv.includes('--software') ? {} : { channel: 'chromium' },
  )
  const quality = process.argv.includes('--low') ? 'low' : 'high'
  console.log(
    JSON.stringify({
      cpu: os.cpus()[0]?.model,
      platform: os.platform(),
      node: process.version,
      chromium: browser.version(),
      quality,
      event: event ?? null,
    }),
  )
  for (const [width, height, dpr] of [
    [1366, 768, 1],
    [1920, 1080, 1],
    [390, 844, 2],
  ] as const) {
    const page = await browser.newPage({
      viewport: { width, height },
      deviceScaleFactor: dpr,
      isMobile: dpr === 2,
      hasTouch: dpr === 2,
    })
    try {
      page.setDefaultTimeout(15_000)
      await page.goto(origin)
      await expect(page.getByText('Server online', { exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Diagnostics', exact: true })).toHaveCount(0)
      if (quality === 'low') {
        await page.getByRole('button', { name: 'Settings', exact: true }).click()
        await page.getByRole('combobox', { name: 'Graphics quality' }).selectOption('low')
        await page.getByRole('button', { name: 'Close settings' }).click()
      }
      await page.getByRole('button', { name: event ? 'Play online' : 'Play sandbox' }).click()
      await expect(page.getByLabel('Frame rate', { exact: true })).toHaveText(/^[1-9]\d*$/)
      await expect(page.locator('.sandbox-tools, .event-tools')).toHaveCount(0)
      if (event) {
        await expect(page.getByLabel('Owned cells')).toHaveText('1')
        const arena = liveWorld,
          player = arena?.players.values().next().value
        if (!arena || !player || !arena.worldEvents.trigger(arena, event, groupCenter(player)))
          throw Error('Could not start the profile event')
        const warm = arena.worldEvents.state.until + ticksFor(8)
        while (arena.tick < warm) arena.step()
        await expect(page.getByLabel('World event', { exact: true })).toContainText('Active')
      }
      await page.keyboard.down('ArrowRight')
      const result = await Promise.race([
        measure(page),
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error('Browser frame sampling timed out')), 15_000).unref()
        }),
      ])
      await page.keyboard.up('ArrowRight')
      if ((await page.pageErrors()).length)
        throw new Error('Uncaught browser error during profiling')
      console.log(JSON.stringify({ width, height, dpr, ...result }))
      if (event) await page.getByRole('button', { name: 'Leave arena' }).click()
    } finally {
      await page.close()
    }
  }
} finally {
  await browser?.close()
  await site?.close()
  await game.multiplayer.gracefullyShutdown(false)
}
