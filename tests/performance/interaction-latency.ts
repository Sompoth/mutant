/**
 * Interaction latency over real sockets with two independent browser clients.
 * For each RTT, measures how long after the decisive moment (contact or key press) the player
 * sees feedback, and separately when the host's authoritative result reaches the client.
 * The baseline mode records the preceding interaction-prediction build for comparison.
 *
 *   pnpm profile:interactions [rtt ...] [--netem] [--baseline]
 */
import assert from 'node:assert/strict'
import { arenaConfig, simulationConfig, speciesRules } from '@mutant-io/game-config'
import { mkdir, writeFile } from 'node:fs/promises'
import type { Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import {
  installLifecycleProbe,
  traceSentMass,
  verifyLifecycle,
  type MassHistory,
} from './final-lifecycle.js'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium, expect, type Page } from '@playwright/test'
import { Arena, radiusForMass, type Cell, type Entity, type Player } from '@mutant-io/simulation'
import { createGameServer } from '../../apps/server/src/server.js'
import { openArenaSite } from '../browser/arena-site.js'
import { orderedLink } from './ordered-link.js'
import { netemLink } from './netem-link.js'

interface Frame {
  t: number
  /** Drawn own cells including draw-only descendants. */
  drawn: number
  /** Host-confirmed own cells. */
  cells: number
  food: number
  ownPellets: number
  previewPellets: number
  ack: number
  shownMass: number
  confirmedMass: number
  cameraError: number
  pelletTravel?: number
  pushed?: number
  rawPush?: number
  abilityActive: boolean
  confirmed: number | null
  ping?: number | null
  jitter?: number | null
  watchTouch: boolean | null
  watchHidden: boolean | null
}
interface Probe {
  frames: Frame[]
  events: { t: number; kind: string; cellId: number; voices: number; inputSeq?: number }[]
  watch: {
    id: number
    kind: 'food' | 'pellet' | 'hazard'
    x: number
    y: number
    radius: number
  } | null
  trajectory?: {
    owner: number
    x: number
    y: number
    dx: number
    dy: number
    skip: number[]
    hazard?: number
  }
  marks: Record<string, number>
}
interface BrowserSession {
  frame(ms: number, w: number, h: number): void
  dispatch(e: { kind: string; owner: number; cellId: number; inputSeq?: number }): void
  network: {
    state: string
    ping?: number | null
    measurements?: { jitterMs?: number | null }
  } | null
  world: { arena: Arena; player: Player }
  clock: { alpha: number }
  camera: { x: number; y: number }
  displayCells(): Iterable<Cell>
  bodiesIn(left: number, top: number, right: number, bottom: number): Entity[]
  previewCells(): readonly Entity[]
  visualBody?(e: Entity): Entity
  hiddenPellet?(id: number): boolean
  positionOf(e: Entity, alpha: number): { x: number; y: number }
  replica?: { lastAck?: number; interactions?: { stats: { confirmed: number } } }
}
declare global {
  interface Window {
    interactionProbe: Probe
  }
}
const round = (n: number) => +n.toFixed(1)

