import { expect as check, test, type BrowserContext, type Page } from '@playwright/test'
import { arenaConfig, rankedDefaults } from '@mutant-io/game-config'
import { Arena, groupCenter, type Player } from '@mutant-io/simulation'
import type { MatchResult } from '@mutant-io/shared'
import { createGameServer } from '../../apps/server/src/server.js'
import { testDatabase } from '../../apps/server/test/database.js'
import { rankedPlayer } from '../../apps/server/test/ranked-fixture.js'
import { orderedLink } from '../performance/ordered-link.js'
import { openArenaSite } from './arena-site.js'

const expect = check.configure({ timeout: 18000 })
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
function place(world: Arena, p: Player, x: number, y: number) {
  for (const cell of p.cells) {
    cell.x = cell.previousX = x
    cell.y = cell.previousY = y
    cell.vx = cell.vy = cell.impulseX = cell.impulseY = 0
    world.index.update(cell)
  }
}

test('four independent clients form a party and solo Duo, share pellets and ally-only calls, then contest and win Team Wars', async ({
  browser,
  page,
  isMobile,
}, info) => {
  test.setTimeout(210000)
  const db = await testDatabase(undefined, {
    ...rankedDefaults,
    readySeconds: 50,
    arrivalSeconds: 70,
    expandSeconds: 2,
  })
  const worlds = new Map<string, Arena>(),
    outcomes: MatchResult[] = [],
    tickMs: number[] = []
  let feed = false,
    shot = 0,
    receiver = 0,
    delivered = 0,
    beforeFeed = 0,
    gained = 0
  let startingMass: number[] = []
  const server = createGameServer({
    handleSignals: false,
    progression: db.service,
    arena: {
      duoBattleEnabled: true,
      previewModes: ['team-wars'],
      teamWarsTeams: 2,
      teamWarsSize: 2,
      teamWarsScoreLimit: 3,
      protectionSeconds: 1,
      graceSeconds: 12,
      populationTarget: 0,
      createWorld: (mode) => {
        const arena = new Arena(943, 0, 'off', mode)
        worlds.set(mode.name, arena)
        return arena
      },
      onMatchResult: (r) => {
        outcomes.push(r)
      },
      onTick: (duration, arena) => {
        tickMs.push(duration)
        if (arena.mode.name === 'Duo Battle' && arena.tick === 1)
          startingMass = [...arena.players.values()].map((p) => groupCenter(p).mass)
        if (!feed) return
        for (const e of arena.events) {
          if (e.kind === 'eject' && !shot) {
            shot = e.sourceId!
            const pellet = arena.entities.get(shot)
            const mate = [...arena.players.values()].find(
              (p) => p.id !== e.owner && arena.teammates(e.owner, p.id),
            )
            if (pellet && mate) {
              receiver = mate.id
              beforeFeed = groupCenter(mate).mass
              place(arena, mate, pellet.x, pellet.y)
            }
          }
          if (e.kind === 'feed' && e.sourceId === shot && e.owner === receiver) {
            delivered++
            gained = groupCenter(arena.players.get(receiver)!).mass - beforeFeed
          }
        }
      },
    },
  })
  const contexts: BrowserContext[] = []
  let link: Awaited<ReturnType<typeof orderedLink>> | undefined,
    site: Awaited<ReturnType<typeof openArenaSite>>['site'] | undefined
  const rtt = isMobile ? 200 : 100
  try {
    await server.multiplayer.listen(0, '127.0.0.1')
    const addr = server.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('Missing team listener')
    link = await orderedLink(addr.port)
    link.setRtt(rtt)
    const host = await openArenaSite(link.origin)
    site = host.site
    const tabs = [page]
    for (let i = 1; i < 4; i++) {
      const c = await browser.newContext({
        viewport: page.viewportSize()!,
        isMobile,
        hasTouch: isMobile,
        deviceScaleFactor: isMobile ? 2 : 1,
      })
      contexts.push(c)
      tabs.push(await c.newPage())
    }
    const [leader, mate, enemy, other] = tabs as [Page, Page, Page, Page]
    const names = ['Moss', 'Tide', 'Nova', 'Dusk'],
      wires = tabs.map(() => [] as string[])
    const post = async (p: Page, path: string, data: object) => {
      const res = await p.request.post(host.origin + '/arena-net/social/' + path, {
        data,
        headers: { 'X-Mutant-Request': '1' },
      })
      expect(res.ok(), path + ' ' + res.status()).toBe(true)
    }
    await Promise.all(
      tabs.map(async (p, i) => {
        const seat = await rankedPlayer(db)
        await p.context().addCookies([
          {
            name: 'mutant_guest',
            value: seat.secret,
            url: host.origin,
            httpOnly: true,
            sameSite: 'Strict',
          },
        ])
        await post(p, 'profile', {
          username: names[i]!.toLowerCase() + 'pilot',
          label: names[i],
          avatar: 'protoform',
          visibility: 'public',
          show_presence: false,
          accept_requests: true,
        })
        await p.addInitScript(
          (name) =>
            localStorage.setItem(
              'mutant.presentation.v1',
              JSON.stringify({ quality: 'low', controls: 'wasd', nickname: name }),
            ),
          names[i],
        )
        p.on('websocket', (ws) =>
          ws.on('framereceived', (frame) => {
            const data = frame.payload.toString()
            if (data.includes('team-call')) wires[i]!.push(data)
          }),
        )
        await p.goto(host.origin)
      }),
    )
    await post(leader, 'friend/request', { username: 'tidepilot' })
    await post(mate, 'friend/accept', { username: 'mosspilot' })
    await post(leader, 'group/create', { kind: 'party' })
    await post(leader, 'group/invite', { kind: 'party', username: 'tidepilot' })
    const social = await (await mate.request.get(host.origin + '/arena-net/social/state')).json()
    await post(mate, 'group/accept', { kind: 'party', group: social.offers[0].id })
    await Promise.all(
      tabs.map(async (p) => {
        await expect(button(p, 'My account')).toBeVisible()
        await button(p, 'Duo Battle').click()
        await button(p, 'Find Duo Match').click()
      }),
    )
    await Promise.all(
      tabs.map((p) => expect(button(p, 'Accept match')).toBeVisible({ timeout: 65000 })),
    )
    await leader.screenshot({ path: info.outputPath('duo-ready.png') })
    const probes = (await db.sql`select latency from ranked_queue order by latency`).map(
      (s) => s.latency,
    )
    await Promise.all(tabs.map((p) => button(p, 'Accept match').click()))
    await Promise.all(
      tabs.map((p) => expect(p.getByLabel('Team status')).toBeVisible({ timeout: 45000 })),
    )
    await expect(leader.getByLabel('Teammate Tide', { exact: true })).toHaveCount(1)
    await expect(enemy.getByLabel('Teammate Moss', { exact: true })).toHaveCount(0)
    await expect(enemy.getByLabel('Teammate Dusk', { exact: true })).toHaveCount(1)
    await leader.screenshot({ path: info.outputPath('duo-team.png') })
    const duo = worlds.get('Duo Battle')!
    expect(startingMass).toEqual([64, 64, 64, 64])
    const send = async (p: Page, msg: string) => {
      await button(p, 'Team signals').click()
      await button(p, msg).click()
    }
    await send(leader, 'Need help')
    await expect(mate.locator('.arena-signals')).toContainText('Need help')
    expect(wires.slice(2).flat()).toHaveLength(0)
    await button(mate, 'Team signals').click()
    await expect(
      mate.getByRole('dialog', { name: 'Team signals' }).locator('.signal-buttons button'),
    ).toHaveText(['Attack', 'Retreat', 'Follow me', 'Need help', 'Defend', 'Enemy nearby'])
    const mute = mate.getByRole('checkbox', { name: 'Mute Moss', exact: true })
    await mute.check()
    await expect(mute).toBeChecked()
    await button(mate, 'Close dialog').click()
    const firstSent = duo.tick
    await expect.poll(() => duo.tick - firstSent).toBeGreaterThan(90)
    await send(leader, 'Defend')
    await expect(leader.locator('.arena-signals')).toContainText('Defend')
    expect(wires[1]!.some((x) => x.includes('Defend'))).toBe(false)
    expect(wires.slice(2).flat()).toHaveLength(0)
    feed = true
    await button(leader, 'Eject mass').click()
    await expect.poll(() => delivered).toBe(1)
    expect(duo.entities.has(shot)).toBe(false)
    expect(gained).toBeGreaterThanOrEqual(arenaConfig.ejectMass - 0.15)
    expect(gained).toBeLessThanOrEqual(arenaConfig.ejectMass + 0.000001)
    feed = false
    const hunter = [...duo.players.values()].find(
      (p) => p.id !== receiver && duo.teammates(receiver, p.id),
    )!
    const pos = groupCenter(hunter)
    duo.setPlayerMass(hunter.id, 450)
    place(duo, duo.players.get(receiver)!, pos.x, pos.y)
    const overlapTick = duo.tick
    await expect.poll(() => duo.tick - overlapTick).toBeGreaterThan(5)
    expect(duo.players.get(receiver)!.cells.size).toBe(1)
    await leader.keyboard.press('Shift+F3')
    const metrics = leader.getByRole('complementary', { name: 'Network diagnostics' })
    const metric = (name: string) =>
      metrics
        .locator('div')
        .filter({ has: leader.getByText(name, { exact: true }) })
        .locator('dd')
    await expect(metric('WebSocket RTT')).toHaveText(/\d+ ms/)
    const observedSocketRtt = await metric('WebSocket RTT').innerText()
    const observedFrames = await metric('Client frames').innerText()
    const renderer = await leader
      .locator('canvas[aria-label="Playable online specimen arena"]')
      .evaluate((canvas) => {
        const surface = canvas as HTMLCanvasElement
        const gl = surface.getContext('webgl2') ?? surface.getContext('webgl')
        if (!gl) return 'Canvas'
        const info = gl.getExtension('WEBGL_debug_renderer_info')
        return String(gl.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER))
      })
    await leader.keyboard.press('Shift+F3')
    for (const rival of duo.players.values())
      if (!duo.teammates(rival.id, hunter.id)) place(duo, rival, pos.x, pos.y)
    for (const p of [leader, mate])
      await expect(p.getByRole('heading', { name: 'Victory', exact: true })).toBeVisible()
    for (const p of [enemy, other])
      await expect(p.getByRole('heading', { name: 'Defeat', exact: true })).toBeVisible()
    await expect
      .poll(async () =>
        Number(
          (await db.sql`select count(*) n from competitive_history where mode='duo-battle'`)[0]!.n,
        ),
      )
      .toBe(4)
    expect(outcomes[0]).toMatchObject({
      mode: 'duo-battle',
      ratingEligible: true,
      reason: 'elimination',
    })
    await Promise.all(
      tabs.map(async (p) => {
        await button(p, 'Return to lobby').click()
        await button(p, 'Public rooms').click()
        await button(p, 'Join Team Wars').click()
      }),
    )
    await Promise.all(tabs.map((p) => button(p, 'Ready to play').click()))
    await Promise.all(tabs.map((p) => expect(p.getByLabel('Team status')).toBeVisible()))
    const wars = worlds.get('Team Wars')!,
      members = [...wars.players.values()],
      first = members[0]!,
      ally = members.find((p) => p !== first && wars.teammates(first.id, p.id))!,
      rivals = members.filter((p) => !wars.teammates(p.id, first.id))
    const center = wars.size / 2
    place(wars, first, center - 70, center)
    place(wars, ally, center + 70, center)
    place(wars, rivals[0]!, center, center + 140)
    await expect(leader.getByLabel('Team status')).toContainText('Territory contested')
    await leader.screenshot({ path: info.outputPath('wars-contest.png') })
    const victim = rivals[0]!
    wars.setPlayerMass(first.id, 195)
    place(wars, victim, center - 70, center)
    await expect.poll(() => victim.diedAt).not.toBeNull()
    // Vacate the zone for the respawn check so a short score target cannot end the match first.
    place(wars, first, center - 760, center)
    place(wars, ally, center - 650, center)
    await expect
      .poll(async () =>
        (
          await Promise.all(
            tabs.map((p) => p.getByRole('heading', { name: 'Reinforcements incoming' }).count()),
          )
        ).reduce((a, b) => a + b, 0),
      )
      .toBe(1)
    await expect.poll(() => victim.cells.size, { timeout: 20000 }).toBe(1)
    expect(Math.round(groupCenter(victim).mass)).toBe(64)
    place(wars, first, center - 65, center)
    place(wars, ally, center + 65, center)
    wars.addPickup(groupCenter(ally), 'titan')
    await expect.poll(() => ally.fieldSpecies).toBe('titan')
    await expect.poll(() => outcomes.length, { timeout: 21000 }).toBe(2)
    const result = outcomes[1]!
    expect(result).toMatchObject({
      reason: 'score-limit',
      mode: 'team-wars',
      ratingEligible: false,
      winner: wars.teams.get(first.id),
    })
    expect(result.teamScores?.some((s) => s.points === 3)).toBe(true)
    await Promise.all(
      tabs.map((p) =>
        expect(p.getByRole('region', { name: 'Match status' })).toContainText(
          'Territory score reached',
        ),
      ),
    )
    await enemy.screenshot({ path: info.outputPath('wars-result.png') })
    for (const p of tabs) {
      expect(await p.pageErrors()).toEqual([])
      expect(
        await p.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      ).toBeLessThanOrEqual(1)
    }
    const sorted = tickMs.sort((a, b) => a - b)
    console.info(
      'Team browser verification',
      JSON.stringify({
        clients: tabs.length,
        targetRtt: rtt,
        measuredQueueRttMs: probes,
        observedSocketRtt,
        observedFrames,
        renderer,
        ...link.stats(),
        simTicks: sorted.length,
        p95TickMs: sorted[Math.floor(sorted.length * 0.95)],
        duoTicks: outcomes[0]!.playedTicks,
        warsTicks: result.playedTicks,
        enemyCallFrames: wires.slice(2).flat().length,
      }),
    )
  } finally {
    await Promise.all(contexts.map((c) => c.close()))
    await page.close()
    await site?.close()
    await link?.close()
    await server.multiplayer.gracefullyShutdown(false)
    await db.close()
  }
})

