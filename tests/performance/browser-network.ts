import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium, expect, type Page } from '@playwright/test'
import { arenaConfig } from '@mutant-io/game-config'
import {
  Arena,
  absorptionVerdict,
  groupCenter,
  type Cell,
  type Player,
} from '@mutant-io/simulation'
interface DiagnosticsSample {
  correction: number | null
  bufferMs: number
  underruns: number
  queuedBytes: number | null
  serverQueued: number | null
  jitterMs: number | null
}
interface BrowserSession {
  frame(ms: number, width: number, height: number): void
  direction(x: number, y: number): void
  network: { state: string; ping: number | null; measurements?: DiagnosticsSample } | null
  world: { arena: Arena; player: Player }
  clock: { alpha: number }
  authoritativePose(c: Cell): Cell
  positionOf(c: Cell, alpha: number): { x: number; y: number }
  previewCells?: () => readonly Cell[]
  replica?: {
    pending: number
    nextSeq: number
    clock: { displayTick: number }
    interactions: { stats: { rejected: number } }
  }
}
import { createGameServer } from '../../apps/server/src/server.js'
import { openArenaSite } from '../browser/arena-site.js'
import { orderedLink } from './ordered-link.js'
import { netemLink } from './netem-link.js'

interface Sample {
  t: number
  x: number
  remote: number | null
  snapshotTick: number
  ownerOffset: number
  rivalOffset: number
  ownerVx: number
  rivalVx: number
  centerDistance: number | null
  cells: number
  ping: number | null
  pending: number
  /** Locally shown interactions the host has refused so far. */
  rejected: number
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
    exerciseRenderGap(): Promise<{
      delays: number[]
      renders: number
      steps: number
      playoutTicks: number
    }>
    chaseSteering(x: number): void
  }
}
const round = (n: number) => +n.toFixed(2)
function measured(values: (number | null)[], statistic: (n: number[]) => number) {
  const samples = values.filter((x): x is number => x !== null)
  return samples.length ? statistic(samples) : null
}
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
    let paused = false
    const raf = window.requestAnimationFrame.bind(window)
    window.requestAnimationFrame = (callback) => {
      const gate = {
        deliver(time: number) {
          if (paused) raf(gate.deliver)
          else callback(time)
        },
      }
      return raf(gate.deliver)
    }
    const current: { session?: BrowserSession } = {}
    let watching: string | undefined
    let sendTime: number | undefined
    window.exerciseRenderGap = async () => {
      const live = current.session
      if (!live?.replica) throw Error('No live replica')
      paused = true
      const count = probe.samples.length
      const seq = live.replica.nextSeq
      const playout = live.replica.clock.displayTick
      const delays: number[] = []
      try {
        const surface = document.querySelector('[aria-label="Online arena controls"]')!
        const box = surface.getBoundingClientRect()
        for (const [code, field] of [
          ['Space', 'split'],
          ['Mouse0', 'eject'],
          ['KeyQ', 'ability'],
          ['Digit1', 'tool'],
        ] as const) {
          watching = field
          sendTime = undefined
          const start = performance.now()
          if (code === 'Mouse0') {
            // Eject is on the left mouse button, aimed at the arena centre.
            const at = {
              button: 0,
              pointerType: 'mouse',
              clientX: box.left + box.width / 2,
              clientY: box.top + box.height / 2,
              bubbles: true,
              cancelable: true,
            }
            surface.dispatchEvent(new PointerEvent('pointerdown', at))
            surface.dispatchEvent(new PointerEvent('pointerup', at))
          } else {
            window.dispatchEvent(
              new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true }),
            )
            window.dispatchEvent(
              new KeyboardEvent('keyup', { code, bubbles: true, cancelable: true }),
            )
          }
          if (sendTime === undefined)
            throw Error(field + ' did not transmit inside its input handler')
          delays.push(sendTime - start)
        }
        watching = undefined
        live.direction(0, 1)
        await new Promise((resolve) => setTimeout(resolve, 275))
        return {
          delays,
          renders: probe.samples.length - count,
          steps: live.replica.nextSeq - seq,
          playoutTicks: live.replica.clock.displayTick - playout,
        }
      } finally {
        watching = undefined
        live.direction(0, 0)
        paused = false
      }
    }
    const send = WebSocket.prototype.send
    const decoder = new TextDecoder('latin1')
    WebSocket.prototype.send = function (data) {
      if (
        (watching || (probe.keys.keydownSpace && !probe.marks.splitSent)) &&
        (data instanceof ArrayBuffer || ArrayBuffer.isView(data))
      ) {
        const packet = decoder.decode(data)
        if (packet.slice(0, 12).includes('controls')) {
          if (watching && packet.includes(watching)) sendTime = performance.now()
          if (!probe.marks.splitSent && packet.includes('split'))
            probe.marks.splitSent = performance.now()
        }
      }
      return send.call(this, data)
    }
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
      current.session = this
      const own = [...this.world.player.cells][0]
      const remote = [...this.world.arena.players.values()]
        .find((p) => p.id !== this.world.player.id)
        ?.cells.values()
        .next().value as Cell | undefined
      window.chaseSteering = (x) => this.direction(x, 0)
      const self = own && this.positionOf(own, this.clock.alpha)
      const other = remote && this.positionOf(remote, this.clock.alpha)
      probe.samples.push({
        t: performance.now(),
        x: self?.x ?? 0,
        remote: other?.x ?? null,
        centerDistance: self && other ? Math.hypot(self.x - other.x, self.y - other.y) : null,
        snapshotTick: this.world.arena.tick,
        ownerOffset: own && self ? self.x - this.authoritativePose(own).x : 0,
        rivalOffset: remote && other ? other.x - remote.x : 0,
        ownerVx: own ? this.authoritativePose(own).vx : 0,
        rivalVx: remote?.vx ?? 0,
        cells: this.world.player.cells.size + (this.previewCells?.().length ?? 0),
        ping: this.network.ping,
        pending: this.replica?.pending ?? 0,
        rejected: this.replica?.interactions.stats.rejected ?? 0,
        diagnostics: this.network.measurements,
      })
    }
  })
}
const kernel = process.argv.includes('--netem')
const matrix = process.argv
  .slice(2)
  .filter((arg) => arg !== '--netem' && arg !== '--baseline')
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
    let checkActionsFor: number | undefined
    const actionTicks = new Map<string, Set<number>>()
    const separation = new Map<number, { distance: number; reach: number }>()
    let chase: { hunter: Cell; prey: Cell } | undefined
    const game = createGameServer({
      handleSignals: false,
      arena: {
        createWorld: () => world,
        populationTarget: 0,
        protectionSeconds: 0,
        onTick: (_ms, w) => {
          for (const e of w.events) {
            if (e.kind === 'ability-start') casts.add(e.owner)
            if (
              e.owner === checkActionsFor &&
              ['split', 'eject', 'ability-start', 'tool'].includes(e.kind)
            ) {
              const ticks = actionTicks.get(e.kind) ?? new Set<number>()
              ticks.add(w.tick)
              actionTicks.set(e.kind, ticks)
            }
          }
          if (chase) separation.set(w.tick, absorptionVerdict(w, chase.hunter, chase.prey))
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
      for (const page of [a, b])
        page.on('pageerror', (e) => {
          if (!errors.includes(e.message)) console.error('Browser error', e.stack)
          errors.push(e.message)
        })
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
      // One QWER press buys the pack and casts it, once the peak mass unlocks the slot.
      await expect(a.getByLabel('Use Rapid Dash')).toHaveAttribute('aria-disabled', 'false')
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
      // Both browsers use the ordinary joystick entry point. Establish equal velocity before
      // placing the prey just outside reach. Pair each screen measurement with its exact host tick.
      const respawned = [...other.cells][0]!
      world.setPlayerMass(owner.id, 160)
      world.setPlayerMass(other.id, 40)
      place(eater, 4000, 6000)
      place(respawned, 4400, 6000)
      eater.impulseX = eater.impulseY = 0
      const fraction = (40 / 160) ** arenaConfig.speedMassExponent
      await Promise.all([
        a.evaluate(() => window.chaseSteering(1)),
        b.evaluate((x) => window.chaseSteering(x), fraction),
      ])
      await expect
        .poll(() => Math.min(eater.vx, respawned.vx), { timeout: 8000 })
        .toBeGreaterThan(160)
      const compensatedBefore = world.lagCompensatedAbsorptions
      const distance = absorptionVerdict(world, eater, respawned).reach + 12
      respawned.x = respawned.previousX = eater.x + distance
      respawned.y = respawned.previousY = eater.y
      world.index.update(respawned)
      await wait(700 + 2 * rtt)
      chase = { hunter: eater, prey: respawned }
      await wait(850)
      chase = undefined
      await wait(400 + rtt)
      const chaseResult = []
      // The host judges the hunter's view: the prey may be absorbed only through that rewind, and
      // the hunter must not have shown an absorption the host refused. A surviving prey was never
      // drawn inside reach on either screen.
      const absorbed = other.diedAt !== null
      if (absorbed)
        assert(world.lagCompensatedAbsorptions > compensatedBefore, 'absorbed without the view')
      for (const page of [a, b]) {
        const draws = await page.evaluate(() => window.networkProbe.samples)
        const matched = draws.flatMap((s) => {
          const host = separation.get(s.snapshotTick),
            shown = s.centerDistance
          return host && shown !== null ? [{ shown, host, sample: s }] : []
        })
        if (page === a)
          assert.equal(
            (draws.at(-1)?.rejected ?? 0) - (draws.find((d) => d.t >= start)?.rejected ?? 0),
            0,
            'hunter showed an absorption the host refused',
          )
        assert(absorbed || matched.length > 0, 'no draw samples matched a chase tick')
        assert(
          matched.every((m) => m.host.distance > m.host.reach),
          'chase setup entered authoritative reach',
        )
        const falseCover = absorbed ? 0 : matched.filter((m) => m.shown <= m.host.reach).length
        chaseResult.push({
          absorbed,
          samples: matched.length,
          falseCover,
          maxSeparationError: round(
            Math.max(0, ...matched.map((m) => Math.abs(m.shown - m.host.distance))),
          ),
        })
        if (falseCover)
          console.error(
            'Chase frame',
            page === a ? 'hunter' : 'prey',
            [...matched].sort((left, right) => left.shown - right.shown)[0],
          )
        assert.equal(falseCover, 0, 'parallel pursuit displayed an unsupported contact')
      }
      assert.deepEqual(errors, [])
      let renderGap
      if (!process.argv.includes('--baseline')) {
        await Promise.all([
          a.evaluate(() => window.chaseSteering(0)),
          b.evaluate(() => window.chaseSteering(0)),
        ])
        if (other.diedAt === null) place(respawned, 7000, 6500)
        owner.abilityReadyAt = {}
        owner.abilityUntil = owner.ejectAt = owner.splitAt = 0
        owner.charges.predator = 2
        owner.toolCharges.disruptor = 1
        owner.toolReadyAt = {}
        await wait(650 + 2 * rtt)
        checkActionsFor = owner.id
        renderGap = await a.evaluate(() => window.exerciseRenderGap())
        assert.equal(renderGap.renders, 0, 'client rendered during the controlled pause')
        assert(
          renderGap.steps >= 5 && renderGap.steps <= 12,
          'fixed prediction under paused rendering',
        )
        assert(renderGap.playoutTicks > 0, 'stalled interpolation while rendering was paused')
        await expect.poll(() => actionTicks.size, { timeout: 6000 }).toBe(4)
        for (const ticks of actionTicks.values()) assert.equal(ticks.size, 1, 'action repeated')
        checkActionsFor = undefined
      }
      const metrics = probe.samples
        .filter((s) => s.t >= start && s.t < split)
        .flatMap((s) => (s.diagnostics ? [s.diagnostics] : []))
      const row = {
        targetRtt: rtt,
        pursuit: chaseResult,
        renderGap,
        wsRtt: braking.at(-1)?.ping,
        moveMs: round(first.t - start),
        splitMs: round(shown.t - split),
        splitSendMs: round(probe.marks.splitSent! - split),
        stopBackstep: round(backstep),
        stopError: round(Math.abs(braking.at(-1)!.x - authoritativeStop)),
        pendingMax: Math.max(...braking.map((s) => s.pending)),
        maxRemoteFrameStep: round(
          Math.max(0, ...remoteTravel.slice(1).map((x, i) => Math.abs(x - remoteTravel[i]!))),
        ),
        ...(metrics.length
          ? {
              correctionP95: measured(
                metrics.map((m) => m.correction),
                p95,
              ),
              bufferP95: p95(metrics.map((m) => m.bufferMs)),
              jitterP95: measured(
                metrics.map((m) => m.jitterMs),
                p95,
              ),
              underruns: metrics.at(-1)!.underruns - metrics[0]!.underruns,
              maxClientQueue: measured(
                metrics.map((m) => m.queuedBytes),
                (a) => Math.max(...a),
              ),
              maxServerQueue: measured(
                metrics.map((m) => m.serverQueued),
                (a) => Math.max(...a),
              ),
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
    '.tools/network-' +
      (kernel ? 'netem' : 'matrix') +
      (process.argv.includes('--baseline') ? '-before-loops' : '') +
      '.json',
    JSON.stringify(rows, null, 2),
  )
}
