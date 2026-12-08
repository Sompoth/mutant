import { test, expect, type Page } from '@playwright/test'
import type { Duplex } from 'node:stream'
import type { ViteDevServer } from 'vite'
import { openArenaSite } from './arena-site.js'
import { ArenaPeer } from '../../apps/server/test/peer.js'
import { createGameServer } from '../../apps/server/src/server.js'
import { Arena, groupCenter } from '@mutant-io/simulation'
import { arenaConfig } from '@mutant-io/game-config'

// Only this test host owns the seeded layout. Both browsers run the normal guest client.
test('two guests share food, movement, division, recombination, consumption, respawn and reconnect', async ({
  page,
  browser,
}, info) => {
  test.setTimeout(100_000)
  const world = new Arena(39, 0)
  let game = createGameServer({
    handleSignals: false,
    arena: { createWorld: () => world, graceSeconds: 3, populationTarget: 0 },
  })
  let site: ViteDevServer | undefined
  const other = await browser.newContext({ viewport: page.viewportSize()! })
  const spectator = await other.newPage()
  const errors: string[] = []
  for (const tab of [page, spectator]) tab.on('pageerror', (e) => errors.push(e.message))
  const connections: Duplex[] = []
  game.httpServer.on('upgrade', (_request, socket) => connections.push(socket))
  const out = (tab: Page, label: string) => tab.locator('output[aria-label="' + label + '"]')
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const address = game.httpServer.address()
    if (!address || typeof address === 'string') throw new Error('Missing arena listener')
    const target = 'http://127.0.0.1:' + address.port
    const host = await openArenaSite(target)
    site = host.site
    const origin = host.origin
    async function enter(tab: Page, name: string) {
      await tab.goto(origin)
      await tab.getByLabel('Guest name').fill(name)
      if (tab === spectator) {
        await tab.getByRole('button', { name: 'Public rooms' }).click()
        const browser = tab.getByRole('dialog', { name: 'Public rooms' })
        await expect(browser).toContainText('1/50 humans · 0 AI')
        await browser.getByRole('button', { name: 'Join', exact: true }).click()
      } else await tab.getByRole('button', { name: 'Quick Play' }).click()
      await expect(out(tab, 'Owned cells')).toHaveText('1', { timeout: 15000 })
      await expect
        .poll(async () => Number(await out(tab, 'Player mass').textContent()))
        .toBeGreaterThan(35)
    }
    await enter(page, 'Aster')
    await enter(spectator, 'Lumen')
    const roomId = await out(page, 'Room ID').textContent()
    expect(roomId).toBeTruthy()
    await expect(out(spectator, 'Room ID')).toHaveText(roomId!)
    await expect(out(page, 'Connected players')).toHaveText('2')
    await page.keyboard.press('Shift+F3')
    const diagnostics = page.getByRole('complementary', { name: 'Network diagnostics' })
    await expect(diagnostics).toBeVisible()
    await expect(
      diagnostics.locator('div').filter({ has: page.getByText('WebSocket RTT', { exact: true }) }),
    ).toContainText(/\d+ ms/)
    await expect(diagnostics).toContainText('Buffer underruns')
    const visible = diagnostics
      .locator('div')
      .filter({ has: page.getByText('Visible entities', { exact: true }) })
      .locator('dd')
    const [anchor, nearby] = [...world.players.values()].map((player) => [...player.cells][0]!)
    nearby!.x = nearby!.previousX = anchor!.x
    nearby!.y = nearby!.previousY = anchor!.y + 100
    world.index.update(nearby!)
    await expect(visible).toHaveText('2')
    world.addFood({ x: anchor!.x - 110, y: anchor!.y + 30 })
    world.addFood({ x: 5, y: 5 })
    await expect(visible).toHaveText('3')
    await expect(spectator.getByRole('complementary', { name: 'Network diagnostics' })).toHaveCount(
      0,
    )
    await expect(
      diagnostics
        .locator('div')
        .filter({ has: page.getByText('Snapshot payload', { exact: true }) }),
    ).toContainText(/\d+ B/)
    await page.keyboard.press('Shift+F3')
    await expect(diagnostics).toHaveCount(0)
    // F1 sends the first reaction of the current pack; the visible neighbour receives it.
    const bar = page.getByRole('navigation', { name: 'Emoji reactions' })
    // Touch layouts start with the bar collapsed behind one button.
    const reveal = bar.getByRole('button', { name: 'Show emoji reactions' })
    if (await reveal.isVisible()) await reveal.click()
    await expect(bar.getByRole('button', { name: 'Happy' })).toHaveAttribute(
      'aria-keyshortcuts',
      'F1',
    )
    await page.keyboard.press('F1')
    await expect(page.getByRole('list', { name: 'Reactions' })).toContainText('You: Happy')
    await expect(spectator.getByRole('list', { name: 'Reactions' })).toContainText('Aster: Happy')
    // Backquote switches to the team pack, whose F2 asks for pellets.
    await page.keyboard.press('Backquote')
    await expect(bar.getByRole('button', { name: 'Feed me pellets' })).toHaveAttribute(
      'aria-keyshortcuts',
      'F2',
    )
    const contact = spectator.locator('svg circle[aria-label="Aster"]')
    const neighbour = page.locator('svg circle[aria-label="Lumen"]')
    await expect(contact).toHaveText(/1 cell · \d+ mass/)
    const startX = Number(await contact.getAttribute('cx'))
    const [aster, lumen] = [...world.players.values()]
    const c = [...aster!.cells][0]!
    for (let i = 0; i < 8; i++) world.addFood({ x: c.x + 65 + i * 6, y: c.y })
    await page.keyboard.down('ArrowRight')
    await expect(out(page, 'Food eaten')).toHaveText('8')
    await page.keyboard.up('ArrowRight')
    await expect(contact).toHaveText(/1 cell · \d+ mass/)
    const contactMass = async () => Number((await contact.textContent())?.match(/(\d+) mass/)?.[1])
    await expect.poll(contactMass).toBeGreaterThan(48)
    await expect.poll(async () => Number(await contact.getAttribute('cx'))).toBeGreaterThan(startX)
    await page.keyboard.press('Space')
    await expect(out(page, 'Owned cells')).toHaveText('2')
    await expect(contact).toHaveText(/2 cells · \d+ mass/)
    await expect
      .poll(async () =>
        Math.abs((await contactMass()) - Number(await out(page, 'Player mass').textContent())),
      )
      .toBeLessThanOrEqual(1)
    await page.screenshot({ path: info.outputPath('public-arena.png') })
    await expect(out(page, 'Owned cells')).toHaveText('1', { timeout: 22000 })
    await expect(contact).toHaveText(/1 cell · \d+ mass/)
    // Place the opponent on the approach lane. Only ordinary steering can resolve the collision.
    const victim = [...lumen!.cells][0]!
    victim.x = victim.previousX = c.x + 130
    victim.y = victim.previousY = c.y
    world.index.update(victim)
    const preKillMass = groupCenter(aster!).mass + victim.mass
    await page.keyboard.down('ArrowRight')
    const death = spectator.getByRole('dialog', { name: 'Specimen absorbed' })
    await expect(death).toBeVisible()
    await page.keyboard.up('ArrowRight')
    await expect
      .poll(async () =>
        Math.abs(Number(await out(page, 'Player mass').textContent()) - preKillMass),
      )
      .toBeLessThan(2)
    expect(aster!.cellsEaten).toBe(1)
    await expect(neighbour).toHaveCount(0)
    await expect(death).toContainText('Best rank')
    await expect(death).toContainText('Opponents consumed')
    await expect(death.getByRole('button', { name: 'Play again' })).toBeFocused()
    await death.getByRole('button', { name: 'Play again' }).click()
    await expect(death).toHaveCount(0)
    await expect(out(spectator, 'Owned cells')).toHaveText('1')
    const rebirth = groupCenter(lumen!)
    expect(Math.hypot(rebirth.x - victim.x, rebirth.y - victim.y)).toBeGreaterThanOrEqual(
      arenaConfig.respawnMinDistance,
    )
    await expect(neighbour).toHaveCount(0)
    await expect(out(spectator, 'Room ID')).toHaveText(roomId!)
    const reborn = [...lumen!.cells][0]!.id
    expect(connections).toHaveLength(2)
    connections[1]!.destroy()
    await expect.poll(() => connections.length, { timeout: 7000 }).toBe(3)
    await expect(out(spectator, 'Connected players')).toHaveText('2')
    await spectator.getByRole('button', { name: 'Split cell' }).click()
    await expect(out(spectator, 'Owned cells')).toHaveText('2')
    await expect(neighbour).toHaveCount(0)
    expect(world.entities.has(reborn)).toBe(true)
    await spectator.getByRole('button', { name: 'Leave arena' }).click()
    await expect(out(page, 'Connected players')).toHaveText('1')
    await expect(neighbour).toHaveCount(0)
    await game.multiplayer.gracefullyShutdown(false)
    game = createGameServer({
      handleSignals: false,
      arena: { createWorld: () => new Arena(41, 0), populationTarget: 0 },
    })
    await game.multiplayer.listen(address.port, '127.0.0.1')
    await expect(page.getByRole('heading', { name: 'Room unavailable' })).toBeVisible({
      timeout: 12000,
    })
    await page.getByRole('button', { name: 'Join new arena' }).click()
    await expect(out(page, 'Player mass')).toHaveText('40')
    await expect(out(page, 'Room ID')).not.toHaveText(roomId!)
    await expect(out(page, 'Connected players')).toHaveText('1')
    expect(errors).toEqual([])
  } finally {
    await other.close()
    await page.close()
    await game.multiplayer.gracefullyShutdown(false)
    await site?.close()
  }
})

