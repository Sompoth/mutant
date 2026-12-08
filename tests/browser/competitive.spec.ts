import { writeFile } from 'node:fs/promises'
import type { Duplex } from 'node:stream'
import { Arena, groupCenter } from '@mutant-io/simulation'
import type { MatchResult } from '@mutant-io/shared'
import { expect, test, type Page } from '@playwright/test'
import { createGameServer } from '../../apps/server/src/server.js'
import { testDatabase } from '../../apps/server/test/database.js'
import { orderedLink } from '../performance/ordered-link.js'
import { netemLink } from '../performance/netem-link.js'
import { openArenaSite } from './arena-site.js'

interface SplitView {
  frame(ms: number, width: number, height: number): void
  displayCells(): { size: number }
  world: { player: { cells: { size: number } } }
}
interface SplitMeasurement {
  pressed: number
  pointerType?: string
  firstDraw?: number
  confirmedDraw?: number
  frames: number
}
declare global {
  interface Window {
    duelSplit: SplitMeasurement
  }
}
async function measureSplit(page: Page) {
  await page.evaluate(async () => {
    const url = performance
      .getEntriesByType('resource')
      .map((r) => r.name)
      .find((r) => /\/src\/game\/session\.ts(?:\?|$)/.test(r))
    if (!url) throw new Error('Session module unavailable')
    const { GameSession: Session } = (await import(url)) as {
      GameSession: { prototype: SplitView }
    }
    const original = Session.prototype.frame
    const probe = (window.duelSplit = { pressed: 0, frames: 0 } as SplitMeasurement)
    document.querySelector<HTMLButtonElement>('button[aria-label="Split cell"]')!.addEventListener(
      'pointerdown',
      (event) => {
        probe.pointerType = event.pointerType
        probe.pressed = performance.now()
      },
      { once: true, capture: true },
    )
    Session.prototype.frame = function (...args) {
      original.apply(this, args)
      if (!probe.pressed) return
      const elapsed = performance.now() - probe.pressed
      if (probe.firstDraw === undefined) {
        probe.frames++
        if (this.displayCells().size > 1) probe.firstDraw = elapsed
      }
      if (this.world.player.cells.size > 1) {
        probe.confirmedDraw = elapsed
        Session.prototype.frame = original
      }
    }
  })
}