async function installProbe(tab: Page) {
  await tab.evaluate(async () => {
    // Hook the module instance the app loaded; Vite may serve it under /@fs/ outside the root.
    const moduleUrl =
      performance
        .getEntriesByType('resource')
        .map((e) => e.name)
        .find((name) => /\/src\/game\/session\.ts(\?|$)/.test(name)) ?? '/src/game/session.ts'
    const { GameSession: Session } = (await import(moduleUrl)) as {
      GameSession: { prototype: BrowserSession }
    }
    const probe: Probe = { frames: [], events: [], watch: null, marks: {} }
    window.interactionProbe = probe
    window.addEventListener(
      'keydown',
      (e) => {
        if (!e.repeat) probe.marks[e.code] = performance.now()
      },
      true,
    )
    // Eject is on the left mouse button; record presses the same way as keys.
    window.addEventListener(
      'pointerdown',
      (e) => {
        probe.marks['Mouse' + e.button] = performance.now()
      },
      true,
    )
    window.addEventListener(
      'pointerup',
      (e) => {
        probe.marks['upMouse' + e.button] = performance.now()
      },
      true,
    )
    // Count real Web Audio voices scheduled synchronously by the feedback listener.
    let voices = 0
    window.addEventListener(
      'keyup',
      (e) => {
        probe.marks['up' + e.code] = performance.now()
      },
      true,
    )
    const start = OscillatorNode.prototype.start
    OscillatorNode.prototype.start = function (when) {
      voices++
      start.call(this, when)
    }
    const dispatch = Session.prototype.dispatch
    Session.prototype.dispatch = function (e) {
      const before = voices,
        t = performance.now()
      dispatch.call(this, e)
      if (e.owner === this.world.player.id)
        probe.events.push({
          t,
          kind: e.kind,
          cellId: e.cellId,
          voices: voices - before,
          ...(e.inputSeq === undefined ? {} : { inputSeq: e.inputSeq }),
        })
    }
    const frame = Session.prototype.frame
    Session.prototype.frame = function (ms, w, h) {
      frame.call(this, ms, w, h)
      if (this.network?.state !== 'live') return
      const { arena, player } = this.world
      const watch = probe.watch
      let watchTouch: boolean | null = null,
        watchHidden: boolean | null = null
      if (watch) {
        const body = arena.entities.get(watch.id)
        const at = body ? this.positionOf(body, this.clock.alpha) : watch
        watchHidden = !this.bodiesIn(at.x - 1, at.y - 1, at.x + 1, at.y + 1).some(
          (e) => e.id === watch.id && !this.hiddenPellet?.(e.id),
        )
        watchTouch = [...this.displayCells()].some((c) => {
          const shown = this.visualBody ? this.visualBody(c) : c
          const p = this.positionOf(shown, this.clock.alpha)
          const d = Math.hypot(p.x - at.x, p.y - at.y)
          // Base radius: provisional growth must not make the probe report contact earlier.
          return watch.kind !== 'hazard'
            ? d <= c.radius - watch.radius * 0.35
            : d <= c.radius + watch.radius
        })
      }
      const trace = probe.trajectory
      const trajectory: Pick<Frame, 'pelletTravel' | 'pushed' | 'rawPush'> = {}
      if (trace) {
        const pellet = [...this.previewCells(), ...arena.pellets].find(
          (e) =>
            e.kind === 'pellet' &&
            e.owner === trace.owner &&
            !trace.skip.includes(e.id) &&
            !this.hiddenPellet?.(e.id),
        )
        if (pellet) {
          const p = this.positionOf(pellet, this.clock.alpha)
          trajectory.pelletTravel = (p.x - trace.x) * trace.dx + (p.y - trace.y) * trace.dy
        }
        const hazard = trace.hazard === undefined ? undefined : arena.entities.get(trace.hazard)
        if (hazard) {
          const p = this.positionOf(hazard, this.clock.alpha)
          trajectory.pushed = (p.x - trace.x) * trace.dx + (p.y - trace.y) * trace.dy
          trajectory.rawPush = (hazard.x - trace.x) * trace.dx + (hazard.y - trace.y) * trace.dy
        }
      }
      let weightedX = 0,
        weightedY = 0,
        shownMass = 0
      for (const cell of this.displayCells()) {
        const body = this.visualBody?.(cell) ?? cell
        const at = this.positionOf(body, this.clock.alpha)
        weightedX += at.x * body.mass
        weightedY += at.y * body.mass
        shownMass += body.mass
      }
      probe.frames.push({
        ...trajectory,
        t: performance.now(),
        drawn: [...this.displayCells()].length,
        cells: player.cells.size,
        food: player.foodEaten,
        ownPellets: [...arena.pellets].filter((p) => p.owner === player.id).length,
        previewPellets: this.previewCells().filter((e) => e.kind === 'pellet').length,
        ack: this.replica?.lastAck ?? 0,
        shownMass,
        confirmedMass: [...player.cells].reduce((m, cell) => m + cell.mass, 0),
        cameraError: shownMass
          ? Math.hypot(this.camera.x - weightedX / shownMass, this.camera.y - weightedY / shownMass)
          : 0,
        abilityActive: player.abilityUntil > arena.tick,
        confirmed: this.replica?.interactions?.stats.confirmed ?? null,
        ping: this.network.ping ?? null,
        jitter: this.network.measurements?.jitterMs ?? null,
        watchTouch,
        watchHidden,
      })
      if (probe.frames.length > 4000) probe.frames.splice(0, 1000)
    }
  })
}
const after = (frames: Frame[], t: number, test: (f: Frame) => boolean) =>
  frames.find((f) => f.t >= t && test(f))?.t

// Count actual session render callbacks between input/contact and presentation, independent of FPS.
function shownFrames(frames: Frame[], start: number, shown: number) {
  return frames.filter((f) => f.t > start && f.t <= shown).length
}
function growthFrame(frames: Frame[], start: number, mass: number) {
  // A snapshot may deliver several ticks of metabolic decay on the same render frame as
  // collection. Compare both layers on that frame to isolate the provisional gain.
  return frames.find((f) => f.t >= start && f.shownMass - f.confirmedMass >= mass - 1e-6)?.t
}

