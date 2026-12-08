import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { connect } from 'node:net'
import type { Duplex } from 'node:stream'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium, expect, type BrowserContext, type Page } from '@playwright/test'
import { ARENA_PROTOCOL, type ArenaWireFrame } from '@mutant-io/shared'
import { netemLink } from '../performance/netem-link.js'

// Use the MessagePack decoder installed with the exact SDK used by the game.
const sdkRequire = createRequire(import.meta.resolve('colyseus.js'))
const { unpack } = sdkRequire('@colyseus/msgpackr') as {
  unpack: (bytes: Uint8Array) => ArenaWireFrame
}
const origin = new URL(process.env.PLAYTEST_BASE_URL ?? 'https://localhost:18443')
assert.equal(origin.protocol, 'https:')
const host = origin.hostname,
  port = Number(origin.port || 443),
  authority = host + ':' + port
const args = process.argv.slice(2).map(Number),
  matrix = args.length ? args : [20, 50, 100, 200, 350, 500]
assert(matrix.every((n) => [20, 50, 100, 200, 350, 500].includes(n)))
const round = (ms: number) => +ms.toFixed(1)

// The local impairment link carries opaque TLS for this single game endpoint.
const tunnels = new Set<Duplex>()
const proxy = createServer((_req, res) => {
  res.writeHead(405)
  res.end()
})
proxy.on('connect', (req, client, head) => {
  if (req.url !== authority) {
    client.end('HTTP/1.1 403 Forbidden\r\n\r\n')
    return
  }
  const remote = connect(port, host)
  tunnels.add(client)
  tunnels.add(remote)
  remote.setNoDelay(true)
  const end = () => {
    client.destroy()
    remote.destroy()
    tunnels.delete(client)
    tunnels.delete(remote)
  }
  client.on('error', end)
  remote.on('error', end)
  client.once('close', end)
  remote.once('close', end)
  remote.once('connect', () => {
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    if (head.length) remote.write(head)
    client.pipe(remote).pipe(client)
  })
})
interface Draw {
  t: number
  particles: number
  drawn: number
  dust: string | null
}
interface Capture {
  key: Record<string, number>
  draws: Draw[]
  packets: { t: number; data: ArrayBuffer }[]
  voices: number[]
  stalls: { time: number; duration: number }[]
  socket: WebSocket | null
}
declare global {
  interface Window {
    fieldQA: Capture
  }
}
async function instrument(context: BrowserContext) {
  await context.addInitScript(() => {
    const log: Capture = { key: {}, draws: [], packets: [], voices: [], stalls: [], socket: null }
    window.fieldQA = log
    if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
      new PerformanceObserver((list) => {
        log.stalls.push(
          ...list.getEntries().map((e) => ({ time: e.startTime, duration: e.duration })),
        )
        if (log.stalls.length > 256) log.stalls.splice(0, log.stalls.length - 256)
      }).observe({ type: 'longtask' })
    }
    const original = window.WebSocket
    window.WebSocket = new Proxy(original, {
      construct(ctor, args) {
        const socket = Reflect.construct(ctor, args) as WebSocket
        if (!new URL(socket.url).pathname.includes('/arena-net/')) return socket
        log.socket = socket
        socket.addEventListener('message', (e) => {
          if (!(e.data instanceof ArrayBuffer)) return
          const b = new Uint8Array(e.data)
          // Colyseus ROOM_DATA with the five-character message type "frame".
          if (
            b[0] === 13 &&
            b[1] === 165 &&
            b[2] === 102 &&
            b[3] === 114 &&
            b[4] === 97 &&
            b[5] === 109 &&
            b[6] === 101
          ) {
            log.packets.push({ t: performance.now(), data: e.data })
            if (log.packets.length > 600) log.packets.shift()
          }
        })
        return socket
      },
    })
    window.addEventListener(
      'keydown',
      (e) => {
        if (!e.repeat) log.key[e.code] = performance.now()
      },
      true,
    )
    window.addEventListener(
      'pointerdown',
      (e) => {
        log.key['Mouse' + e.button] = performance.now()
      },
      true,
    )
    window.addEventListener('arena-profile', (e) => {
      const d = (e as CustomEvent<{ particles: number; drawn: number }>).detail
      log.draws.push({
        t: performance.now(),
        particles: d.particles,
        drawn: d.drawn,
        dust: document.querySelector('#stock-dust')?.textContent ?? null,
      })
      if (log.draws.length > 1500) log.draws.shift()
    })
    const start = OscillatorNode.prototype.start
    OscillatorNode.prototype.start = function (when) {
      log.voices.push(performance.now())
      if (log.voices.length > 256) log.voices.shift()
      start.call(this, when)
    }
  })
}
async function received(page: Page, since: number) {
  const rows = await page.evaluate(
    (s) =>
      window.fieldQA.packets
        .filter((p) => p.t >= s)
        .map((p) => ({ t: p.t, data: Array.from(new Uint8Array(p.data, 7)) })),
    since,
  )
  return rows.map((p) => ({ t: p.t, wire: unpack(Uint8Array.from(p.data)) }))
}
async function panel(page: Page) {
  return page
    .locator('.network-diagnostics dl')
    .evaluate((dl) =>
      Object.fromEntries(
        [...dl.querySelectorAll('div')].map((row) => [
          row.querySelector('dt')!.textContent!,
          row.querySelector('dd')!.textContent!,
        ]),
      ),
    )
}
async function exercise(a: Page, b: Page, key: string, kind: 'eject' | 'split' | 'tool') {
  await expect
    .poll(() => a.evaluate(() => window.fieldQA.draws.at(-1)?.particles), { timeout: 10000 })
    .toBe(0)
  const observerStart = await b.evaluate(() => performance.now())
  if (key === 'Mouse0') {
    // Eject is on the left mouse button. Click the arena centre so the owner keeps its heading.
    const box = (await a.getByLabel('Online arena controls').boundingBox())!
    await a.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  } else await a.keyboard.press(key)
  const start = await a.evaluate((k) => window.fieldQA.key[k]!, key)
  const actorEvents = async () =>
    (await received(a, start)).flatMap((f) =>
      (f.wire.events ?? [])
        .filter((e) => e.kind === kind && e.inputSeq !== undefined)
        .map((e) => ({ t: f.t, e })),
    )
  await expect.poll(async () => (await actorEvents()).length, { timeout: 12000 }).toBe(1)
  const [{ t, e }] = (await actorEvents()) as [Awaited<ReturnType<typeof actorEvents>>[number]]
  await expect
    .poll(
      async () =>
        (await received(b, observerStart))
          .flatMap((f) => f.wire.events ?? [])
          .filter((v) => v.kind === kind && v.cellId === e.cellId && v.owner === e.owner).length,
      { timeout: 12000 },
    )
    .toBe(1)
  const local = await a.evaluate(
    ({ start, kind }) => {
      const log = window.fieldQA
      const frames = log.draws.filter((f) => f.t >= start)
      const frame = frames.find((f) => (kind === 'tool' ? f.dust === '0 uses' : f.particles > 0))
      return {
        t: frame?.t ?? null,
        frames: frame ? frames.indexOf(frame) + 1 : null,
        voice: log.voices.find((v) => v >= start) ?? null,
      }
    },
    { start, kind },
  )
  // Timestamp the depleted HUD stock and the separately scheduled audio cue.
  if (kind !== 'tool') assert(local.t !== null, 'Missing isolated Pixi burst for ' + kind)
  assert(local.voice !== null || local.t !== null, 'Missing local cue for ' + kind)
  return {
    localDrawOrStockMs: local.t === null ? null : round(local.t - start),
    frames: local.frames,
    audioScheduledMs: local.voice === null ? null : round(local.voice - start),
    hostReceiptMs: round(t - start),
    observerReceipts: 1,
  }
}
await new Promise<void>((resolve, reject) => {
  proxy.once('error', reject)
  proxy.listen(0, '127.0.0.1', resolve)
})
const address = proxy.address()
assert(address && typeof address !== 'string')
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
  for (const addedRtt of matrix) {
    const link = await netemLink(address.port)
    const contexts: BrowserContext[] = []
    try {
      const errors: string[] = [],
        tabs: Page[] = []
      for (let i = 0; i < 2; i++) {
        const c = await browser.newContext({
          viewport: { width: 1366, height: 768 },
          proxy: { server: link.origin },
        })
        contexts.push(c)
        await instrument(c)
        const p = await c.newPage()
        tabs.push(p)
        p.on('pageerror', (err) => errors.push(err.message))
      }
      const [a, b] = tabs as [Page, Page]
      await a.goto(origin.origin + '/?playtest=internal')
      await expect(a.locator('canvas[data-observation="active"]')).toBeVisible({ timeout: 45000 })
      await a.getByLabel('Guest name').fill('Profile host')
      await a.getByRole('button', { name: 'Create private room' }).click()
      await a.getByLabel('AI opponents').uncheck()
      await a.getByLabel('Human capacity').fill('2')
      await a.getByRole('button', { name: 'Create arena' }).click()
      await a.getByRole('button', { name: 'Room & invite' }).click()
      const invite = await a.getByLabel('Invitation link').inputValue()
      assert.equal(new URL(invite).origin, origin.origin)
      await a.getByRole('button', { name: 'Close dialog' }).click()
      await b.goto(invite)
      const join = b.getByRole('dialog', { name: 'Join room' })
      await join.getByLabel('Guest name').fill('Profile guest')
      await join.getByRole('button', { name: 'Join arena' }).click()
      await expect(a.getByLabel('Connected players')).toHaveText('2', { timeout: 20000 })
      const room = (await a.getByLabel('Room ID').textContent())!
      await expect(b.getByLabel('Room ID')).toHaveText(room)
      await expect(b.getByLabel('Owned cells')).toHaveText('1', { timeout: 20000 })
      await expect
        .poll(async () => (await received(b, 0)).some((f) => f.wire.baseline), { timeout: 10000 })
        .toBe(true)
      const baseline = (await received(b, 0)).find((f) => f.wire.baseline)
      assert(baseline?.wire.self && baseline.wire.v === ARENA_PROTOCOL)
      const observerId = baseline.wire.self.id
      const actorBase = (await received(a, 0)).find((f) => f.wire.baseline)
      assert(actorBase?.wire.self && actorBase.wire.self.id !== observerId)
      for (const p of tabs)
        await p
          .getByLabel('Playable online specimen arena')
          .evaluate((el) => el.setAttribute('data-profile', ''))
      await a.keyboard.press('Shift+F3')
      await a.getByLabel('Online arena controls').focus()
      await link.setRtt(addedRtt)
      await wait(2700 + 2 * addedRtt)
      const begin = await a.evaluate(() => performance.now())
      const eject = await exercise(a, b, 'Mouse0', 'eject')
      await wait(900)
      const dust = await exercise(a, b, 'Digit2', 'tool')
      await wait(1200)
      const split = await exercise(a, b, 'Space', 'split')
      await expect(a.getByLabel('Owned cells')).toHaveText('2', { timeout: 12000 })
      await expect(b.locator('svg circle[aria-label="Profile host"]')).toHaveText(/2 cells/, {
        timeout: 12000,
      })
      await a.keyboard.down('ArrowRight')
      await wait(380)
      await a.keyboard.up('ArrowRight')
      const beginX = Number(await a.getByLabel('World X').textContent())
      await a.keyboard.down('ArrowLeft')
      await wait(600)
      await a.keyboard.up('ArrowLeft')
      await expect
        .poll(async () => Math.abs(Number(await a.getByLabel('World X').textContent()) - beginX), {
          timeout: 10000,
        })
        .toBeGreaterThan(1)
      await expect
        .poll(async () => (await panel(a))['Predicted actions pending'], { timeout: 12000 })
        .toBe('0')
      const cut = await b.evaluate(() => {
        const t = performance.now()
        window.fieldQA.socket!.close(4001, 'QA reconnect')
        return t
      })
      await expect
        .poll(
          async () =>
            (await received(b, cut)).some((f) => f.wire.baseline && f.wire.self?.id === observerId),
          { timeout: 24000 },
        )
        .toBe(true)
      const restored = (await received(b, cut)).find(
        (f) => f.wire.baseline && f.wire.self?.id === observerId,
      )!
      await expect(b.getByLabel('Room ID')).toHaveText(room)
      await expect(a.getByLabel('Connected players')).toHaveText('2', { timeout: 12000 })
      const diagnostics = await panel(a),
        frames = await a.evaluate(
          (s) => window.fieldQA.draws.filter((f) => f.t >= s).map((f) => f.t),
          begin,
        )
      assert(frames.length > 50 && diagnostics['WebSocket RTT']?.includes('ms'))
      const gaps = frames
        .slice(1)
        .map((t, i) => t - frames[i]!)
        .sort((a, b) => a - b)
      const worst = gaps.slice(-Math.ceil(gaps.length * 0.01))
      const gpu = await a.locator('canvas').evaluate((canvas) => {
        if (!(canvas instanceof HTMLCanvasElement)) throw Error('Missing arena canvas')
        const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
        const ext = gl?.getExtension('WEBGL_debug_renderer_info')
        return ext
          ? String(gl!.getParameter(ext.UNMASKED_RENDERER_WEBGL))
          : gl
            ? 'WebGL (masked)'
            : 'Canvas'
      })
      const stalls = await a.evaluate(
        (s) => window.fieldQA.stalls.filter((e) => e.time >= s).map((e) => e.duration),
        begin,
      )
      const render = {
        gpu,
        longTasks: stalls.length,
        maxStallMs: stalls.length ? Math.max(...stalls) : null,
        fps: round((1000 * gaps.length) / (frames.at(-1)! - frames[0]!)),
        p95Ms: round(gaps[Math.ceil(0.95 * gaps.length) - 1]!),
        low1Fps: round((1000 * worst.length) / worst.reduce((x, y) => x + y, 0)),
      }
      assert.deepEqual(errors, [])
      const row = {
        addedRtt,
        eject,
        dust,
        split,
        reconnectMs: round(restored.t - cut),
        render,
        diagnostics,
        ...(await link.stats()),
      }
      rows.push(row)
      console.info(JSON.stringify(row))
      await link.setRtt(0)
      for (const p of [b, a]) await p.getByRole('button', { name: 'Leave arena' }).click()
    } catch (e) {
      rows.push({ addedRtt, error: String(e) })
      console.error('Profile', addedRtt, e)
      process.exitCode = 1
    } finally {
      await link.setRtt(0)
      await Promise.allSettled(contexts.map((c) => c.close()))
      await link.close()
    }
  }
} finally {
  await browser.close()
  for (const s of tunnels) s.destroy()
  await new Promise<void>((res) => proxy.close(() => res()))
  await mkdir('.tools/final-verification/production', { recursive: true })
  await writeFile(
    '.tools/final-verification/production/profiles-' + matrix.join('-') + '.json',
    JSON.stringify(rows, null, 2),
  )
}
