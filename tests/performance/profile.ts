import os from 'node:os'
import { installBrowserProbe } from './browser-probe.js'
import { chromium, webkit, devices, expect, type Browser, type Page } from '@playwright/test'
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
    canvas.setAttribute('data-profile', '')
    const timestamps: number[] = []
    const mark = () => timestamps.push(Number(document.timeline.currentTime ?? performance.now()))
    canvas.addEventListener('arena-profile', mark)
    const stalls: number[] = []
    const supportsTasks = PerformanceObserver.supportedEntryTypes.includes('longtask')
    const observer = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) stalls.push(e.duration)
    })
    if (supportsTasks) observer.observe({ type: 'longtask' })
    let timerTime = performance.now(),
      timerStalls = 0,
      timerDelayMaxMs = 0
    const timer = supportsTasks
      ? undefined
      : setInterval(() => {
          const now = performance.now(),
            late = Math.max(0, now - timerTime - 20)
          timerTime = now
          timerDelayMaxMs = Math.max(timerDelayMaxMs, late)
          if (late >= 50) timerStalls++
        }, 20)
    const uploads = probe?.textureUploads ?? 0,
      buffers = probe?.buffersCreated ?? 0,
      frees = probe?.buffersDeleted ?? 0,
      shaders = probe?.shaderCalls ?? 0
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
    canvas.removeEventListener('arena-profile', mark)
    canvas.removeAttribute('data-profile')
    for (const e of observer.takeRecords()) stalls.push(e.duration)
    observer.disconnect()
    clearInterval(timer)
    const gameIntervals = timestamps
      .slice(1)
      .map((t, i) => t - timestamps[i]!)
      .filter((ms) => ms > 0)
      .sort((a, b) => a - b)
    if (!gameIntervals.length) throw Error('No Pixi frame callbacks')
    const worst = gameIntervals.slice(-Math.ceil(gameIntervals.length * 0.01))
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
      rendererFps: +(
        (1000 * gameIntervals.length) /
        gameIntervals.reduce((a, b) => a + b, 0)
      ).toFixed(1),
      low1Fps: +((1000 * worst.length) / worst.reduce((a, b) => a + b, 0)).toFixed(1),
      gameP95Ms: p95(gameIntervals),
      maxFrameMs: +gameIntervals.at(-1)!.toFixed(1),
      longTasks: supportsTasks ? stalls.length : null,
      longestTaskMs: supportsTasks ? +Math.max(0, ...stalls).toFixed(1) : null,
      ...(supportsTasks ? {} : { timerStalls, timerDelayMaxMs: +timerDelayMaxMs.toFixed(1) }),
      resolution: +(canvas.width / canvas.clientWidth).toFixed(2),
      browserFps: +((intervals.length * 1000) / rafDuration).toFixed(1),
      p95FrameMs: +intervals[Math.floor(intervals.length * 0.95)]!.toFixed(1),
    }
    if (!probe) return timing
    return {
      ...timing,
      drawsPerFrame: +((probe.draws - draws) / frameCount).toFixed(1),
      textureBaseMiB: +(probe.textureBytes / 2 ** 20).toFixed(2),
      shaderCalls: probe.shaderCalls,
      steadyShaderCalls: probe.shaderCalls - shaders,
      textureUploads: probe.textureUploads - uploads,
      backingWrites: probe.backingWrites,
      sceneUpdateP95Ms: p95(probe.updateMs),
      frameSubmitP95Ms: p95(probe.submissionMs),
      buffersCreated: probe.buffersCreated - buffers,
      buffersDeleted: probe.buffersDeleted - frees,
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
      viewsCreated: probe.scene?.created,
      viewsReused: probe.scene?.reused,
    }
  })
}

async function startTrace(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  const metrics = async () =>
    Object.fromEntries(
      (await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]),
    )
  const initial = await metrics()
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
    const final = await metrics()
    await cdp.detach()
    return {
      heapMiB: +(heap.usedSize / 2 ** 20).toFixed(1),
      sampledAllocatedMiB: +allocMiB.toFixed(2),
      gcCount: collections.length,
      longestGcMs: +Math.max(0, ...collections).toFixed(2),
      mainTaskMs: +((final.TaskDuration! - initial.TaskDuration!) * 1000).toFixed(1),
      scriptMs: +((final.ScriptDuration! - initial.ScriptDuration!) * 1000).toFixed(1),
      layoutMs: +((final.LayoutDuration! - initial.LayoutDuration!) * 1000).toFixed(1),
      gcMs: +collections.reduce((a, b) => a + b, 0).toFixed(1),
    }
  }
}