const kernel = process.argv.includes('--netem')
const baseline = process.argv.includes('--baseline')
const final = process.argv.includes('--final')
const field = process.argv.includes('--field')
const matrix = process.argv
  .slice(2)
  .filter((arg) => !arg.startsWith('--'))
  .map(Number)
assert(
  matrix.every((ms) => Number.isFinite(ms) && ms >= 0 && ms <= 1500),
  'Expected RTT in ms',
)
const label = process.env.PROFILE_LABEL ?? (field ? 'gameplay-field' : 'current')
const browser = await chromium.launch({
  args: [
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
  ],
})
const rows: Record<string, unknown>[] = []
try {
  const defaults = final ? [20, 50, 100, 200, 350, 500] : [20, 50, 100, 150, 200, 250, 350, 500]
  for (const rtt of matrix.length ? matrix : defaults) {
    const world = new Arena(92, 0, field ? 'standard' : 'off')
    const history: MassHistory = new Map()
    const stopTracingMass = final ? traceSentMass(world, history) : undefined
    let maxLedgerError = 0
    const shotCount = new Map<number, number>()
    const game = createGameServer({
      handleSignals: false,
      arena: {
        createWorld: () => world,
        populationTarget: 0,
        protectionSeconds: 0,
        onTick: (_ms, arena) => {
          if (final) {
            const f = arena.massFlow
            const expected =
              f.spawned +
              f.adjusted -
              f.departed -
              f.decayed -
              f.expired -
              f.abilitySpent -
              f.toolSpent
            const actual = [...arena.entities.values()].reduce((sum, e) => sum + e.mass, 0)
            maxLedgerError = Math.max(maxLedgerError, Math.abs(actual - expected))
          }
          for (const e of arena.events)
            if (e.kind === 'eject') shotCount.set(e.owner, 1 + (shotCount.get(e.owner) ?? 0))
        },
      },
    })
    const upgraded: Duplex[] = []
    game.httpServer.on('upgrade', (_req, s) => upgraded.push(s))
    const connections = new Set<Socket>()
    game.httpServer.on('connection', (socket) => {
      connections.add(socket)
      socket.once('close', () => connections.delete(socket))
    })
    await game.multiplayer.listen(0, '127.0.0.1')
    const address = game.httpServer.address()
    assert(address && typeof address !== 'string')
    const link = await (kernel ? netemLink : orderedLink)(address.port)
    const { site, origin } = await openArenaSite(link.origin)
    const contexts = await Promise.all(
      [0, 1].map(() => browser.newContext({ viewport: { width: 900, height: 600 } })),
    )
    try {
      const [a, b] = (await Promise.all(contexts.map((c) => c.newPage()))) as [Page, Page]
      const errors: string[] = []
      for (const page of [a, b])
        page.on('pageerror', (e) => {
          if (!errors.includes(e.message)) console.error(e.stack)
          errors.push(e.message)
        })
      for (const [i, page] of [a, b].entries()) {
        await page.goto(origin)
        await installProbe(page)
        if (final) await installLifecycleProbe(page)
        await page.getByLabel('Guest name').fill('Probe ' + i)
        await page.getByRole('button', { name: 'Quick Play' }).click()
        await expect(page.getByLabel('Owned cells')).toHaveText('1', { timeout: 20000 })
      }
      const [owner, other] = [...world.players.values()] as [Player, Player]
      const place = (cell: Cell, x: number, y: number) => {
        cell.x = cell.previousX = x
        cell.y = cell.previousY = y
        cell.vx = cell.vy = cell.impulseX = cell.impulseY = 0
        world.index.update(cell)
      }
      const lead = () => [...owner.cells][0]!
      world.setPlayerMass(owner.id, 180)
      place(lead(), 5000, 5000)
      place([...other.cells][0]!, 5000, 5700)
      // Each ability has its own key; the first press buys the pack and casts at once.
      await expect(a.getByLabel('Use Rapid Dash')).toBeVisible()
      await link.setRtt(rtt)
      await wait(1000 + rtt * 2)
      const controls = a.getByLabel('Online arena controls')
      await controls.focus()
      const probe = () => a.evaluate(() => window.interactionProbe)
      const watch = (w: Probe['watch']) =>
        a.evaluate((value) => {
          window.interactionProbe.watch = value
        }, w)
      const mark = (name: string) =>
        a.evaluate((key) => {
          window.interactionProbe.marks[key] = performance.now()
        }, name)
      const settle = () => wait(700 + rtt * 2)
      // Hover inside the steering dead zone along the current aim, so a click ejects that way
      // without moving the owner.
      const hoverAim = async () => {
        const box = (await controls.boundingBox())!
        await a.mouse.move(
          box.x + box.width / 2 + owner.aim.x * 4,
          box.y + box.height / 2 + owner.aim.y * 4,
        )
      }
      const clickEject = async () => {
        await hoverAim()
        await a.mouse.down()
        await a.mouse.up()
      }

      if (field) {
        const before = (await probe()).frames.at(-1)!.confirmed ?? 0
        await a.keyboard.press('KeyQ')
        await expect
          .poll(async () => (await probe()).frames.at(-1)?.confirmed ?? 0, { timeout: 12000 })
          .toBeGreaterThan(before)
        const cast = await probe(),
          press = cast.marks.KeyQ!,
          shown = after(cast.frames, press, (f) => f.abilityActive),
          host = after(cast.frames, press, (f) => (f.confirmed ?? 0) > before)
        assert(shown && host, 'specialist cast drawn and confirmed')
        assert.equal(
          cast.events.filter((e) => e.t >= press && e.kind === 'ability-start').length,
          1,
        )
        assert.equal(owner.charges.predator, speciesRules.predator.ability.charges - 1)
        const entry = { x: 6000, y: 6000 }
        assert(world.worldEvents.trigger(world, 'portals', entry))
        while (world.worldEvents.state.phase === 'announced') world.step()
        const exit = world.worldEvents.state.exit!
        place(lead(), entry.x - 165, entry.y)
        await settle()
        await expect(b.getByLabel('Twin Gates region')).toHaveCount(1)
        await expect(a.getByLabel('Twin Gates region')).toHaveCount(1)
        await controls.focus()
        await a.keyboard.down('ArrowRight')
        try {
          await expect
            .poll(() => world.worldEvents.report(owner.id)?.points, { timeout: 14000 })
            .toBe(1)
        } finally {
          await a.keyboard.up('ArrowRight')
        }
        await settle()
        const end = await probe()
        const gateCues = end.events.filter((e) => e.kind === 'transit').length
        const castFrames = shownFrames(cast.frames, press, shown)
        assert.equal(gateCues, 1)
        assert(castFrames <= 2, 'specialist feedback exceeded two rendered frames')
        assert(Math.hypot(lead().x - exit.x, lead().y - exit.y) < 650, 'host exit')
        assert.deepEqual(errors, [])
        const last = end.frames.at(-1)!
        const row = {
          build: label,
          targetRtt: rtt,
          abilityForm: owner.species,
          abilityShownMs: round(shown - press),
          abilityHostMs: round(host - press),
          shownFrames: castFrames,
          gateCues,
          hostTrips: world.worldEvents.report(owner.id)?.points,
          measuredRtt: last.ping,
          jitter: last.jitter,
          ...(await link.stats()),
        }
        rows.push(row)
        console.info(JSON.stringify(row))
        continue
      }
      // Food on the path: contact on screen → food hidden, and → host count arrives.
      const food = world.addFood({ x: lead().x + 95, y: lead().y })
      await settle()
      await watch({ id: food.id, kind: 'food', x: food.x, y: food.y, radius: food.radius })
      await expect
        .poll(async () => (await probe()).frames.at(-1)?.watchHidden, {
          message: 'Food visible before approach',
          timeout: 8000,
        })
        .toBe(false)
      await mark('food')
      await a.keyboard.down('ArrowRight')
      await expect
        .poll(() => owner.foodEaten, {
          message: 'Host collects food on the approach',
          timeout: 8000,
        })
        .toBe(1)
      // With buffered snapshots the host can finish before the drawn cell reaches the point.
      // Keep steering through it so the contact-to-feedback interval has a visible start.
      await expect
        .poll(
          async () => {
            const { frames, marks } = await probe()
            return after(frames, marks.food!, (f) => f.watchTouch === true) !== undefined
          },
          { message: 'Drawn owner crosses the watched food', timeout: 6000 },
        )
        .toBe(true)
      await a.keyboard.up('ArrowRight')
      await settle()
      let p = await probe()
      const foodTouch = after(p.frames, p.marks.food!, (f) => f.watchTouch === true)
      const foodHidden = after(p.frames, p.marks.food!, (f) => f.watchHidden === true)
      const foodHost = after(p.frames, p.marks.food!, (f) => f.food >= 1)
      const foodGrowth = growthFrame(p.frames, p.marks.food!, food.mass)
      assert(
        foodTouch && foodHidden && foodHost && foodGrowth,
        'food contact, growth and confirmation ' +
          JSON.stringify({
            foodTouch,
            foodHidden,
            foodHost,
            foodGrowth,
            shownMass: p.frames
              .filter((f) => f.t >= p.marks.food!)
              .map((f) => f.shownMass)
              .filter((m, i, arr) => !i || m !== arr[i - 1])
              .slice(0, 12),
          }),
      )
      const foodShownFrames = shownFrames(p.frames, foodTouch, foodHidden)
      const foodGrowthFrames = shownFrames(p.frames, foodTouch, foodGrowth)

      // Hazard ahead: contact on screen → drawn pieces, and → host pieces arrive.
      await watch(null)
      place(lead(), 6500, 5000)
      const hazard = world.addHazard({ x: 6500 + 150, y: 5000 })
      await settle()
      await watch({
        id: hazard.id,
        kind: 'hazard',
        x: hazard.x,
        y: hazard.y,
        radius: hazard.radius,
      })
      await mark('hazard')
      await a.keyboard.down('ArrowRight')
      await expect.poll(() => owner.cells.size, { timeout: 8000 }).toBeGreaterThan(1)
      await a.keyboard.up('ArrowRight')
      await settle()
      p = await probe()
      const hazardTouch = after(p.frames, p.marks.hazard!, (f) => f.watchTouch === true)
      const hazardShown = after(p.frames, p.marks.hazard!, (f) => f.drawn > 1)
      const hazardHost = after(p.frames, p.marks.hazard!, (f) => f.cells > 1)
      assert(hazardTouch && hazardShown && hazardHost, 'hazard timings')
      const hazardShownFrames = shownFrames(p.frames, hazardTouch, hazardShown)
      const fractureCameraError = Math.max(
        ...p.frames.filter((f) => f.t >= hazardShown).map((f) => f.cameraError),
      )
      if (!baseline)
        assert(
          fractureCameraError < lead().radius * 3,
          'fracture camera left the group by ' + fractureCameraError,
        )
      await watch(null)
      const mergeMark = final ? await a.evaluate(() => performance.now()) : 0
      for (const c of owner.cells) {
        c.mergeAt = 0
        place(c, 5000, 5000)
      }
      await expect(a.getByLabel('Owned cells')).toHaveText('1', { timeout: 8000 })
      world.setPlayerMass(owner.id, 180)
      await settle()

      const traceBoth = async (x: number, y: number, hazard?: number) => {
        const t: Probe['trajectory'] = {
          owner: owner.id,
          x,
          y,
          dx: owner.aim.x,
          dy: owner.aim.y,
          skip: [...world.pellets].map((body) => body.id),
          ...(hazard === undefined ? {} : { hazard }),
        }
        await Promise.all(
          [a, b].map((page) =>
            page.evaluate((trace) => {
              window.interactionProbe.trajectory = trace
            }, t),
          ),
        )
      }
      // Ejection: key press → projectile drawn, and → host pellet arrives.
      await traceBoth(lead().x, lead().y)
      await clickEject()
      await expect
        .poll(() => world.pellets.size, { message: 'Host accepts free ejection', timeout: 8000 })
        .toBe(1)
      await settle()
      p = await probe()
      const ejectPress = p.marks.Mouse0!
      const ejectShown = after(
        p.frames,
        ejectPress,
        (f) => f.previewPellets > 0 || f.ownPellets > 0,
      )
      const ejectHost = after(p.frames, ejectPress, (f) => f.ownPellets > 0)
      assert(ejectShown && ejectHost, 'eject timings')

      // Ability: activation shown (before any intended windup), and host confirmation.
      const confirmedBefore = (await probe()).frames.at(-1)?.confirmed ?? null
      await a.keyboard.press('KeyQ')
      await expect.poll(() => owner.abilityUntil > world.tick, { timeout: 8000 }).toBe(true)
      await settle()
      p = await probe()
      const abilityPress = p.marks.KeyQ!
      const abilityShown = after(p.frames, abilityPress, (f) => f.abilityActive)
      const abilityHost =
        confirmedBefore === null
          ? abilityShown
          : after(p.frames, abilityPress, (f) => (f.confirmed ?? 0) > confirmedBefore)
      assert(abilityShown && abilityHost, 'ability timings')

      // Counter-tool: each tool uses an independent stock. The sender should see exactly one cast.
      const casts: Record<string, { ms: number; frames: number; hostMs: number }> = {}
      for (const [key, tool] of [
        ['Digit1', 'disruptor'],
        ['Digit2', 'dust'],
        ['Digit3', 'wave'],
      ] as const) {
        const confirmed = p.frames.at(-1)?.confirmed ?? null
        await a.keyboard.press(key)
        await expect.poll(() => owner.toolCharges[tool], { timeout: 8000 }).toBe(0)
        await settle()
        p = await probe()
        const press = p.marks[key]!
        const effects = p.events.filter((e) => e.t >= press && e.kind === 'tool')
        assert.equal(effects.length, 1, tool + ' cast feedback')
        const shown = after(p.frames, effects[0]!.t, () => true)
        const host =
          confirmed === null ? shown : after(p.frames, press, (f) => (f.confirmed ?? 0) > confirmed)
        assert(shown && host, tool + ' timings')
        casts[tool] = {
          ms: round(shown - press),
          frames: shownFrames(p.frames, press, shown),
          hostMs: round(host - press),
        }
      }

      const maxReverse = (frames: Frame[]) => {
        const travel = frames.flatMap((f) => (f.pelletTravel === undefined ? [] : [f.pelletTravel]))
        assert(travel.length > 5, 'free pellet rendered through its flight')
        return Math.max(0, ...travel.slice(1).map((v, i) => travel[i]! - v))
      }
      const ownerReverse = maxReverse(p.frames)
      const observerReverse = maxReverse((await b.evaluate(() => window.interactionProbe)).frames)
      if (!baseline) assert(ownerReverse < 1, 'free local pellet reversed by ' + ownerReverse)
      // Retrieve the real shot after its owner grace has elapsed, approaching from outside its reach.
      const pellet = [...world.pellets].find((body) => body.owner === owner.id)!
      assert(pellet, 'free shot available for collection')
      place(lead(), pellet.x - lead().radius - 70, pellet.y)
      await settle()
      await watch({
        id: pellet.id,
        kind: 'pellet',
        x: pellet.x,
        y: pellet.y,
        radius: pellet.radius,
      })
      await mark('pellet')
      await a.keyboard.down('ArrowRight')
      await expect.poll(() => world.entities.has(pellet.id), { timeout: 8000 }).toBe(false)
      await a.keyboard.up('ArrowRight')
      await settle()
      p = await probe()
      const pelletTouch = after(p.frames, p.marks.pellet!, (f) => f.watchTouch === true)
      const pelletHidden = after(p.frames, p.marks.pellet!, (f) => f.watchHidden === true)
      const pelletGrowth = growthFrame(p.frames, p.marks.pellet!, pellet.mass)
      assert(pelletTouch && pelletHidden && pelletGrowth, 'pellet contact, removal and growth')
      await watch(null)
      place(lead(), 3500, 3800)
      place([...other.cells][0]!, 3500, 4350)
      const target = world.addHazard({
        x: lead().x + owner.aim.x * 185,
        y: lead().y + owner.aim.y * 185,
      })
      const start = { x: target.x, y: target.y },
        aim = { ...owner.aim }
      await settle()
      await traceBoth(start.x, start.y, target.id)
      await expect
        .poll(async () =>
          Promise.all(
            [a, b].map((page) =>
              page.evaluate(() => window.interactionProbe.frames.at(-1)?.rawPush),
            ),
          ),
        )
        .toEqual([0, 0])
      await mark('push')
      await clickEject()
      await expect
        .poll(() => target.mass, { timeout: 8000 })
        .toBe(arenaConfig.hazardMass + arenaConfig.ejectMass)
      await expect.poll(() => Math.hypot(target.vx, target.vy), { timeout: 10000 }).toBe(0)
      const distance = (target.x - start.x) * aim.x + (target.y - start.y) * aim.y
      await expect
        .poll(
          async () => {
            const positions = await Promise.all(
              [a, b].map((page) =>
                page.evaluate(() => window.interactionProbe.frames.at(-1)?.pushed),
              ),
            )
            return Math.max(...positions.map((value) => Math.abs((value ?? 0) - distance)))
          },
          { timeout: 5000 },
        )
        .toBeLessThan(1)
      const pushed = await probe()
      const pushFrames = pushed.frames.filter(
        (f) => f.t >= pushed.marks.push! && f.pushed !== undefined,
      )
      const pushShown = pushFrames.find((f) => f.pushed! > 1),
        pushHost = pushFrames.find((f) => f.rawPush! > 1)
      assert(pushShown && pushHost, 'local and authoritative hazard motion')
      const pushLead = pushHost.t - pushShown.t
      if (!baseline && rtt >= 250)
        assert(pushLead > 0, 'local push must precede host position at high RTT')
      const lastPellet = pushFrames
        .filter((f) => f.t <= pushShown.t && f.pelletTravel !== undefined)
        .at(-1)
      assert(lastPellet, 'pellet approaches hazard on screen')
      const duplicates = {
        feed: p.events.filter((e) => e.kind === 'feed').length,
        fracture: p.events.filter((e) => e.kind === 'fracture').length,
        eject: p.events.filter((e) => e.kind === 'eject').length,
        ability: p.events.filter((e) => e.kind === 'ability-start').length,
        tool: p.events.filter((e) => e.kind === 'tool').length,
      }
      const interactionEffects = p.events.filter((e) =>
        ['feed', 'fracture', 'eject', 'ability-start', 'tool'].includes(e.kind),
      )
      const audible = interactionEffects.filter((e) => e.voices > 0).length
      if (!baseline) {
        assert.deepEqual(duplicates, { feed: 2, fracture: 1, eject: 1, ability: 1, tool: 3 })
        assert.equal(
          audible,
          interactionEffects.length,
          'every isolated interaction scheduled its audio cue',
        )
      }
      // Exercise the real held mouse path with a stationary owner. Count every launch processed
      // on the host, including pellets that subsequently leave the visible area or hit something.
      place(lead(), 7500, 7200)
      await settle()
      const massBefore = lead().mass
      const shotsBefore = shotCount.get(owner.id) ?? 0
      await hoverAim()
      await a.mouse.down()
      await wait(1150)
      await a.mouse.up()
      await settle()
      const burst = await probe()
      const burstStart = burst.marks.Mouse0!
      const heldMs = burst.marks.upMouse0! - burstStart
      const launches = burst.events.filter((e) => e.kind === 'eject' && e.t >= burstStart)
      const lastShotSeq = launches.at(-1)?.inputSeq
      if (lastShotSeq !== undefined)
        await expect
          .poll(() => a.evaluate(() => window.interactionProbe.frames.at(-1)?.ack ?? 0), {
            timeout: 8000,
          })
          .toBeGreaterThanOrEqual(lastShotSeq)
      const hostShots = (shotCount.get(owner.id) ?? 0) - shotsBefore
      assert(launches.length && hostShots, 'held ejection emitted a first shot')
      if (!baseline)
        assert.equal(
          hostShots,
          launches.length,
          'Every legal held shot must reach the host after its input acknowledgement: ' +
            JSON.stringify(launches.map((e) => e.inputSeq)),
        )
      assert(
        lead().mass <= massBefore - hostShots * arenaConfig.ejectMass + 0.01,
        'host paid for each pellet',
      )
      const gaps = launches.slice(1).map((e, i) => e.t - launches[i]!.t)
      const firstLaunchFrame = after(burst.frames, launches[0]!.t, () => true)!
      if (!baseline) {
        // Allow a skipped tick and normal render scheduling in this real-time fixture.
        const intervalMs =
          (Math.ceil(arenaConfig.ejectCooldown * simulationConfig.ticksPerSecond) * 1000) /
          simulationConfig.ticksPerSecond
        assert(
          launches.length >= Math.floor(heldMs / intervalMs) - 1,
          'local cooldown lost repeated shots',
        )
        assert(
          Math.max(...gaps) < intervalMs * 2,
          'local ejection cadence stalled for ' + Math.max(...gaps) + ' ms',
        )
      }
      // Only the launched child can cover this target. Both browsers must receive the host result.
      const parent = lead()
      const victim = [...other.cells][0]!
      world.setPlayerMass(owner.id, 180)
      world.setPlayerMass(other.id, 50)
      place(parent, 9000, 4000)
      const childRadius = radiusForMass(parent.mass / 2)
      const forward = baseline ? 105 : childRadius + 8
      const side = baseline ? 0 : childRadius - victim.radius * arenaConfig.consumeDepth - 0.2
      place(
        victim,
        parent.x + owner.aim.x * forward - owner.aim.y * side,
        parent.y + owner.aim.y * forward + owner.aim.x * side,
      )
      await settle()
      assert.equal(other.cells.size, 1)
      await a.keyboard.press('Space')
      await expect(b.getByRole('dialog', { name: 'Specimen absorbed' })).toBeVisible({
        timeout: 8000,
      })
      await expect
        .poll(async () => (await probe()).events.filter((e) => e.kind === 'consume').length)
        .toBe(1)
      const splitResult = await probe()
      const eater = splitResult.events.find((e) => e.kind === 'consume')!.cellId
      assert(
        eater !== parent.id && [...owner.cells].some((c) => c.id === eater),
        'split child absorbed the rival',
      )
      assert.equal(owner.opponentsDefeated, 1)
      const lifecycle = final
        ? await verifyLifecycle({
            a,
            b,
            world,
            owner,
            other,
            victim: victim.id,
            rtt,
            place,
            history,
            mergeMark,
            disconnect: () => {
              assert.equal(upgraded.length, 2)
              upgraded[1]!.destroy()
            },
            foodId: food.id,
            pelletId: pellet.id,
            foodTouch,
            pelletTouch,
            foodGrowth,
            pelletGrowth,
            hazardTouch,
            hazardShown,
            ejectPress,
            ejectShown,
            abilityPress,
            abilityShown,
          })
        : undefined
      if (final) assert(maxLedgerError < 1e-6, 'mass ledger error ' + maxLedgerError)
      assert.deepEqual(errors, [])
      const row = {
        build: label,
        ...(field ? { abilityForm: 'lancer' } : {}),
        ...(lifecycle ? { lifecycle, maxLedgerError } : {}),
        targetRtt: rtt,
        renderer: await a.locator('canvas').evaluate((canvas) => {
          if (!(canvas instanceof HTMLCanvasElement)) throw Error('Missing arena canvas')
          const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
          const ext = gl?.getExtension('WEBGL_debug_renderer_info')
          return ext
            ? String(gl!.getParameter(ext.UNMASKED_RENDERER_WEBGL))
            : gl
              ? 'WebGL (masked)'
              : 'Canvas'
        }),
        chromium: browser.version(),
        fractureCameraErrorUnits: round(fractureCameraError),
        splitChildAbsorptions: owner.opponentsDefeated,
        foodShownMs: round(foodHidden - foodTouch),
        foodHostMs: round(foodHost - foodTouch),
        hazardShownMs: round(hazardShown - hazardTouch),
        hazardHostMs: round(hazardHost - hazardTouch),
        ownerReverseUnits: round(ownerReverse),
        observerReverseUnits: round(observerReverse),
        hazardPushLeadMs: round(pushLead),
        lastPelletToPushMs: round(pushShown.t - lastPellet.t),
        finalPushUnits: round(distance),
        ejectShownMs: round(ejectShown - ejectPress),
        ejectHostMs: round(ejectHost - ejectPress),
        abilityShownMs: round(abilityShown - abilityPress),
        abilityHostMs: round(abilityHost - abilityPress),
        counterTools: casts,
        pelletShownMs: round(Math.max(0, pelletHidden - pelletTouch)),
        shownFrames: {
          food: foodShownFrames,
          foodGrowth: foodGrowthFrames,
          hazard: hazardShownFrames,
          pellet: shownFrames(p.frames, pelletTouch, pelletHidden),
          pelletGrowth: shownFrames(p.frames, pelletTouch, pelletGrowth),
          eject: shownFrames(p.frames, ejectPress, ejectShown),
          ability: shownFrames(p.frames, abilityPress, abilityShown),
          heldFirst: shownFrames(burst.frames, burstStart, firstLaunchFrame),
        },
        heldEject: {
          heldMs: round(heldMs),
          shown: launches.length,
          host: hostShots,
          largestGapMs: round(Math.max(...gaps)),
        },
        audibleInteractionCues: audible,
        feedbackEvents: duplicates,
        ...(await link.stats()),
      }
      rows.push(row)
      console.info(JSON.stringify(row))
    } catch (error) {
      rows.push({ build: label, targetRtt: rtt, error: String(error).slice(0, 320) })
      console.error('Profile failed', rtt, error instanceof Error ? error.stack : error)
      process.exitCode = 1
    } finally {
      await link.setRtt(0)
      await Promise.all(contexts.map((c) => c.close()))
      await site.close()
      await link.close()
      for (const socket of connections) socket.destroy()
      await game.multiplayer.gracefullyShutdown(false)
      stopTracingMass?.()
    }
  }
} finally {
  await browser.close()
  await mkdir('.tools', { recursive: true })
  await writeFile(
    '.tools/interactions-' + label + (kernel ? '-netem' : '') + '.json',
    JSON.stringify(rows, null, 2),
  )
}
