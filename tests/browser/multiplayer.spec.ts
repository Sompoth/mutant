import { test, expect, type Page } from '@playwright/test'
import type { Duplex } from 'node:stream'
import type { ViteDevServer } from 'vite'
import { openArenaSite } from './arena-site.js'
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
    await page.keyboard.press('F3')
    const diagnostics = page.getByRole('complementary', { name: 'Network diagnostics' })
    await expect(diagnostics).toBeVisible()
    await expect(
      diagnostics.locator('div').filter({ has: page.getByText('WebSocket RTT', { exact: true }) }),
    ).toContainText(/\d+ ms/)
    await expect(diagnostics).toContainText('Buffer underruns')
    await expect(
      diagnostics
        .locator('div')
        .filter({ has: page.getByText('Snapshot payload', { exact: true }) }),
    ).toContainText(/\d+ B/)
    await page.keyboard.press('F3')
    await expect(diagnostics).toHaveCount(0)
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
