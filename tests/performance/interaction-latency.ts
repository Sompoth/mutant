/**
 * Interaction latency over real sockets with two independent browser clients.
 * For each RTT, measures how long after the decisive moment (contact or key press) the player
 * sees feedback, and separately when the host's authoritative result reaches the client.
 * The probe uses only APIs present before and after interaction prediction, so the same script
 * can profile an older build for comparison.
 *
 *   pnpm profile:interactions [rtt ...] [--netem]
 */
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium, expect, type Page } from '@playwright/test'
import { Arena, type Cell, type Entity, type Player } from '@mutant-io/simulation'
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
  abilityActive: boolean
  confirmed: number | null
  watchTouch: boolean | null
  watchHidden: boolean | null
}
interface Probe {
  frames: Frame[]
  events: { t: number; kind: string }[]
  watch: { id: number; kind: 'food' | 'hazard'; x: number; y: number; radius: number } | null
  marks: Record<string, number>
}
interface BrowserSession {
  frame(ms: number, w: number, h: number): void
  dispatch(e: { kind: string; owner: number }): void
  network: { state: string } | null
  world: { arena: Arena; player: Player }
  clock: { alpha: number }
  displayCells(): Iterable<Cell>
  previewCells(): readonly Entity[]
  visualBody?(e: Entity): Entity
  positionOf(e: Entity, alpha: number): { x: number; y: number }
  replica?: { interactions?: { stats: { confirmed: number } } }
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
    const dispatch = Session.prototype.dispatch
    Session.prototype.dispatch = function (e) {
      if (e.owner === this.world.player.id)
        probe.events.push({ t: performance.now(), kind: e.kind })
      dispatch.call(this, e)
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
        watchHidden = !arena.index
          .query(at.x - 1, at.y - 1, at.x + 1, at.y + 1)
          .some((e) => e.id === watch.id)
        watchTouch = [...this.displayCells()].some((c) => {
          const shown = this.visualBody ? this.visualBody(c) : c
          const p = this.positionOf(shown, this.clock.alpha)
          const d = Math.hypot(p.x - at.x, p.y - at.y)
          // Base radius: provisional growth must not make the probe report contact earlier.
          return watch.kind === 'food'
            ? d <= c.radius - watch.radius * 0.35
            : d <= c.radius + watch.radius
        })
      }
      probe.frames.push({
        t: performance.now(),
        drawn: [...this.displayCells()].length,
        cells: player.cells.size,
        food: player.foodEaten,
        ownPellets: [...arena.pellets].filter((p) => p.owner === player.id).length,
        previewPellets: this.previewCells().filter((e) => e.kind === 'pellet').length,
        abilityActive: player.abilityUntil > arena.tick,
        confirmed: this.replica?.interactions?.stats.confirmed ?? null,
        watchTouch,
        watchHidden,
      })
      if (probe.frames.length > 4000) probe.frames.splice(0, 1000)
    }
  })
}
const after = (frames: Frame[], t: number, test: (f: Frame) => boolean) =>
  frames.find((f) => f.t >= t && test(f))?.t

const kernel = process.argv.includes('--netem')
const matrix = process.argv
  .slice(2)
  .filter((arg) => !arg.startsWith('--'))
  .map(Number)