test('two guests confirm a duel, split, see the result and return to the lobby', async ({
  page,
  browser,
  isMobile,
}, info) => {
  test.setTimeout(65_000)
  const server = createGameServer({
    handleSignals: false,
    arena: { previewModes: ['ranked-duel'] },
  })
  const other = await browser.newContext({
    viewport: page.viewportSize()!,
    isMobile: !!info.project.use.isMobile,
    hasTouch: !!info.project.use.hasTouch,
  })
  const rival = await other.newPage()
  const errors: string[] = []
  for (const tab of [page, rival]) tab.on('pageerror', (error) => errors.push(error.message))
  let link: Awaited<ReturnType<typeof orderedLink>> | undefined
  let site: Awaited<ReturnType<typeof openArenaSite>>['site'] | undefined
  try {
    await server.multiplayer.listen(0, '127.0.0.1')
    const address = server.httpServer.address()
    if (!address || typeof address === 'string') throw new Error('Arena listener unavailable')
    link = await orderedLink(address.port)
    link.setRtt(200)
    const host = await openArenaSite(link.origin)
    site = host.site
    async function join(tab: Page, name: string) {
      await tab.goto(host.origin)
      await tab.getByLabel('Guest name').fill(name)
      await tab.getByRole('button', { name: 'Public rooms' }).click()
      await tab.getByRole('button', { name: 'Join Unrated Duel' }).click()
      await expect(tab.getByRole('region', { name: 'Match status' })).toBeVisible()
    }
    await join(page, 'Aster')
    await expect(page.getByRole('heading', { name: 'Waiting for players' })).toBeVisible()
    await page.keyboard.press('Space')
    await join(rival, 'Lumen')
    const ready = (tab: Page) => tab.getByRole('button', { name: 'Ready to play' })
    await expect(page.getByLabel('Duel competitors')).toContainText('Unranked')
    await expect(page.getByLabel('Duel competitors')).toContainText('Lumen')
    await page.screenshot({ path: info.outputPath('opponent-introduction.png') })
    await ready(page).focus()
    await page.keyboard.press('Enter')
    await expect(rival.getByText('1 of 2 ready')).toBeVisible()
    await ready(rival).click()
    await expect(page.getByRole('heading', { name: /Starting in/ })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Split cell' })).toBeVisible({ timeout: 7000 })
    await expect(page.getByLabel('Owned cells')).toHaveText('1')
    await expect(page.getByRole('button', { name: 'Use Rapid Dash' })).toBeVisible()
    await measureSplit(page)
    const split = page.getByRole('button', { name: 'Split cell' })
    if (isMobile) await split.tap()
    else await split.click()
    await expect(page.getByLabel('Owned cells')).toHaveText('2')
    await expect.poll(() => page.evaluate(() => window.duelSplit.confirmedDraw)).toBeDefined()
    const { firstDraw, frames, confirmedDraw, pointerType } = await page.evaluate(
      () => window.duelSplit,
    )
    expect(pointerType).toBe(isMobile ? 'touch' : 'mouse')
    expect(frames).toBeLessThanOrEqual(2)
    expect(firstDraw!).toBeLessThan(confirmedDraw!)
    const renderer = await page
      .locator('canvas[aria-label="Playable online specimen arena"]')
      .evaluate((element) => {
        const canvas = element as HTMLCanvasElement
        const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
        if (!gl) return 'Canvas 2D'
        const debug = gl.getExtension('WEBGL_debug_renderer_info')
        return String(gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER))
      })
    const timingFile = info.outputPath('split-response.json')
    await writeFile(
      timingFile,
      JSON.stringify({
        targetRttMs: 200,
        pointerType,
        firstDraw,
        frames,
        confirmedDraw,
        renderer,
        chromium: browser.version(),
        ...link.stats(),
      }),
    )
    await info.attach('split-response', { path: timingFile, contentType: 'application/json' })
    await rival.getByRole('button', { name: 'Leave arena' }).click()
    const result = page.getByRole('region', { name: 'Match status' })
    await expect(result.getByRole('heading', { name: 'Victory' })).toBeVisible()
    await expect(result).toContainText('Lumen')
    await expect(result).toContainText('Forfeit')
    await expect(result.getByRole('button', { name: 'Play Again' })).toBeVisible()
    await page.screenshot({ path: info.outputPath('duel-result.png') })
    await result.getByRole('button', { name: 'Return to lobby' }).click()
    await expect(page.getByRole('button', { name: 'Quick Play' })).toBeVisible()
    await page.getByRole('button', { name: 'Public rooms' }).click()
    await page.getByRole('button', { name: 'Join Practice Duel (AI)', exact: true }).click()
    const practice = page.getByRole('region', { name: 'Match status' })
    await expect(practice.getByLabel('Duel competitors')).toContainText('AI opponent')
    await expect(practice.getByLabel('Duel competitors')).toContainText('Practice AI')
    await expect(practice).toContainText('Unrated duel')
    await practice.getByRole('button', { name: 'Return to lobby' }).click()
    expect(errors).toEqual([])
  } finally {
    await other.close()
    await site?.close()
    await link?.close()
    await server.multiplayer.gracefullyShutdown(false)
  }
})