test('split cells fire toward the desktop cursor or the touch heading on the ordinary socket', async ({
  page,
  isMobile,
}) => {
  test.setTimeout(45000)
  const arena = new Arena(913, 0, 'off')
  const game = createGameServer({
    handleSignals: false,
    arena: { createWorld: () => arena, populationTarget: 0, protectionSeconds: 0 },
  })
  let site: ViteDevServer | undefined
  let observer: ArenaPeer | undefined
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const addr = game.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('Missing test listener')
    const host = await openArenaSite('http://127.0.0.1:' + addr.port)
    site = host.site
    if (!isMobile)
      await page.addInitScript(() =>
        localStorage.setItem('mutant.presentation.v1', JSON.stringify({ controls: 'wasd' })),
      )
    await page.goto(host.origin)
    const play = page.getByRole('button', { name: 'Quick Play' })
    if (isMobile) await play.tap()
    else await play.click()
    const owned = page.getByLabel('Owned cells')
    await expect(owned).toHaveText('1')
    const room = await page.getByLabel('Room ID').textContent(),
      player = [...arena.players.values()][0]!
    observer = await ArenaPeer.join('ws://127.0.0.1:' + addr.port, 'Observer', room!)
    arena.setPlayerMass(player.id, 100)
    await expect
      .poll(async () => Number(await page.getByLabel('Player mass').textContent()))
      .toBeGreaterThan(95)
    if (isMobile) await page.getByRole('button', { name: 'Split cell' }).tap()
    else await page.keyboard.press('Space')
    await expect(owned).toHaveText('2')
    await expect.poll(() => player.cells.size).toBe(2)
    const cells = [...player.cells].sort((a, b) => a.id - b.id)
    const origin = { x: 6000, y: 6000 }
    const witness = [...arena.players.values()]
      .find((p) => p.id !== player.id)!
      .cells.values()
      .next().value!
    witness.x = witness.previousX = origin.x
    witness.y = witness.previousY = origin.y + 500
    arena.index.update(witness)
    for (const [i, c] of cells.entries()) {
      c.x = c.previousX = origin.x + (i ? 140 : -140)
      c.y = c.previousY = origin.y
      c.vx = c.vy = c.impulseX = c.impulseY = 0
      arena.index.update(c)
    }
    await expect
      .poll(() => cells.every((c) => Math.abs((observer!.bodies.get(c.id)?.x ?? 0) - c.x) < 5))
      .toBe(true)
    if (isMobile) await page.getByRole('button', { name: 'Eject mass' }).tap()
    else {
      const { width, height } = page.viewportSize()!
      await page.keyboard.down('d')
      await page.mouse.move(width / 2, height * 0.37)
      // Left click ejects; the held movement key keeps keyboard steering.
      await page.mouse.down()
      await page.mouse.up()
      await page.keyboard.up('d')
    }
    const shots = () =>
      observer!.events
        .filter((e) => e.kind === 'eject' && e.owner === player.id)
        .sort((a, b) => a.x - b.x)
    await expect.poll(() => shots().length).toBe(2)
    const rays = shots().map((e) => ({ x: e.fromX - e.x, y: e.fromY - e.y }))
    if (isMobile) {
      expect(rays[0]!.x * rays[1]!.y - rays[0]!.y * rays[1]!.x).toBeCloseTo(0, 4)
      expect(rays[0]!.x * rays[1]!.x + rays[0]!.y * rays[1]!.y).toBeGreaterThan(0)
    } else {
      expect(rays[0]!.x).toBeGreaterThan(0)
      expect(rays[1]!.x).toBeLessThan(0)
      expect(rays.every((r) => r.y < 0)).toBe(true)
    }
    for (const e of shots()) expect(observer.bodies.get(e.sourceId!)?.kind).toBe('pellet')
    expect(await page.pageErrors()).toEqual([])
  } finally {
    await observer?.leave()
    await page.close()
    await game.multiplayer.gracefullyShutdown(false)
    await site?.close()
  }
})
