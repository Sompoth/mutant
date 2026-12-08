import assert from 'node:assert/strict'
import { fork, type ChildProcess } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium, expect, type Page } from '@playwright/test'
import { preview } from 'vite'
import { ArenaPeer } from '../../apps/server/test/peer.js'
import { botConfig, simulationConfig } from '@mutant-io/game-config'

interface Sample {
  time: number
  drawn: number
}
interface RenderProbe {
  samples: Sample[]
  stalls: number[]
  readonly hardware: string
}
declare global {
  interface Window {
    capacityProbe: RenderProbe
  }
}
type Reply = { kind: string; port?: number; [key: string]: unknown }
function reply(child: ChildProcess, kind: string, send?: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => fail(Error('Timed out waiting for host ' + kind)), 25000)
    const done = () => {
      clearTimeout(timer)
      child.off('message', receive)
      child.off('exit', exit)
      child.off('error', fail)
    }
    const fail = (err: Error) => {
      done()
      reject(err)
    }
    const exit = (code: number | null) => fail(Error('Host exited before ' + kind + ': ' + code))
    const receive = (m: Reply) => {
      if (m.kind === kind) {
        done()
        resolve(m)
      }
    }
    child.on('message', receive)
    child.once('exit', exit)
    child.once('error', fail)
    if (send) child.send(send)
  })
}
async function attachRender(page: Page) {
  await page.locator('canvas').evaluate((canvas) => {
    if (!(canvas instanceof HTMLCanvasElement)) throw Error('Missing arena canvas')
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
    const ext = gl?.getExtension('WEBGL_debug_renderer_info')
    const p: RenderProbe = {
      samples: [],
      stalls: [],
      hardware: ext
        ? String(gl!.getParameter(ext.UNMASKED_RENDERER_WEBGL))
        : gl
          ? 'WebGL (masked)'
          : 'Canvas',
    }
    window.capacityProbe = p
    canvas.setAttribute('data-profile', '')
    canvas.addEventListener('arena-profile', (e) => {
      p.samples.push({
        time: performance.now(),
        drawn: (e as CustomEvent<{ drawn: number }>).detail.drawn,
      })
    })
    if (PerformanceObserver.supportedEntryTypes.includes('longtask'))
      new PerformanceObserver((list) =>
        p.stalls.push(...list.getEntries().map((e) => e.duration)),
      ).observe({ type: 'longtask' })
  })
}
function summarizeRender({ samples, stalls, hardware }: RenderProbe) {
  const gaps = samples
    .slice(1)
    .map((s, i) => s.time - samples[i]!.time)
    .sort((a, b) => a - b)
  assert(gaps.length >= 50, 'Too few rendered frames')
  const worst = gaps.slice(-Math.ceil(gaps.length * 0.01))
  const round = (n: number) => +n.toFixed(2)
  return {
    frames: samples.length,
    fps: round((1000 * gaps.length) / (samples.at(-1)!.time - samples[0]!.time)),
    low1Fps: round((1000 * worst.length) / worst.reduce((sum, n) => sum + n, 0)),
    p95Ms: round(gaps[Math.ceil(0.95 * gaps.length) - 1]!),
    maxFrameMs: round(gaps.at(-1)!),
    stalls: stalls.length,
    maxStallMs: stalls.length ? Math.max(...stalls) : null,
    drawnMin: Math.min(...samples.map((s) => s.drawn)),
    drawnMax: Math.max(...samples.map((s) => s.drawn)),
    hardware,
  }
}
const counts = (process.argv.find((a) => a.startsWith('--counts='))?.slice(9) ?? '1,2,10,25,50')
  .split(',')
  .map(Number)