const timingOnly = process.argv.includes('--timing-only')
const effects = process.argv.includes('--effects')
const phoneWebKit = process.argv.includes('--webkit')
const event = requestedWorldEvent(process.argv) ?? (effects ? 'golden-rain' : undefined)
let effectCounts: Record<string, number> = {}
let fixtureTick = -1
let liveWorld: Arena | undefined
const game = createGameServer({
  handleSignals: false,
  ...(event
    ? {
        arena: {
          populationTarget: 0,
          protectionSeconds: 0,
          onTick: (_ms: number, arena: Arena) => {
            if (!effects || fixtureTick < 0) return
            for (const e of arena.events) {
              const name = e.tool ?? e.kind
              effectCounts[name] = (effectCounts[name] ?? 0) + 1
            }
            const owner = arena.players.values().next().value
            if (!owner) return
            const age = arena.tick - fixtureTick
            if (age === 42 || age === 64 || age === 84) {
              const cell = owner.cells.values().next().value
              if (cell) {
                if (age === 64) arena.addHazard({ x: cell.x, y: cell.y })
                else arena.addFood({ x: cell.x, y: cell.y })
              }
            }
          },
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
    root: process.env.PROFILE_CLIENT_ROOT ?? 'apps/client',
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
  browser = phoneWebKit
    ? await webkit.launch()
    : await chromium.launch({
        ...(process.argv.includes('--software') ? {} : { channel: 'chromium' }),
        ...(process.argv.includes('--uncapped')
          ? { args: ['--disable-frame-rate-limit', '--disable-gpu-vsync'] }
          : {}),
      })
  const quality = ['low', 'medium', 'ultra'].find((q) => process.argv.includes('--' + q)) ?? 'high'
  console.log(
    JSON.stringify({
      cpu: os.cpus()[0]?.model,
      platform: os.platform(),
      node: process.version,
      engine: phoneWebKit ? 'WebKit' : 'Chromium',
      browserVersion: browser.version(),
      effects,
      quality,
      event: event ?? null,
    }),
  )
  for (const [width, height, dpr] of [
    [1366, 768, 1],
    [1920, 1080, 1],
    [390, 844, 2],
  ] as const) {
    if (process.argv.includes('--1080p') && width !== 1920) continue
    if ((phoneWebKit || process.argv.includes('--mobile')) && dpr !== 2) continue
    const page = await browser.newPage({
      ...(dpr === 2 ? devices[phoneWebKit ? 'iPhone 13' : 'Pixel 7'] : {}),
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
      if (quality !== 'high') {
        await page.getByRole('button', { name: 'Settings', exact: true }).click()
        await page.getByRole('combobox', { name: 'Graphics quality' }).selectOption(quality)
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
        if (effects) {
          arena.setPlayerMass(player.id, 640)
          player.species = 'predator'
          player.charges.predator = 3
          for (let i = 0; i < 20; i++) {
            const a = i * 2.399963,
              r = 240 + (i % 3) * 100,
              p = groupCenter(player)
            arena.addPlayer({ x: p.x + r * Math.cos(a), y: p.y + r * Math.sin(a) }, 80)
          }
        }
        await expect(page.getByLabel('World event', { exact: true })).toContainText('Active')
      }
      await page.waitForTimeout(700)
      const finishTrace = timingOnly || phoneWebKit ? undefined : await startTrace(page)
      await page.keyboard.down('ArrowRight')
      if (!effects) await page.keyboard.press('3')
      const controls = async () => {
        if (!effects) return
        fixtureTick = liveWorld!.tick
        effectCounts = {}
        await page.keyboard.press('Space')
        // Hold the left mouse button at the arena centre for a pellet stream.
        const box = (await page.locator('canvas').boundingBox())!
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await page.mouse.down()
        for (const key of ['Digit3', 'KeyQ', 'Digit2', 'Digit1']) {
          await page.waitForTimeout(380)
          await page.keyboard.press(key)
        }
        await page.waitForTimeout(900)
        await page.mouse.up()
      }
      const [result] = await Promise.all([
        Promise.race([
          measure(page),
          new Promise<never>((_, reject) => {
            setTimeout(() => reject(new Error('Browser frame sampling timed out')), 15_000).unref()
          }),
        ]),
        controls(),
      ])
      fixtureTick = -1
      await page.keyboard.up('ArrowRight')
      const trace = await finishTrace?.()
      const errors = await page.pageErrors()
      // WebKit reports the SDK's caught Node-headers constructor probe. Its browser retry
      // must deliver the complete action sequence over an open socket before it is classified.
      const sdkProbes = errors.filter(
        (e) =>
          phoneWebKit &&
          effects &&
          effectCounts.eject &&
          /Wrong protocol for WebSocket '\[object Object\]'/.test(e.message),
      )
      const failures = errors.filter((e) => !sdkProbes.includes(e))
      if (failures.length) throw new Error(failures.map((e) => e.stack ?? e.message).join('\n'))
      if (
        effects &&
        !['split', 'eject', 'feed', 'fracture', 'ability-start', 'dust', 'wave', 'disruptor'].every(
          (k) => effectCounts[k],
        )
      )
        throw Error('Action workload incomplete: ' + JSON.stringify(effectCounts))
      console.log(
        JSON.stringify({
          width,
          height,
          dpr,
          ...result,
          timingOnly,
          sdkProtocolProbes: sdkProbes.length,
          ...(effects ? { actions: effectCounts } : {}),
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
