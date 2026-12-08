import { expect, test } from '@playwright/test'
import { gameModes, worldEventKinds, worldEventRules } from '@mutant-io/game-config'
import { Arena, type Food } from '@mutant-io/simulation'
import { createGameServer } from '../../apps/server/src/server.js'
import { ArenaPeer } from '../../apps/server/test/peer.js'
import { orderedLink } from '../performance/ordered-link.js'
import { openArenaSite } from './arena-site.js'

for (const kind of worldEventKinds) {
  test(
    'plays ' + kind + ' with an independent guest and reconciles the personal summary',
    async ({ page, isMobile }, info) => {
      test.setTimeout(60000)
      // Mass-bought packs, so the guest can cast without an account. See arena-packs.test.ts.
      const a = new Arena(92, 0, undefined, { ...gameModes.endless, packCurrency: 'mass' }),
        game = createGameServer({
          handleSignals: false,
          arena: {
            packCurrency: 'mass',
            createWorld: () => a,
            populationTarget: 0,
            protectionSeconds: 0,
            eventTools: true,
          },
        })
      await game.multiplayer.listen(0, '127.0.0.1')
      const address = game.httpServer.address()
      if (!address || typeof address === 'string') throw Error('Expected listener')
      const link =
        kind === 'portals' || kind === 'world-boss' ? await orderedLink(address.port) : undefined
      const target = link?.origin ?? 'http://127.0.0.1:' + address.port
      const endpoint = new URL(target).host
      const { site, origin } = await openArenaSite(target)
      let observer: ArenaPeer | undefined
      try {
        await page.goto(origin)
        await page.getByRole('button', { name: 'Quick Play' }).click()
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
        link?.setRtt(isMobile ? 200 : 100)
        if (!isMobile) await page.getByLabel('Steering mode').selectOption('wasd')
        const name = worldEventRules[kind].name
        await page.getByText('Event tools', { exact: true }).click()
        await page.getByRole('button', { name: 'Trigger ' + name }).click()
        const banner = page.getByRole('complementary', { name: 'World event' })
        await expect(banner).toContainText(name)
        await expect(banner).toContainText('Incoming')
        await expect.poll(() => guest.frame?.worldEvent.phase).toBe('announced')
        await expect(page.getByLabel('Time until event')).toHaveText(/\d+s/)
        await expect(page.getByLabel(name + ' region')).toHaveCount(1)
        await page.getByRole('button', { name: 'Inspect event' }).click()
        await expect(page.locator('.event-tools p')).toContainText(/Event announced|Event active/)
        await page.getByText('Event tools', { exact: true }).click()
        // Advance only the host's clock through the warning. Play and membership use the real room.
        const due = a.worldEvents.state.until
        if (a.worldEvents.state.phase === 'announced') while (a.tick < due) a.step()
        await expect(banner).toContainText('Active')
        await expect(page.getByLabel('Minimap event countdown')).toHaveText(/\d+s/)
        const center = a.worldEvents.state.center!
        if (kind === 'golden-rain' || kind === 'treasure-zone') {
          const fieldTick = a.tick + (kind === 'golden-rain' ? 300 : 0)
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
        } else if (kind === 'black-hole') {
          a.setPlayerMass(other.owner, 510)
          other.x = center.x + 160
          other.y = center.y
          a.index.update(other)
          c.x = center.x
          c.y = center.y
          a.index.update(c)
          a.setPlayerMass(owner.id, 510)
          await page.getByRole('button', { name: 'Use Stealth' }).click()
          await expect
            .poll(() => guest.frame?.distortion && !guest.bodies.has(c.id), {
              intervals: [40, 80, 100],
            })
            .toBe(true)
          await expect
            .poll(() => a.worldEvents.report(owner.id)?.massDrained ?? 0)
            .toBeGreaterThan(0)
        }
        if (kind === 'world-boss') {
          c.x = center.x
          c.y = center.y
          a.index.update(c)
          await page.getByRole('button', { name: 'Eject mass' }).click()
          await expect.poll(() => a.worldEvents.report(owner.id)?.points).toBe(1)
          await expect(banner).toContainText('11/12 HP')
        } else if (kind === 'portals') {
          if (!a.worldEvents.report(owner.id)?.points) {
            Object.assign(c, center)
            a.index.update(c)
          }
          await expect.poll(() => a.worldEvents.report(owner.id)?.points).toBe(1)
          await expect(banner).toContainText('either gate')
        } else if (kind === 'king-arena') {
          other.x = center.x + 900
          other.y = center.y
          a.index.update(other)
          Object.assign(c, center)
          a.index.update(c)
          await expect.poll(() => a.worldEvents.report(owner.id)?.points ?? 0).toBeGreaterThan(0)
          await expect(banner).toContainText('Hold the circle')
        }
        await page.screenshot({ path: info.outputPath(kind + '-active.png') })
        if (kind === 'king-arena') {
          const limit = a.tick + 300
          while (a.worldEvents.state.phase !== 'completed' && a.tick < limit) a.step()
          await expect(banner).toContainText('Objective secured')
        } else {
          await page.getByText('Event tools', { exact: true }).click()
          await page.getByRole('button', { name: 'Cancel event' }).click()
          await expect(banner).toContainText('Cancelled')
        }
        await expect(banner).toContainText(
          kind === 'golden-rain'
            ? /collected · \+\d+ mass/
            : kind === 'black-hole'
              ? /exposed · [\d.]+ mass lost/
              : /points/,
        )
        await expect(page.getByLabel(name + ' region')).toHaveCount(0)
        await expect.poll(() => guest.frame?.worldEvent.phase).toBe('completed')
        expect(await page.pageErrors()).toEqual([])
      } finally {
        link?.setRtt(0)
        await observer?.leave()
        await page.close()
        await game.multiplayer.gracefullyShutdown(false)
        await site.close()
        await link?.close()
      }
    },
  )
}
