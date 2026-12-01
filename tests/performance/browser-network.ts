import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium, expect, type Page } from '@playwright/test'
import { Arena, groupCenter, type Cell, type Player } from '@mutant-io/simulation'
interface DiagnosticsSample {
  correction: number
  bufferMs: number
  underruns: number
  queuedBytes: number
  serverQueued: number | null
  jitterMs: number | null
}
interface BrowserSession {
  frame(ms: number, width: number, height: number): void
  network: { state: string; ping: number | null; measurements?: DiagnosticsSample } | null
  world: { arena: Arena; player: Player }
  clock: { alpha: number }
  positionOf(c: Cell, alpha: number): { x: number; y: number }
  previewCells?: () => readonly Cell[]
  replica?: { pending: number }
}
import { createGameServer } from '../../apps/server/src/server.js'
import { openArenaSite } from '../browser/arena-site.js'
import { orderedLink } from './ordered-link.js'
import { netemLink } from './netem-link.js'

interface Sample {
  t: number
  x: number
  remote: number | null
  cells: number
  ping: number | null
  pending: number
  diagnostics: DiagnosticsSample | undefined
}
interface Probe {
  samples: Sample[]
  keys: Record<string, number>
  marks: Record<string, number>
}
declare global {
  interface Window {
    networkProbe: Probe
  }
}
const round = (n: number) => +n.toFixed(2)
function p95(v: number[]) {
  return round([...v].sort((a, b) => a - b)[Math.max(0, Math.ceil(v.length * 0.95) - 1)] ?? 0)
}
async function installProbe(tab: Page) {
  await tab.evaluate(async () => {
    // Only the test page instruments the ordinary render loop. No gameplay hooks ship in the bundle.
    // Hook the module instance the app loaded; Vite may serve it under /@fs/ outside the root.
    const moduleUrl =
      performance
        .getEntriesByType('resource')
        .map((e) => e.name)
        .find((name) => /\/src\/game\/session\.ts(\?|$)/.test(name)) ?? '/src/game/session.ts'
    const { GameSession: Session } = (await import(moduleUrl)) as {
      GameSession: { prototype: BrowserSession }
    }
    const base = Session.prototype.frame
    const probe: Probe = { samples: [], keys: {}, marks: {} }
    window.networkProbe = probe
    for (const kind of ['keydown', 'keyup'])
      window.addEventListener(
        kind,
        (event) => {
          probe.keys[kind + (event as KeyboardEvent).code] = performance.now()
        },
        true,
      )
    Session.prototype.frame = function (ms, w, h) {
      base.call(this, ms, w, h)
      if (this.network?.state !== 'live') return
      const own = [...this.world.player.cells][0]
      const remote = [...this.world.arena.players.values()]
        .find((p) => p.id !== this.world.player.id)
        ?.cells.values()
        .next().value as Cell | undefined
      probe.samples.push({
        t: performance.now(),
        x: own ? this.positionOf(own, this.clock.alpha).x : 0,
        remote: remote ? this.positionOf(remote, this.clock.alpha).x : null,
        cells: this.world.player.cells.size + (this.previewCells?.().length ?? 0),
        ping: this.network.ping,
        pending: this.replica?.pending ?? 0,
        diagnostics: this.network.measurements,
      })
    }
  })
}
const kernel = process.argv.includes('--netem')
const matrix = process.argv
  .slice(2)
  .filter((arg) => arg !== '--netem')
  .map(Number)