test('two human clients play all three rounds, reconnect, draw on mass and queue again', async ({
  page,
  browser,
  isMobile,
}, info) => {
  const regulation = process.env.DUEL_QA_FULL_LENGTH === 'true' ? 180 : 15
  test.setTimeout((2 * regulation + 155) * 1000)
  const results: MatchResult[] = []
  const roundTimes = new Map<number, { first: number; last: number }>()
  const spawns = new Map<number, Map<number, ReturnType<typeof groupCenter>>>()
  const db = await testDatabase()
  const mailbox = new Map<string, string>()
  let world: Arena | undefined
  const server = createGameServer({
    handleSignals: false,
    progression: db.service,
    socialConfig: {
      origin: 'http://localhost',
      clans: false,
      mail: async (address, _kind, href) => {
        mailbox.set(address, href)
      },
    },
    arena: {
      previewModes: ['ranked-duel'],
      duelRoundSeconds: regulation,
      duelReconnectSeconds: 12,
      createWorld: (mode) => (world = new Arena(716, 0, mode.events, mode)),
      onTick: (_duration, current) => {
        const player = current.players.values().next().value
        if (!player) return
        const now = performance.now()
        const span = roundTimes.get(player.bornAt)
        if (span) span.last = now
        else {
          roundTimes.set(player.bornAt, { first: now, last: now })
          spawns.set(
            player.bornAt,
            new Map([...current.players].map(([id, p]) => [id, groupCenter(p)])),
          )
        }
      },
      onMatchResult: (result) => {
        results.push(result)
      },
    },
  })
  const sockets: Duplex[] = []
  server.httpServer.on('upgrade', (_req, socket) => sockets.push(socket))
  const ctx = await browser.newContext({
    viewport: page.viewportSize()!,
    hasTouch: isMobile,
    isMobile,
  })
  const rival = await ctx.newPage()
  const createLink = process.env.DUEL_QA_NETEM === 'true' ? netemLink : orderedLink
  let link: Awaited<ReturnType<typeof createLink>> | undefined
  let site: Awaited<ReturnType<typeof openArenaSite>>['site'] | undefined
  try {
    await server.multiplayer.listen(0, '127.0.0.1')
    const addr = server.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('Missing duel listener')
    link = await createLink(addr.port)
    await link.setRtt(200)
    const host = await openArenaSite(link.origin)
    site = host.site
    async function enter(tab: Page, name: string) {
      // The browser's own cookie jar carries the verified session into ordinary matchmaking.
      const email = name.toLowerCase() + '@example.test'
      const post = async (path: string, data: Record<string, string | boolean>) => {
        const response = await tab.request.post(host.origin + '/arena-net/' + path, {
          data,
          headers: { 'X-Mutant-Request': '1' },
        })
        expect(response.ok(), 'Account fixture ' + path + ' returned ' + response.status()).toBe(
          true,
        )
      }
      await post('account/session', {})
      await post('social/auth/register', { email })
      await expect.poll(() => mailbox.has(email)).toBe(true)
      const token = new URLSearchParams(new URL(mailbox.get(email)!).hash.slice(1)).get('verify')!
      await post('social/auth/verify', { token, password: 'temporary duel fixture password' })
      const me = await tab.request.get(host.origin + '/arena-net/social/me')
      expect(me.status()).toBe(200)
      await post('social/profile', {
        username: name.toLowerCase() + 'pilot',
        label: name,
        avatar: 'protoform',
        visibility: 'public',
        show_presence: false,
        accept_requests: true,
      })
      await tab.goto(host.origin)
      await expect(tab.getByRole('button', { name: 'My account' })).toContainText(name)
      await expect(tab.getByLabel('Guest name')).toHaveCount(0)
      await tab.getByRole('button', { name: 'Public rooms' }).click()
      await tab.getByRole('button', { name: 'Join Unrated Duel', exact: true }).click()
    }
    await enter(page, 'Aster')
    await enter(rival, 'Lumen')
    await expect(page.getByRole('region', { name: 'Match status' })).toContainText('Unrated duel')
    for (const tab of [page, rival])
      await tab.getByRole('button', { name: 'Ready to play' }).click()
    await expect(page.getByLabel('Round number')).toHaveText('Round 1 of 3', { timeout: 9000 })
    const arena = world!,
      [first, second] = [...arena.players.values()]
    expect(first && second).toBeTruthy()
    const initial = spawns.get(first!.bornAt)!.get(first!.id)!,
      opposite = spawns.get(second!.bornAt)!.get(second!.id)!
    expect(initial.mass).toBe(arena.mode.startingMass)
    expect(initial.mass).toBe(opposite.mass)
    expect(initial.x + opposite.x).toBe(arena.size)
    // Symmetric food lanes. Only the steering player takes the nutrients and earns the mass ratio.
    function lanes(field: Arena = arena) {
      for (let i = 0; i < 14; i++) {
        const x = initial.x + 65 + 7 * i
        field.addFood({ x, y: initial.y })
        field.addFood({ x: field.size - x, y: field.size - initial.y })
      }
    }
    lanes()
    await page.getByLabel('Online arena controls').focus()
    await page.keyboard.down('ArrowRight')
    await expect(page.getByRole('heading', { name: 'Round won' })).toBeVisible({ timeout: 15000 })
    await page.keyboard.up('ArrowRight')
    await expect(rival.getByRole('heading', { name: 'Round lost' })).toBeVisible()
    expect(first!.foodEaten).toBeGreaterThanOrEqual(8)
    expect(first!.opponentsDefeated).toBe(1)
    expect(second!.cells.size).toBe(0)
    const oldCell = [...first!.cells][0]!.id
    await page.screenshot({ path: info.outputPath('round-transition.png') })
    expect(sockets).toHaveLength(2)
    sockets[1]!.destroy()
    await expect.poll(() => sockets.length, { timeout: 8500 }).toBe(3)
    await expect(rival.getByLabel('Round number')).toHaveText('Round 2 of 3', { timeout: 12000 })
    await expect(page.getByLabel('Round score')).toContainText('Aster 1')
    expect(arena.entities.has(oldCell)).toBe(false)
    expect(spawns.get(second!.bornAt)?.get(second!.id)).toEqual(initial)
    await expect(rival.getByLabel('Owned cells')).toHaveText('1')
    await expect(rival.getByLabel('Player mass')).toHaveText('64')
    lanes()
    await rival.getByLabel('Online arena controls').focus()
    await rival.keyboard.down('ArrowRight')
    await expect.poll(() => second!.foodEaten).toBeGreaterThan(1)
    await rival.keyboard.up('ArrowRight')
    await expect(rival.getByRole('heading', { name: 'Round won' })).toBeVisible({
      timeout: (regulation + 8) * 1000,
    })
    await expect(page.getByRole('region', { name: 'Match status' })).toContainText('Time limit')
    await expect(page.getByLabel('Round number')).toHaveText('Round 3 of 3', { timeout: 12000 })
    await expect(page.getByLabel('Round score')).toContainText('Lumen 1')
    await expect(page.getByLabel('Round timer')).toBeVisible()
    await page.screenshot({ path: info.outputPath('duel-play.png') })
    const measuredRtt = await Promise.all(
      [page, rival].map(async (tab) => {
        await tab.keyboard.press('Shift+F3')
        const metric = tab
          .getByRole('complementary', { name: 'Network diagnostics' })
          .locator('div')
          .filter({ has: tab.getByText('WebSocket RTT', { exact: true }) })
          .locator('dd')
        await expect(metric).toHaveText(/\d+ ms/)
        const ms = Number.parseInt((await metric.textContent())!, 10)
        await tab.keyboard.press('Shift+F3')
        return ms
      }),
    )
    for (const tab of [page, rival]) {
      await expect(tab.getByRole('heading', { name: 'Draw', exact: true })).toBeVisible({
        timeout: (regulation + 8) * 1000,
      })
      await expect(tab.getByLabel('Round results').locator('li')).toHaveCount(3)
    }
    const transport = await link.stats()
    expect(roundTimes.size).toBe(3)
    const roundWallMs = [...roundTimes.values()].map(({ first, last }) => Math.round(last - first))
    for (const ms of roundWallMs.slice(1))
      expect(Math.abs(ms - regulation * 1000)).toBeLessThan(1500)
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({
      winner: null,
      ratingEligible: false,
      rounds: [
        { reason: 'elimination', winner: 1 },
        { reason: 'time-limit', winner: 2 },
        { reason: 'time-limit', winner: null },
      ],
    })
    const matchId = results[0]!.matchId
    expect(
      await db.sql`select seq from competitive_history where match_id=${matchId}`,
    ).toHaveLength(0)
    const firstRoom = await page.getByLabel('Room ID').textContent()
    await page.getByRole('button', { name: 'Play Again' }).click()
    await expect(page.getByRole('heading', { name: 'Waiting for players' })).toBeVisible({
      timeout: 20000,
    })
    await rival.getByRole('button', { name: 'Play Again' }).click()
    await expect(page.getByRole('heading', { name: 'Meet your opponent' })).toBeVisible({
      timeout: 10000,
    })
    await expect(page.getByLabel('Duel competitors').getByText('Unranked')).toHaveCount(2)
    await expect(page.getByLabel('Room ID')).not.toHaveText(firstRoom!)
    await expect(rival.getByLabel('Room ID')).toHaveText(
      (await page.getByLabel('Room ID').textContent())!,
    )
    for (const tab of [page, rival])
      await tab.getByRole('button', { name: 'Ready to play' }).click()
    const rematch = world!
    for (const round of [1, 2]) {
      await expect(page.getByLabel('Round number')).toHaveText('Round ' + round + ' of 3', {
        timeout: 12000,
      })
      lanes(rematch)
      const direction = round === 1 ? 'ArrowRight' : 'ArrowLeft'
      await page.getByLabel('Online arena controls').focus()
      await page.keyboard.down(direction)
      await expect(
        page.getByRole('heading', { name: round === 1 ? 'Round won' : 'Victory', exact: true }),
      ).toBeVisible({ timeout: 15000 })
      await page.keyboard.up(direction)
      await expect(
        rival.getByRole('heading', { name: round === 1 ? 'Round lost' : 'Defeat', exact: true }),
      ).toBeVisible()
    }
    await expect(page.getByRole('region', { name: 'Match status' })).toHaveClass(/duel-win/)
    await expect(rival.getByRole('region', { name: 'Match status' })).toHaveClass(/duel-loss/)
    await expect(rival.getByLabel('Aster round wins')).toHaveText('2')
    await rival.screenshot({ path: info.outputPath('duel-defeat.png') })
    await page.screenshot({ path: info.outputPath('duel-victory.png') })
    expect(results).toHaveLength(2)
    const clinch = results[1]!
    expect(clinch).toMatchObject({
      winner: 1,
      ratingEligible: false,
      rounds: [
        { reason: 'elimination', winner: 1 },
        { reason: 'elimination', winner: 1 },
      ],
    })
    expect(
      await db.sql`select seq from competitive_history where match_id=${clinch.matchId}`,
    ).toHaveLength(0)
    await page.getByRole('button', { name: 'Return to lobby' }).click()
    await expect(page.getByRole('button', { name: 'Quick Play' })).toBeVisible()
    const journal = info.outputPath('duel-series.json')
    await writeFile(
      journal,
      JSON.stringify({
        rounds: results[0]!.rounds,
        playedTicks: results[0]!.playedTicks,
        roundLimitSeconds: regulation,
        roundWallMs,
        matchId,
        rated: results[0]!.ratingEligible,
        rematch: { matchId: clinch.matchId, rounds: clinch.rounds, winner: clinch.winner },
        connections: sockets.length,
        targetRtt: 200,
        measuredRtt,
        ...transport,
      }),
    )
    await info.attach('duel-series', { path: journal, contentType: 'application/json' })
    expect(await page.pageErrors()).toEqual([])
    expect(await rival.pageErrors()).toEqual([])
  } finally {
    await link?.setRtt(0)
    await ctx.close()
    await page.close()
    await site?.close()
    await link?.close()
    await server.multiplayer.gracefullyShutdown(false)
    await db.close()
  }
})