const seconds = Number(process.argv.find((a) => a.startsWith('--seconds='))?.slice(10) ?? 15)
assert(
  counts.every((n) => Number.isInteger(n) && n >= 1 && n <= 50) && seconds >= 5 && seconds <= 120,
)
const label = process.env.PROFILE_LABEL ?? 'current'
const reference = process.env.PROFILE_CLIENT_DIST
const browser = await chromium.launch({
  channel: 'chromium',
  args: [
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
  ],
})
const rows: unknown[] = []
try {
  for (const count of counts) {
    const child = fork(fileURLToPath(new URL('./capacity-host.ts', import.meta.url)), [], {
      execArgv: process.execArgv,
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    })
    const peers: ArenaPeer[] = [],
      contexts: Awaited<ReturnType<typeof browser.newContext>>[] = [],
      pages: Page[] = []
    let site: Awaited<ReturnType<typeof preview>> | undefined,
      drive: ReturnType<typeof setInterval> | undefined
    try {
      const host = await reply(child, 'ready')
      const endpoint = 'http://127.0.0.1:' + host.port
      site = await preview({
        root: 'apps/client',
        configFile: false,
        build: { outDir: resolve(reference ?? 'apps/client/dist') },
        logLevel: 'error',
        preview: {
          host: '127.0.0.1',
          port: 0,
          strictPort: true,
          proxy: {
            '/health': endpoint,
            '/arena-net': {
              target: endpoint,
              ws: true,
              rewrite: (p) => p.replace(/^\/arena-net/, ''),
            },
          },
        },
      })
      const origin = site.resolvedUrls!.local[0]!
      const errors: string[] = []
      const browserFrames: number[] = []
      const delivered = () => [...browserFrames, ...peers.map((p) => p.frames)]
      for (let i = 0; i < Math.min(count, 2); i++) {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
        contexts.push(context)
        const p = await context.newPage()
        pages.push(p)
        browserFrames[i] = 0
        p.on('websocket', (socket) => {
          if (!socket.url().includes('/arena-net')) return
          socket.on('framereceived', ({ payload }) => {
            const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload)
            if (data.subarray(0, 9).includes('frame')) browserFrames[i] = browserFrames[i]! + 1
          })
        })
        p.on('pageerror', (e) => errors.push(e.message))
        await p.goto(origin)
        await p.getByLabel('Guest name').fill('Browser ' + (i + 1))
        await p.getByRole('button', { name: 'Quick Play' }).click()
        await expect(p.getByLabel('Owned cells')).toHaveText('1', { timeout: 20000 })
        await attachRender(p)
        await p.keyboard.press('Shift+F3')
        await expect(p.getByRole('complementary', { name: 'Network diagnostics' })).toBeVisible()
      }
      const room = (await pages[0]!.getByLabel('Room ID').textContent())!
      for (let i = pages.length; i < count; i++)
        peers.push(
          await ArenaPeer.join(
            endpoint.replace('http', 'ws'),
            'Load ' + i,
            room,
            process.env.PROFILE_PROGRESSION === '1'
              ? String((await reply(child, 'credential', 'credential')).ticket)
              : undefined,
          ),
        )
      for (const p of pages) {
        await expect(p.getByLabel('Room ID')).toHaveText(room)
        await expect(p.getByLabel('Connected players')).toHaveText(String(count), {
          timeout: 12000,
        })
      }
      let cycle = 0
      drive = setInterval(() => {
        cycle++
        for (const [i, peer] of peers.entries()) {
          if (!peer.frame) continue
          if (peer.frame.self.diedAt !== null) {
            if (cycle % 10 === 0) peer.respawn()
            continue
          }
          const heading = i * 2.39996 + Math.sin(cycle / 25 + i) * 0.65
          peer.input({
            steering: { mode: 'direction', x: Math.cos(heading), y: Math.sin(heading) },
            split: (cycle + i * 3) % 79 === 15,
            eject: (cycle + i) % 27 === 6,
            ...((cycle + i) % 95 === 25 ? { tool: 'wave' as const } : {}),
          })
        }
      }, 100)
      await wait(
        2000 +
          (1000 *
            Math.max(0, botConfig.targetPopulation - count) *
            botConfig.populationIntervalTicks) /
            simulationConfig.ticksPerSecond,
      )
      const panels = pages.map((p) => p.getByRole('complementary', { name: 'Network diagnostics' }))
      const readPanel = (p: Page) =>
        p
          .locator('.network-diagnostics dl')
          .evaluate((dl) =>
            Object.fromEntries(
              [...dl.querySelectorAll('div')].map((row) => [
                row.querySelector('dt')!.textContent!,
                row.querySelector('dd')!.textContent!,
              ]),
            ),
          )
      for (const [i, p] of pages.entries()) {
        await expect(panels[i]!.getByText('WebSocket RTT')).toBeVisible()
        await expect.poll(async () => (await readPanel(p))['Server ticks']).toMatch(/\d+\.\d Hz/)
        const respawn = p.getByRole('button', { name: 'Play again' })
        if (await respawn.isVisible()) await respawn.click()
        await p.getByLabel('Online arena controls').focus()
        await p.keyboard.down(i ? 'ArrowLeft' : 'ArrowRight')
      }
      await Promise.all(
        pages.map((p) =>
          p.evaluate(() => {
            window.capacityProbe.samples.length = window.capacityProbe.stalls.length = 0
          }),
        ),
      )
      await reply(child, 'started', 'start')
      const initialFrames = delivered(),
        sampleStart = performance.now()
      for (let slice = 0; slice < 3; slice++) {
        await wait((seconds * 1000) / 3)
        if (slice < 2)
          await Promise.all(
            pages.map(async (p) => {
              const respawn = p.getByRole('button', { name: 'Play again' })
              if (await respawn.isVisible()) await respawn.click()
              else if (slice === 0) await p.keyboard.press('Space')
              else {
                // Eject is on the left mouse button.
                const box = (await p.locator('canvas').boundingBox())!
                await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
              }
            }),
          )
      }
      const server = await reply(child, 'result', 'end')
      const elapsed = (performance.now() - sampleStart) / 1000
      const rates = delivered().map((n, i) => (n - initialFrames[i]!) / elapsed)
      assert(
        rates.length === count && rates.every((n) => n > 0),
        'Missing snapshots on a connected seat',
      )
      const deliveryHz = {
        min: +Math.min(...rates).toFixed(2),
        mean: +(rates.reduce((x, y) => x + y, 0) / count).toFixed(2),
        max: +Math.max(...rates).toFixed(2),
      }
      const displays = await Promise.all(
        pages.map(async (p) => {
          const panel = await readPanel(p)
          const metrics = summarizeRender(await p.evaluate(() => window.capacityProbe))
          if (!reference) {
            const visible = panel['Visible entities']
            assert(visible !== undefined && /^\d+$/.test(visible), 'Missing measured visible count')
            assert(
              Number(visible) >= metrics.drawnMin && Number(visible) <= metrics.drawnMax,
              'Visible count outside actual renderer samples',
            )
            for (const key of [
              'Client frames',
              'Frame time',
              'WebSocket RTT',
              'Arrival jitter',
              'Server ticks',
              'Tick work',
              'Snapshots',
              'Inbound / outbound',
              'Predicted actions pending',
              'Pending inputs',
              'Buffer underruns',
              'Socket queue',
            ])
              assert(panel[key] && !panel[key]!.includes('—'), 'Missing live diagnostic ' + key)
          }
          await p.keyboard.press('Shift+F3')
          await expect(p.getByRole('complementary', { name: 'Network diagnostics' })).toHaveCount(0)
          return { ...metrics, panel }
        }),
      )
      assert(peers.every((p) => p.room.connection.isOpen && p.standings.connected === count))
      assert.deepEqual(errors, [])
      const row = {
        count,
        browsers: pages.length,
        sdkPeers: peers.length,
        deliveryHz,
        server,
        displays,
      }
      rows.push(row)
      console.info(
        JSON.stringify({
          count,
          server,
          render: displays.map((m) => ({
            fps: m.fps,
            low1Fps: m.low1Fps,
            p95Ms: m.p95Ms,
            stalls: m.stalls,
          })),
        }),
      )
    } catch (error) {
      rows.push({ count, error: String(error) })
      console.error(error)
      process.exitCode = 1
    } finally {
      clearInterval(drive)
      await Promise.allSettled([...peers.map((p) => p.leave()), ...contexts.map((c) => c.close())])
      await site?.close()
      if (child.connected) {
        const ended = new Promise<void>((res) => child.once('exit', () => res()))
        child.send('close')
        await ended
      }
    }
  }
} finally {
  await browser.close()
  await mkdir('.tools/final-verification', { recursive: true })
  await writeFile(
    '.tools/final-verification/capacity-' + label + '.json',
    JSON.stringify(
      {
        node: process.version,
        browser: browser.version(),
        platform: os.release(),
        cpu: os.cpus()[0]?.model,
        ramGiB: os.totalmem() / 2 ** 30,
        rows,
      },
      null,
      2,
    ),
  )
}
