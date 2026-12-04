import { expect as check, test } from '@playwright/test'
import { Client } from 'colyseus.js'
import { ARENA_PROTOCOL, MATCH_PROTOCOL, type MatchResult } from '@mutant-io/shared'
import { rankedDefaults } from '@mutant-io/game-config'
import { Arena, groupCenter, type Player } from '@mutant-io/simulation'
import { createGameServer } from '../../apps/server/src/server.js'
import { testDatabase } from '../../apps/server/test/database.js'
import { rankedPlayer } from '../../apps/server/test/ranked-fixture.js'
import { ArenaPeer } from '../../apps/server/test/peer.js'
import { orderedLink } from '../performance/ordered-link.js'
import { openArenaSite } from './arena-site.js'

const expect = check.configure({ timeout: 18000 })
function place(a: Arena, p: Player, x: number, y: number) {
  for (const c of p.cells) {
    c.x = c.previousX = x
    c.y = c.previousY = y
    c.vx = c.vy = c.impulseX = c.impulseY = 0
    a.index.update(c)
  }
}
test('eight signed Survival seats contract, cast, collide and spectate a tied elimination over a delayed link', async ({
  page,
  browser,
  isMobile,
}, info) => {
  test.setTimeout(180000)
  const db = await testDatabase(undefined, {
    ...rankedDefaults,
    readySeconds: 45,
    arrivalSeconds: 65,
    expandSeconds: 1,
  })
  const results: MatchResult[] = [],
    ticks: number[] = [],
    peers: ArenaPeer[] = []
  let world!: Arena
  const server = createGameServer({
    handleSignals: false,
    progression: db.service,
    arena: {
      survivalEnabled: true,
      survivalPlayers: 8,
      survivalPhases: [8, 12, 18, 20, 12, 18],
      populationTarget: 0,
      createWorld: (mode) => (world = new Arena(950, 0, 'off', mode)),
      onMatchResult: (r) => {
        results.push(r)
      },
      onTick: (d) => {
        ticks.push(d)
      },
    },
  })
  const ctx = await browser.newContext({
    viewport: page.viewportSize()!,
    isMobile,
    hasTouch: isMobile,
  })
  let link: Awaited<ReturnType<typeof orderedLink>> | undefined,
    site: Awaited<ReturnType<typeof openArenaSite>>['site'] | undefined
  try {
    await server.multiplayer.listen(0, '127.0.0.1')
    const addr = server.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('Missing survival listener')
    link = await orderedLink(addr.port)
    link.setRtt(20)
    const host = await openArenaSite(link.origin)
    site = host.site
    const watch = await ctx.newPage(),
      tabs = [page, watch]
    const ps = await Promise.all(Array.from({ length: 8 }, () => rankedPlayer(db)))
    const labels = ['Aurora', 'Moss', 'River', 'Lake', 'Harbor', 'Quartz', 'Aster', 'Iris']
    await Promise.all(
      ps.map(
        (p, i) => db.sql`update social_players set label=${labels[i]!} where account=${p.account}`,
      ),
    )
    await Promise.all(
      tabs.map(async (p, i) => {
        await p.context().addCookies([
          {
            name: 'mutant_guest',
            value: ps[i]!.secret,
            url: host.origin,
            httpOnly: true,
            sameSite: 'Strict',
          },
        ])
        await p.addInitScript(() =>
          localStorage.setItem(
            'mutant.presentation.v1',
            JSON.stringify({ quality: 'low', controls: 'wasd' }),
          ),
        )
        await p.goto(host.origin)
        await p.getByRole('button', { name: 'Ranked Survival', exact: true }).click()
        await p.getByRole('button', { name: 'Find survival match' }).click()
      }),
    )
    const q = server.ranked!,
      agents = ps.slice(2)
    await Promise.all(
      agents.map((p) => {
        const v = q.probe(p.account, p.binding)
        return q.join(
          p.account,
          p.binding,
          'ranked-survival',
          v.region,
          v.challenge,
          performance.now(),
        )
      }),
    )
    await expect(page.getByRole('button', { name: 'Accept match' })).toBeVisible()
    const id = (await q.status(ps[0]!.account, ps[0]!.binding)).matchId!
    await Promise.all([
      ...agents.map((p) => q.accept(p.account, p.binding, id)),
      ...tabs.map((p) => p.getByRole('button', { name: 'Accept match' }).click()),
    ])
    await expect
      .poll(async () => (await q.status(agents[0]!.account, agents[0]!.binding)).phase)
      .toBe('reserved')
    const endpoint = link.origin.replace('http', 'ws')
    for (const p of agents) {
      const e = (await q.status(p.account, p.binding)).entry!
      peers.push(
        new ArenaPeer(
          await new Client(endpoint).joinById(e.id, {
            v: ARENA_PROTOCOL,
            mode: 'ranked-survival',
            matchVersion: MATCH_PROTOCOL,
            grant: e.grant,
            credential: await db.repo.ticket(p.account, p.secret),
          }),
        ),
      )
    }
    await Promise.all(
      tabs.map((p) => expect(p.getByLabel('Survival status')).toContainText('8 remaining')),
    )
    const target = isMobile ? 500 : 350
    link.setRtt(target)
    const player = (name: string) =>
      world.players.get(peers[0]!.match!.seats.find((s) => s.name === name)!.owner)!
    const hunter = player('Aurora'),
      observer = player('Moss'),
      center = world.size / 2
    expect(world.players.size).toBe(8)
    expect(peers[0]!.match!.seats.every((s) => !s.bot)).toBe(true)
    await expect(page.getByLabel('Current safe zone')).toBeVisible()
    await page.getByRole('button', { name: 'Split cell', exact: true }).click()
    await expect.poll(() => hunter.cells.size).toBe(2)
    world.setPlayerMass(hunter.id, 450)
    await page.getByRole('button', { name: 'Buy Energy Shield', exact: true }).click()
    await page.getByRole('button', { name: 'Use Energy Shield', exact: true }).click()
    await expect.poll(() => hunter.abilityReadyAt).toBeGreaterThan(0)
    const stock = hunter.toolCharges.dust
    await page.getByRole('button', { name: 'Reveal Dust', exact: true }).click()
    await expect.poll(() => hunter.toolCharges.dust).toBe(stock - 1)
    await expect(page.getByLabel('Survival status')).toContainText('Move toward the marked circle')
    const initial = await page.getByLabel('Current safe zone').getAttribute('r')
    await expect(page.getByLabel('Survival status')).toContainText('First arena contraction')
    await expect
      .poll(async () => Number(await page.getByLabel('Current safe zone').getAttribute('r')))
      .toBeLessThan(Number(initial))
    place(world, observer, 100, 100)
    const before = groupCenter(observer).mass
    await expect(watch.getByLabel('Survival status')).toContainText('Outside safe zone')
    await expect.poll(() => groupCenter(observer).mass).toBeLessThan(before - 0.5)
    if (isMobile) {
      const countdown = await page.getByLabel('Survival status').boundingBox()
      const diagnostics = await page.locator('.collision-toggle').boundingBox()
      expect(countdown).not.toBeNull()
      expect(diagnostics).not.toBeNull()
      expect(countdown!.x + countdown!.width).toBeLessThanOrEqual(diagnostics!.x)
    }
    await page.screenshot({ path: info.outputPath('survival-active.png') })
    await page.keyboard.press('F3')
    const diag = page.getByRole('complementary', { name: 'Network diagnostics' })
    const metric = (name: string) =>
      diag
        .locator('div')
        .filter({ has: page.getByText(name, { exact: true }) })
        .locator('dd')
    await expect
      .poll(async () => parseInt(await metric('WebSocket RTT').innerText()))
      .toBeGreaterThanOrEqual(target - 35)
    const rtt = await metric('WebSocket RTT').innerText(),
      fps = await metric('Client frames').innerText()
    const renderer = await page
      .locator('canvas[aria-label="Playable online specimen arena"]')
      .evaluate((el) => {
        const c = el as HTMLCanvasElement,
          gl = c.getContext('webgl2') ?? c.getContext('webgl')
        const ext = gl?.getExtension('WEBGL_debug_renderer_info')
        return gl ? String(gl.getParameter(ext?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)) : 'Canvas'
      })
    await page.keyboard.press('F3')
    // Install all encounters between host steps. Physics and placement still go through the ordinary full tick.
    place(world, hunter, center, center)
    const first = player('River'),
      second = player('Lake')
    place(world, first, center, center)
    place(world, second, center, center)
    world.setPlayerMass(observer.id, 1)
    await expect.poll(() => [observer, first, second].every((p) => p.diedAt !== null)).toBe(true)
    expect(observer.diedAt).toBe(first.diedAt)
    expect(second.diedAt).toBe(first.diedAt)
    await expect(watch.getByRole('heading', { name: 'Eliminated' })).toBeVisible()
    const feed = watch.getByLabel('Survival spectator feed')
    await expect(feed).toContainText('5 remaining')
    await expect(feed.locator('li')).toHaveCount(0)
    await expect.poll(() => peers[0]!.bodies.size).toBe(0)
    expect(peers[0]!.frame!.forms).toHaveLength(0)
    expect(peers[2]!.match?.spectatorRecap).toBeUndefined()
    peers[0]!.respawn()
    await expect(feed.locator('li')).toHaveCount(3, { timeout: 24000 })
    await expect(feed).toContainText('#6')
    expect(first.cells.size).toBe(0)
    await watch.screenshot({ path: info.outputPath('survival-spectator.png') })
    for (const p of world.players.values())
      if (p !== hunter && p.cells.size) place(world, p, center, center)
    await expect(page.getByRole('heading', { name: 'Victory' })).toBeVisible()
    await expect(watch.getByLabel('Match status')).toContainText('#6')
    expect(results[0]).toMatchObject({ reason: 'elimination', ratingEligible: true })
    expect(results[0]!.standings.map((s) => s.place)).toEqual([1, 2, 2, 2, 2, 6, 6, 6])
    await expect
      .poll(async () =>
        Number(
          (await db.sql`select count(*) n from competitive_history where match_id=${id}`)[0]!.n,
        ),
      )
      .toBe(8)
    await watch.screenshot({ path: info.outputPath('survival-results.png') })
    for (const p of tabs) {
      expect(await p.pageErrors()).toEqual([])
      expect(
        await p.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      ).toBeLessThanOrEqual(1)
    }
    console.info(
      'Survival browser verification',
      JSON.stringify({
        target,
        rtt,
        fps,
        renderer,
        clients: 8,
        chromiumClients: 2,
        hol: link.stats().holStalls,
        simTicks: ticks.length,
        tickP95: ticks.sort((a, b) => a - b)[Math.floor(ticks.length * 0.95)],
        places: results[0]!.standings.map((s) => s.place),
      }),
    )
  } finally {
    await ctx.close()
    await page.close()
    await Promise.allSettled(peers.map((p) => p.leave()))
    await site?.close()
    await link?.close()
    await server.multiplayer.gracefullyShutdown(false)
    await server.ranked?.close()
    await db.close()
  }
})
