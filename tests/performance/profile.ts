import os from 'node:os'
import { installBrowserProbe } from './browser-probe.js'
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
    const probe = window.arenaProbe
    if (probe) canvas.setAttribute('data-profile', '')
    const draws = probe?.draws ?? 0,
      commits = probe?.commits ?? 0,
      sockets = probe?.socketMs.length ?? 0,
      gpuSamples = probe?.gpuDrawMs.length ?? 0
    const intervals: number[] = []
    let maxParticles = 0,
      maxDrawn = 0,
      maxPool = 0
    const start = await new Promise<number>((resolve) => requestAnimationFrame(resolve))
    let previous = start
    while (previous - start < (probe ? 4000 : 8000)) {
      const now = await new Promise<number>((resolve) => requestAnimationFrame(resolve))
      maxParticles = Math.max(maxParticles, probe?.scene?.particles ?? 0)
      maxDrawn = Math.max(maxDrawn, probe?.scene?.drawn ?? 0)
      maxPool = Math.max(maxPool, probe?.scene?.pool ?? 0)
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
    const p95 = (list: number[]) =>
      list.length ? +list.sort((a, b) => a - b)[Math.floor(list.length * 0.95)]!.toFixed(3) : null
    const timing = {
      gpu,
      frames: frameCount,
      measuredMs: Math.round(measuredMs),
      rendererFps: +((frameCount * 1000) / measuredMs).toFixed(1),
      browserFps: +((intervals.length * 1000) / rafDuration).toFixed(1),
      p95FrameMs: +intervals[Math.floor(intervals.length * 0.95)]!.toFixed(1),
    }
    if (!probe) return timing
    return {
      ...timing,
      drawsPerFrame: +((probe.draws - draws) / frameCount).toFixed(1),
      textureBaseMiB: +(probe.textureBytes / 2 ** 20).toFixed(2),
      shaderCalls: probe.shaderCalls,
      shaderDispatchMs: +probe.shaderMs.toFixed(2),
      gpuDrawSamples: probe.gpuDrawMs.length - gpuSamples,
      gpuDrawP95Ms: p95(probe.gpuDrawMs.slice(gpuSamples)),
      reactCommits: probe.commits - commits,
      socketMessages: probe.socketMs.length - sockets,
      decodeAndDispatchP95Ms: p95(probe.socketMs.slice(sockets)),
      replicaOrWorldEntities: probe.scene?.entities,
      maxDrawn,
      maxParticles,
      maxPool,
    }
  })
}

async function startTrace(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  const collections: number[] = []
  cdp.on('Tracing.dataCollected', (data) => {
    for (const e of data.value)
      if (e.name === 'MinorGC' || e.name === 'MajorGC') collections.push(Number(e.dur ?? 0) / 1000)
  })
  await cdp.send('HeapProfiler.startSampling', {
    samplingInterval: 32768,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  })
  await cdp.send('Tracing.start', {
    categories: 'v8,devtools.timeline',
    transferMode: 'ReportEvents',
  })
  return async () => {
    const traceEnd = new Promise<void>((resolve) =>
      cdp.once('Tracing.tracingComplete', () => resolve()),
    )
    await cdp.send('Tracing.end')
    await traceEnd
    const heap = await cdp.send('Runtime.getHeapUsage')
    const sampled = await cdp.send('HeapProfiler.stopSampling')
    const allocMiB = sampled.profile.samples.reduce((n, s) => n + s.size, 0) / 2 ** 20
    await cdp.detach()
    return {
      heapMiB: +(heap.usedSize / 2 ** 20).toFixed(1),
      sampledAllocatedMiB: +allocMiB.toFixed(2),
      gcCount: collections.length,
      gcMs: +collections.reduce((a, b) => a + b, 0).toFixed(1),
    }
  }
}

const timingOnly = process.argv.includes('--timing-only')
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
      // tsx annotates locally named functions. Playwright executes these callbacks in a fresh realm.
      await page.addInitScript({
        content:
          'globalThis.__name = (value) => value;' +
          (timingOnly ? '' : '(' + installBrowserProbe.toString() + ')();'),
      })
      await page.goto(origin)
      await expect(page.getByText('Server online', { exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Diagnostics', exact: true })).toHaveCount(0)
      if (quality === 'low') {
        await page.getByRole('button', { name: 'Settings', exact: true }).click()
        await page.getByRole('combobox', { name: 'Graphics quality' }).selectOption('low')
        await page.getByRole('button', { name: 'Close settings' }).click()
      }
      await page.getByRole('button', { name: event ? 'Quick Play' : 'Play sandbox' }).click()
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
      const finishTrace = timingOnly ? undefined : await startTrace(page)
      await page.keyboard.down('ArrowRight')
      await page.keyboard.press('3')
      const result = await Promise.race([
        measure(page),
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error('Browser frame sampling timed out')), 15_000).unref()
        }),
      ])
      await page.keyboard.up('ArrowRight')
      const trace = await finishTrace?.()
      if ((await page.pageErrors()).length)
        throw new Error('Uncaught browser error during profiling')
      console.log(
        JSON.stringify({
          width,
          height,
          dpr,
          ...result,
          timingOnly,
          ...trace,
        }),
      )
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