assert(
  matrix.every((ms) => Number.isFinite(ms) && ms >= 0 && ms <= 1500),
  'Expected RTT in milliseconds',
)
const browser = await chromium.launch({
  args: [
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
  ],
})
const rows: unknown[] = []
try {
  for (const rtt of matrix.length ? matrix : [20, 50, 100, 150, 250, 350, 500]) {
    const world = new Arena(91, 0, 'off')
    const casts = new Set<number>()
    const game = createGameServer({
      handleSignals: false,
      arena: {
        createWorld: () => world,
        populationTarget: 0,
        protectionSeconds: 0,
        onTick: (_ms, w) => {
          for (const e of w.events) if (e.kind === 'ability-start') casts.add(e.owner)
        },
      },
    })
    await game.multiplayer.listen(0, '127.0.0.1')
    const address = game.httpServer.address()
    assert(address && typeof address !== 'string')
    const link = await (kernel ? netemLink : orderedLink)(address.port)
    const { site, origin } = await openArenaSite(link.origin)
    const contexts = await Promise.all(
      [0, 1].map(() => browser.newContext({ viewport: { width: 800, height: 540 } })),
    )
    try {
      const [a, b] = (await Promise.all(contexts.map((c) => c.newPage()))) as [Page, Page]
      const errors: string[] = []
      let bytesIn = 0,
        bytesOut = 0,
        inputMessages = 0
      const frames: number[] = [],
        sizes: number[] = []
      for (const page of [a, b]) page.on('pageerror', (e) => errors.push(e.message))
      a.on('websocket', (ws) => {
        if (!ws.url().includes('/arena-net')) return
        ws.on('framereceived', ({ payload }) => {
          const buf = Buffer.from(payload)
          bytesIn += buf.length
          if (buf.subarray(0, 9).includes(Buffer.from('frame'))) {
            frames.push(performance.now())
            sizes.push(buf.byteLength)
          }
        })
        ws.on('framesent', ({ payload }) => {
          const buf = Buffer.from(payload)
          bytesOut += buf.length
          if (['input', 'controls'].some((x) => buf.subarray(0, 12).includes(Buffer.from(x))))
            inputMessages++
        })
      })
      for (const [i, page] of [a, b].entries()) {
        await page.goto(origin)
        await installProbe(page)
        await page.getByLabel('Guest name').fill('Latency ' + i)
        await page.getByRole('button', { name: 'Quick Play' }).click()
        await expect(page.getByLabel('Owned cells')).toHaveText('1', { timeout: 20000 })
      }
      await expect(a.getByLabel('Connected players')).toHaveText('2')
      const [owner, other] = [...world.players.values()]
      assert(owner && other)
      const own = [...owner.cells][0]!,
        rival = [...other.cells][0]!
      const place = (cell: Cell, x: number, y: number) => {
        cell.x = cell.previousX = x
        cell.y = cell.previousY = y
        cell.vx = cell.vy = 0
        world.index.update(cell)
      }
      place(own, 5000, 5000)
      place(rival, 5400, 5250)
      world.setPlayerMass(owner.id, 180)
      await a.getByRole('button', { name: 'Buy Rapid Dash' }).click()
      await expect(a.getByLabel('Use Rapid Dash')).toBeVisible()
      await wait(500)
      await link.setRtt(rtt)
      await wait(1000 + rtt * 2)
      const t0 = performance.now()
      bytesIn = bytesOut = inputMessages = 0
      frames.length = sizes.length = 0
      await b.evaluate(() => {
        window.networkProbe.marks.movement = performance.now()
      })
      await a.getByLabel('Online arena controls').focus()
      await a.keyboard.down('ArrowRight')
      await wait(820)
      await a.keyboard.up('ArrowRight')
      await wait(800 + rtt * 2)
      const authoritativeStop = groupCenter(owner).x
      await b.evaluate(() => {
        window.networkProbe.marks.stopped = performance.now()
      })
      await a.keyboard.press('Space')
      await expect(a.getByLabel('Owned cells')).toHaveText('2', { timeout: 8000 })
      await wait(500 + rtt)
      const duration = (performance.now() - t0) / 1000
      const interval = frames.slice(1).map((t, i) => t - frames[i]!)
      const wire = {
        inputHz: round(inputMessages / duration),
        downKBps: round(bytesIn / duration / 1000),
        upKBps: round(bytesOut / duration / 1000),
        snapshotHz: round(frames.length / duration),
        meanSnapshotBytes: round(sizes.reduce((sum, size) => sum + size, 0) / sizes.length),
        p95SnapshotBytes: p95(sizes),
        gapP95: p95(interval),
        maxGap: round(Math.max(0, ...interval)),
      }
      const probe = await a.evaluate(() => window.networkProbe)
      const start = probe.keys.keydownArrowRight!,
        stop = probe.keys.keyupArrowRight!,
        split = probe.keys.keydownSpace!
      const initial = probe.samples.filter((s) => s.t <= start).at(-1)!.x
      const first = probe.samples.find((s) => s.t >= start && s.x > initial + 0.1)
      assert(first, 'local movement')
      const shown = probe.samples.find((s) => s.t >= split && s.cells >= 2)
      assert(shown, 'visible split')
      const braking = probe.samples.filter((s) => s.t >= stop && s.t < split)
      let peak = 0,
        backstep = 0
      for (const s of braking) {
        peak = Math.max(peak, s.x)
        backstep = Math.max(backstep, peak - s.x)
      }
      const loc = await b.evaluate(() =>
        window.networkProbe.samples.filter(
          (s) =>
            s.t >= window.networkProbe.marks.movement! && s.t <= window.networkProbe.marks.stopped!,
        ),
      )
      const remoteTravel = loc.flatMap((s) => (s.remote === null ? [] : [s.remote]))
      assert(Math.max(...remoteTravel) - Math.min(...remoteTravel) > 30)
      const contact = b.locator('svg circle[aria-label="Latency 0"]')
      await expect(contact).toHaveText(/2 cells/, { timeout: 8000 })
      // Shorten only the merge timer in this fixture. Ordinary overlap, contact, mass tests and removal run on the host.
      for (const c of owner.cells) {
        c.mergeAt = 0
        place(c, 5300, 5000)
      }
      await expect(a.getByLabel('Owned cells')).toHaveText('1', { timeout: 7000 })
      await expect(contact).toHaveText(/1 cell/, { timeout: 8000 })
      const eater = [...owner.cells][0]!
      world.addFood({ x: eater.x, y: eater.y })
      await expect(a.getByLabel('Food eaten')).toHaveText('1', { timeout: 7000 })
      await a.getByLabel('Use Rapid Dash').click()
      await expect.poll(() => casts.has(owner.id), { timeout: 7000 }).toBe(true)
      await wait(600 + rtt)
      place(rival, eater.x, eater.y)
      await expect(b.getByRole('dialog', { name: 'Specimen absorbed' })).toBeVisible({
        timeout: 8000,
      })
      await b.getByRole('button', { name: 'Play again' }).click()
      await expect(b.getByLabel('Owned cells')).toHaveText('1', { timeout: 8000 })
      assert.deepEqual(errors, [])
      const metrics = probe.samples
        .filter((s) => s.t >= start && s.t < split)
        .flatMap((s) => (s.diagnostics ? [s.diagnostics] : []))
      const row = {
        targetRtt: rtt,
        wsRtt: braking.at(-1)?.ping,
        moveMs: round(first.t - start),
        splitMs: round(shown.t - split),
        stopBackstep: round(backstep),
        stopError: round(Math.abs(braking.at(-1)!.x - authoritativeStop)),
        pendingMax: Math.max(...braking.map((s) => s.pending)),
        maxRemoteFrameStep: round(
          Math.max(0, ...remoteTravel.slice(1).map((x, i) => Math.abs(x - remoteTravel[i]!))),
        ),
        ...(metrics.length
          ? {
              correctionP95: p95(metrics.map((m) => m.correction)),
              bufferP95: p95(metrics.map((m) => m.bufferMs)),
              jitterP95: p95(metrics.map((m) => m.jitterMs ?? 0)),
              underruns: metrics.at(-1)!.underruns - metrics[0]!.underruns,
              maxClientQueue: Math.max(...metrics.map((m) => m.queuedBytes)),
              maxServerQueue: Math.max(...metrics.map((m) => m.serverQueued ?? 0)),
            }
          : {}),
        ...wire,
        ...(await link.stats()),
      }
      rows.push(row)
      console.info(JSON.stringify(row))
    } catch (error) {
      rows.push({ targetRtt: rtt, error: String(error).slice(0, 320) })
      console.error('Profile failed', rtt, String(error).slice(0, 320))
      process.exitCode = 1
    } finally {
      await link.setRtt(0)
      await Promise.all(contexts.map((c) => c.close()))
      await site.close()
      await link.close()
      await game.multiplayer.gracefullyShutdown(false)
    }
  }
} finally {
  await browser.close()
  await mkdir('.tools', { recursive: true })
  await writeFile(
    kernel ? '.tools/network-netem.json' : '.tools/network-matrix.json',
    JSON.stringify(rows, null, 2),
  )
}