test('four solo clients retain their seats on reconnect, draw on equal aggregate mass and forfeit only when the last teammate leaves', async ({
  page,
  browser,
  isMobile,
}) => {
  test.setTimeout(125000)
  const sockets: import('node:stream').Duplex[] = [],
    results: MatchResult[] = []
  const server = createGameServer({
    handleSignals: false,
    arena: {
      previewModes: ['duo-battle'],
      duoRoundSeconds: 15,
      graceSeconds: 8,
      createWorld: (mode) => new Arena(904, 0, 'off', mode),
      onMatchResult: (r) => {
        results.push(r)
      },
    },
  })
  server.httpServer.on('upgrade', (_req, socket) => sockets.push(socket))
  const extra: BrowserContext[] = []
  let site: Awaited<ReturnType<typeof openArenaSite>>['site'] | undefined,
    link: Awaited<ReturnType<typeof orderedLink>> | undefined
  try {
    await server.multiplayer.listen(0, '127.0.0.1')
    const addr = server.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('Missing team listener')
    link = await orderedLink(addr.port)
    link.setRtt(isMobile ? 200 : 100)
    const host = await openArenaSite(link.origin)
    site = host.site
    const pages = [page]
    for (let i = 0; i < 3; i++) {
      const ctx = await browser.newContext({
        viewport: page.viewportSize()!,
        isMobile,
        hasTouch: isMobile,
      })
      extra.push(ctx)
      pages.push(await ctx.newPage())
    }
    for (const [i, p] of pages.entries()) {
      await p.addInitScript(
        (name) =>
          localStorage.setItem(
            'mutant.presentation.v1',
            JSON.stringify({ quality: 'low', controls: 'wasd', nickname: name }),
          ),
        'Scout' + i,
      )
      await p.goto(host.origin)
      await button(p, 'Public rooms').click()
      await button(p, 'Join Duo Battle').click()
      await expect(p.getByRole('region', { name: 'Match status' })).toBeVisible()
    }
    const ready = async () => {
      await Promise.all(pages.map((p) => button(p, 'Ready to play').click()))
      await Promise.all(pages.map((p) => expect(p.getByLabel('Team status')).toBeVisible()))
    }
    await ready()
    const room = await page.getByLabel('Room ID').textContent()
    expect(sockets).toHaveLength(4)
    sockets[0]!.destroy()
    await expect.poll(() => sockets.length).toBe(5)
    await expect(page.getByLabel('Team status')).toContainText('Scout2')
    await expect(page.getByLabel('Room ID')).toHaveText(room!)
    for (const p of pages)
      await expect(p.getByRole('heading', { name: 'Draw', exact: true })).toBeVisible({
        timeout: 23000,
      })
    expect(results[0]).toMatchObject({ reason: 'time-limit', winner: null, ratingEligible: false })
    expect(results[0]!.rounds[0]!.scores[0]!.mass).toBe(results[0]!.rounds[0]!.scores[1]!.mass)
    for (const p of pages) {
      await button(p, 'Play Again').click()
      await expect(
        p.getByRole('heading', { name: /Waiting for players|Confirm readiness/ }),
      ).toBeVisible()
    }
    await ready()
    const sides = await Promise.all(
      pages.map((p) => p.getByLabel('Team status').locator('b').first().innerText()),
    )
    const opponents = pages.filter((_, i) => sides[i] !== sides[0])
    expect(opponents).toHaveLength(2)
    await button(opponents[0]!, 'Leave arena').click()
    await expect(page.getByRole('button', { name: 'Split cell', exact: true })).toBeVisible()
    await expect(page.getByRole('region', { name: 'Match status' })).toHaveCount(0)
    await button(opponents[1]!, 'Leave arena').click()
    await expect(page.getByRole('heading', { name: 'Victory', exact: true })).toBeVisible()
    expect(results[1]).toMatchObject({
      reason: 'forfeit',
      winner: Number(sides[0]!.split(' ')[1]),
      ratingEligible: false,
    })
  } finally {
    await Promise.all(extra.map((c) => c.close()))
    await page.close()
    await site?.close()
    await link?.close()
    await server.multiplayer.gracefullyShutdown(false)
  }
})