assert(
  matrix.every((ms) => Number.isFinite(ms) && ms >= 0 && ms <= 1500),
  'Expected RTT in ms',
)
const label = process.env.PROFILE_LABEL ?? 'current'
const browser = await chromium.launch({
  args: [
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
  ],
})
const rows: Record<string, unknown>[] = []
try {
  for (const rtt of matrix.length ? matrix : [20, 50, 100, 150, 250, 350, 500]) {
    const world = new Arena(92, 0, 'off')
    const game = createGameServer({
      handleSignals: false,
      arena: { createWorld: () => world, populationTarget: 0, protectionSeconds: 0 },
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
      for (const page of [a, b]) page.on('pageerror', (e) => errors.push(e.message))
      for (const [i, page] of [a, b].entries()) {
        await page.goto(origin)
        await installProbe(page)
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
      await a.getByRole('button', { name: 'Buy Rapid Dash' }).click()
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

      // Food on the path: contact on screen → food hidden, and → host count arrives.
      const food = world.addFood({ x: lead().x + 95, y: lead().y })
      await settle()
      await watch({ id: food.id, kind: 'food', x: food.x, y: food.y, radius: food.radius })
      await mark('food')
      await a.keyboard.down('ArrowRight')
      await expect.poll(() => owner.foodEaten, { timeout: 8000 }).toBe(1)
      await a.keyboard.up('ArrowRight')
      await settle()
      let p = await probe()
      const foodTouch = after(p.frames, p.marks.food!, (f) => f.watchTouch === true)
      const foodHidden = after(p.frames, p.marks.food!, (f) => f.watchHidden === true)
      const foodHost = after(p.frames, p.marks.food!, (f) => f.food >= 1)
      assert(foodTouch && foodHidden && foodHost, 'food timings')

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
      await watch(null)
      for (const c of owner.cells) {
        c.mergeAt = 0
        place(c, 5000, 5000)
      }
      await expect(a.getByLabel('Owned cells')).toHaveText('1', { timeout: 8000 })
      world.setPlayerMass(owner.id, 180)
      await settle()

      // Ejection: key press → projectile drawn, and → host pellet arrives.
      await mark('eject')
      await a.keyboard.press('KeyW')
      await expect.poll(() => world.pellets.size, { timeout: 8000 }).toBe(1)
      await settle()
      p = await probe()
      const ejectShown = after(
        p.frames,
        p.marks.eject!,
        (f) => f.previewPellets > 0 || f.ownPellets > 0,
      )
      const ejectHost = after(p.frames, p.marks.eject!, (f) => f.ownPellets > 0)
      assert(ejectShown && ejectHost, 'eject timings')

      // Ability: activation shown (before any intended windup), and host confirmation.
      const confirmedBefore = (await probe()).frames.at(-1)?.confirmed ?? null
      await mark('ability')
      await a.keyboard.press('KeyQ')
      await expect.poll(() => owner.abilityUntil > world.tick, { timeout: 8000 }).toBe(true)
      await settle()
      p = await probe()
      const abilityShown = after(p.frames, p.marks.ability!, (f) => f.abilityActive)
      const abilityHost =
        confirmedBefore === null
          ? abilityShown
          : after(p.frames, p.marks.ability!, (f) => (f.confirmed ?? 0) > confirmedBefore)
      assert(abilityShown && abilityHost, 'ability timings')

      // Counter-tool: key press → effect dispatched, and host confirmation.
      const toolConfirmedBefore = p.frames.at(-1)?.confirmed ?? null
      await mark('tool')
      await a.keyboard.press('Digit3')
      await expect.poll(() => owner.toolCharges.wave, { timeout: 8000 }).toBe(0)
      await settle()
      p = await probe()
      const toolShown = p.events.find((e) => e.t >= p.marks.tool! && e.kind === 'tool')?.t
      const toolHost =
        toolConfirmedBefore === null
          ? toolShown
          : after(p.frames, p.marks.tool!, (f) => (f.confirmed ?? 0) > toolConfirmedBefore)
      assert(toolShown && toolHost, 'tool timings')

      const duplicates = {
        feed: p.events.filter((e) => e.kind === 'feed').length,
        fracture: p.events.filter((e) => e.kind === 'fracture').length,
        eject: p.events.filter((e) => e.kind === 'eject').length,
        ability: p.events.filter((e) => e.kind === 'ability-start').length,
        tool: p.events.filter((e) => e.kind === 'tool').length,
      }
      assert.deepEqual(errors, [])
      const row = {
        build: label,
        targetRtt: rtt,
        foodShownMs: round(foodHidden - foodTouch),
        foodHostMs: round(foodHost - foodTouch),
        hazardShownMs: round(hazardShown - hazardTouch),
        hazardHostMs: round(hazardHost - hazardTouch),
        ejectShownMs: round(ejectShown - p.marks.eject!),
        ejectHostMs: round(ejectHost - p.marks.eject!),
        abilityShownMs: round(abilityShown - p.marks.ability!),
        abilityHostMs: round(abilityHost - p.marks.ability!),
        toolShownMs: round(toolShown - p.marks.tool!),
        toolHostMs: round(toolHost - p.marks.tool!),
        feedbackEvents: duplicates,
        ...(await link.stats()),
      }
      rows.push(row)
      console.info(JSON.stringify(row))
    } catch (error) {
      rows.push({ build: label, targetRtt: rtt, error: String(error).slice(0, 320) })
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
    '.tools/interactions-' + label + (kernel ? '-netem' : '') + '.json',
    JSON.stringify(rows, null, 2),
  )
}
