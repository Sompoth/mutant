import { expect, test } from '@playwright/test'
import { worldEventRules } from '@mutant-io/game-config'
import { Arena, type Food } from '@mutant-io/simulation'
import { createGameServer } from '../../apps/server/src/server.js'
import { ArenaPeer } from '../../apps/server/test/peer.js'
import { openArenaSite } from './arena-site.js'

for (const kind of ['golden-rain', 'black-hole'] as const) {
  test(
    'plays ' + kind + ' with an independent guest and reconciles the personal summary',
    async ({ page, isMobile }, info) => {
      test.setTimeout(60000)
      const a = new Arena(92, 0),
        game = createGameServer({
          handleSignals: false,
          arena: {
            createWorld: () => a,
            populationTarget: 0,
            protectionSeconds: 0,
            eventTools: true,
          },
        })
      await game.multiplayer.listen(0, '127.0.0.1')
      const address = game.httpServer.address()
      if (!address || typeof address === 'string') throw Error('Expected listener')
      const endpoint = '127.0.0.1:' + address.port
      const { site, origin } = await openArenaSite('http://' + endpoint)
      let observer: ArenaPeer | undefined
      try {
        await page.goto(origin)
        await page.getByRole('button', { name: 'Play online' }).click()
        await expect(
          page.locator('canvas[aria-label="Playable online specimen arena"]'),
        ).toBeVisible()
        await expect(page.getByLabel('Owned cells')).toHaveText('1')
        observer = await ArenaPeer.join(
          'ws://' + endpoint,
          'Witness',
          (await page.getByLabel('Room ID').textContent())!,
        )
        const guest = observer
        await expect.poll(() => guest.frame?.self.id).toBeTruthy()
        const owner = [...a.players.values()].find((p) => p.id !== guest.frame!.self.id)!,
          c = [...owner.cells][0]!,
          other = [...a.players.get(guest.frame!.self.id)!.cells][0]!
        if (!isMobile) await page.getByLabel('Steering mode').selectOption('wasd')
        const name = worldEventRules[kind].name
        await page.getByText('Event tools', { exact: true }).click()
        await page.getByRole('button', { name: 'Trigger ' + name }).click()
        const banner = page.getByRole('complementary', { name: 'World event' })
        await expect(banner).toContainText(name)
        await expect(banner).toContainText('Incoming')
        await expect(page.getByLabel('Time until event')).toHaveText(/\d+s/)
        await expect(page.getByLabel(name + ' region')).toHaveCount(1)
        await page.getByRole('button', { name: 'Inspect event' }).click()
        await expect(page.locator('.event-tools p')).toContainText('Event announced')
        await page.getByText('Event tools', { exact: true }).click()
        await expect.poll(() => guest.frame?.worldEvent.phase).toBe('announced')
        // Advance only the host's clock through the warning. Play and membership use the real room.
        const due = a.worldEvents.state.until
        while (a.tick < due) a.step()
        await expect(banner).toContainText('Active')
        await expect(page.getByLabel('Minimap event countdown')).toHaveText(/\d+s/)
        const center = a.worldEvents.state.center!
        if (kind === 'golden-rain') {
          const fieldTick = a.tick + 300
          while (a.tick < fieldTick) a.step()
          const food = [...a.entities.values()].find(
            (f): f is Food => f.kind === 'food' && f.eventId !== undefined,
          )!
          c.x = food.x
          c.y = food.y
          a.index.update(c)
          await expect
            .poll(() => a.worldEvents.report(owner.id)?.goldCollected ?? 0)
            .toBeGreaterThan(0)
          await expect.poll(() => guest.bodies.has(food.id)).toBe(false)
        } else {
          a.setPlayerMass(other.owner, 510)
          other.x = center.x + 160
          other.y = center.y
          a.index.update(other)
          c.x = center.x
          c.y = center.y
          a.index.update(c)
          a.setPlayerMass(owner.id, 510)
          await page.getByRole('button', { name: 'Evolve into Phantom' }).click()
          await page.getByRole('button', { name: 'Use Phase Shift' }).click()
          await expect
            .poll(() => guest.frame?.distortion && !guest.bodies.has(c.id), {
              intervals: [40, 80, 100],
            })
            .toBe(true)
          await expect
            .poll(() => a.worldEvents.report(owner.id)?.massDrained ?? 0)
            .toBeGreaterThan(0)
        }
        await page.screenshot({ path: info.outputPath(kind + '-active.png') })
        await page.getByText('Event tools', { exact: true }).click()
        await page.getByRole('button', { name: 'Cancel event' }).click()
        await expect(banner).toContainText('Cancelled')
        await expect(banner).toContainText(
          kind === 'golden-rain' ? /collected · \+\d+ mass/ : /exposed · [\d.]+ mass lost/,
        )
        await expect(page.getByLabel(name + ' region')).toHaveCount(0)
        await expect.poll(() => guest.frame?.worldEvent.phase).toBe('completed')
        expect(await page.pageErrors()).toEqual([])
      } finally {
        await observer?.leave()
        await page.close()
        await game.multiplayer.gracefullyShutdown(false)
        await site.close()
      }
    },
  )
}
