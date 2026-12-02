import { expect, test } from '@playwright/test'
import { speciesChoices, speciesRules, mutationParents } from '@mutant-io/game-config'
import { Arena, groupCenter } from '@mutant-io/simulation'
import { createGameServer } from '../../apps/server/src/server.js'
import { ArenaPeer } from '../../apps/server/test/peer.js'
import { openArenaSite } from './arena-site.js'

for (const species of speciesChoices)
  test('plays ' + species + ' against an independent guest', async ({ page, isMobile }, info) => {
    test.setTimeout(50000)
    const world = new Arena(1701, 0)
    const game = createGameServer({
      handleSignals: false,
      arena: { createWorld: () => world, populationTarget: 0, protectionSeconds: 0 },
    })
    await game.multiplayer.listen(0, '127.0.0.1')
    const addr = game.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('Missing test listener')
    const endpoint = '127.0.0.1:' + addr.port
    const { site, origin } = await openArenaSite('http://' + endpoint)
    let observer: ArenaPeer | undefined
    try {
      await page.goto(origin)
      await page.getByLabel('Guest name').fill('Player')
      await page.getByRole('button', { name: 'Quick Play' }).click()
      await expect(page.getByLabel('Owned cells')).toHaveText('1')
      await expect(
        page.locator('canvas[aria-label="Playable online specimen arena"]'),
      ).toBeVisible()
      const room = (await page.getByLabel('Room ID').textContent())!
      observer = await ArenaPeer.join('ws://' + endpoint, 'Observer', room)
      const peer = observer
      await expect.poll(() => peer.frame?.self.id).toBeTruthy()
      const player = [...world.players.values()].find((p) => p.id !== peer.frame!.self.id)!,
        rival = world.players.get(peer.frame!.self.id)!
      const c = [...player.cells][0]!,
        r = [...rival.cells][0]!
      // The host arranges a near-threshold encounter. Selection and abilities use normal guest inputs.
      world.setPlayerMass(player.id, speciesRules[species].unlockMass - 1)
      world.setPlayerMass(rival.id, 300)
      r.x = c.x
      r.y = c.y + 200
      world.index.update(r)
      world.addFood(c)
      world.addFood(c)
      const choice = page.getByRole('region', { name: 'Ability shop' })
      await expect(choice).toBeVisible()
      if (species === 'predator') {
        const field = page.locator('canvas[aria-label="Playable online specimen arena"]')
        if (isMobile) {
          const [panel, viewport] = await Promise.all([choice.boundingBox(), field.boundingBox()])
          expect(panel!.y + panel!.height).toBeLessThan(viewport!.y + viewport!.height / 2 - 16)
        }
        const choiceTick = world.tick
        await page.screenshot({ path: info.outputPath('choose-evolution.png') })
        await expect.poll(() => world.tick).toBeGreaterThan(choiceTick)
        expect(
          await page.evaluate(
            () =>
              document.documentElement.scrollWidth === innerWidth &&
              document.documentElement.scrollHeight === innerHeight,
          ),
        ).toBe(true)
      }
      const rule = speciesRules[species]
      const parent = mutationParents[species]?.[0]
      if (parent) {
        await choice
          .getByRole('button', { name: 'Buy ' + speciesRules[parent].ability.name })
          .click()
        await expect.poll(() => player.species).toBe(parent)
        await page.getByRole('button', { name: 'Ability shop', exact: true }).click()
        await choice.getByRole('button', { name: 'Mutation tree', exact: true }).click()
        await expect(choice).toContainText(rule.name)
        const guide = choice.getByText('Traits and counterplay', { exact: true })
        await guide.click()
        const trait = choice.locator('.mutation-reference li').filter({ hasText: rule.name })
        await expect(trait).toBeVisible()
        await expect(trait).toContainText(rule.description)
        await expect(trait).toContainText(rule.ability.cooldown + 's cooldown')
        await guide.click()
        await page.screenshot({ path: info.outputPath(species + '-tree.png') })
      }
      await choice.getByRole('button', { name: 'Buy ' + rule.ability.name }).click()
      await expect(choice).toHaveCount(0)
      const control = page.getByRole('button', { name: 'Use ' + rule.ability.name }),
        status = page.locator('#ability-status')
      await expect(status).toHaveText('Ready')
      await expect
        .poll(() => peer.frame?.forms.find((f) => f.id === player.id)?.species)
        .toBe(species)
      const start = groupCenter(player),
        peerStart = peer.events.length
      if (isMobile) await control.tap()
      else await page.keyboard.press('q')
      await expect.poll(() => player.abilityReadyAt).toBeGreaterThan(0)
      if (rule.ability.effect === 'phase') {
        await expect.poll(() => peer.frame?.distortion && !peer.bodies.has(c.id)).toBe(true)
        await expect(status).toContainText('Active')
        await page.screenshot({ path: info.outputPath('phase-owner.png') })
        await page.getByRole('button', { name: 'Eject mass' }).click()
        await expect.poll(() => peer.bodies.has(c.id)).toBe(true)
        expect(
          peer.events
            .slice(peerStart)
            .some((e) => e.kind === 'ability-start' && e.owner === player.id),
        ).toBe(false)
      } else {
        await expect
          .poll(() =>
            peer.events
              .slice(peerStart)
              .some((e) => e.kind === 'ability-start' && e.owner === player.id),
          )
          .toBe(true)
        if (rule.ability.effect === 'dash') {
          await expect.poll(() => Math.hypot(c.x - start.x, c.y - start.y)).toBeGreaterThan(130)
          expect(world.massFlow.abilitySpent).toBe(
            rule.ability.cost + (parent ? speciesRules[parent].ability.cost : 0),
          )
        } else {
          await expect(status).toContainText('Active')
          await expect
            .poll(() => peer.frame?.forms.find((f) => f.id === player.id)?.abilityUntil ?? 0)
            .toBeGreaterThan(world.tick)
          // A larger opponent overlaps the protected Titan, then separates before expiry.
          world.setPlayerMass(rival.id, 600)
          r.x = c.x
          r.y = c.y
          world.index.update(r)
          const first = world.tick
          await expect.poll(() => world.tick).toBeGreaterThan(first + 2)
          expect(player.cells.size).toBe(1)
          if (species === 'spiky') expect(rival.cells.size).toBe(2)
          for (const piece of rival.cells) {
            piece.y = c.y + 240
            world.index.update(piece)
          }
        }
        await page.screenshot({ path: info.outputPath(species + '-arena.png') })
      }
      await expect(status).toContainText('Cooldown')
      if (isMobile) await control.tap()
      else await page.keyboard.press('q')
      await expect(page.locator('.field-notification')).toHaveText(/cooling down/)
      if (species === 'predator') {
        const remaining = player.charges.predator!
        const readyAt = player.abilityReadyAt
        await page.getByRole('button', { name: 'Ability shop', exact: true }).click()
        await choice.getByRole('button', { name: 'Refill Rapid Dash' }).click()
        await expect.poll(() => player.charges.predator).toBe(remaining + rule.ability.charges)
        await expect(choice).toBeVisible()
        expect(player.abilityReadyAt).toBe(readyAt)
        expect(world.massFlow.abilitySpent).toBe(rule.ability.cost * 2)
      }
      expect(await page.pageErrors()).toEqual([])
    } finally {
      await observer?.leave()
      await page.close()
      await game.multiplayer.gracefullyShutdown(false)
      await site.close()
    }
  })

test('uses the same life choice and ability controls in the offline practice arena', async ({
  page,
  isMobile,
}) => {
  await page.route('**/health', (route) => route.fulfill({ status: 503, body: 'Offline' }))
  await page.goto('/')
  await page.getByRole('button', { name: 'Play sandbox' }).click()
  await expect(page.locator('canvas[aria-label="Playable local specimen arena"]')).toBeVisible()
  const tools = page.locator('.sandbox-tools summary'),
    mass = page.getByRole('spinbutton', { name: 'Player mass' })
  await tools.click()
  await mass.fill('300')
  await mass.press('Enter')
  const choice = page.getByRole('region', { name: 'Ability shop' })
  await expect(choice).toBeVisible()
  await choice.getByRole('heading').click()
  await expect(choice).toBeVisible()
  if (isMobile) await tools.tap()
  else await tools.click()
  await expect(choice).toHaveCount(0)
  const reopen = page.getByRole('button', { name: 'Ability shop', exact: true })
  await reopen.click()
  await page.keyboard.press('Escape')
  await expect(choice).toHaveCount(0)
  await reopen.click()
  await choice.getByRole('button', { name: 'Buy Energy Shield' }).click()
  const shield = page.getByRole('button', { name: 'Use Energy Shield' })
  await expect(shield).toBeVisible()
  await reopen.click()
  await choice.getByRole('button', { name: 'Refill Energy Shield' }).click()
  await expect(page.locator('#ability-charges')).toContainText('4 uses')
  await choice.getByRole('button', { name: 'Close ability choices' }).click()
  await tools.click()
  await mass.fill('35')
  await mass.press('Enter')
  await mass.press('q')
  await expect(page.locator('#ability-status')).toHaveText('Ready')
  await tools.click()
  await shield.click()
  await expect(page.locator('#ability-status')).toHaveText(/Active/)
  const change = page.getByRole('button', { name: 'Ability shop', exact: true })
  await change.click()
  const menu = page.getByRole('region', { name: 'Ability shop' })
  await expect(menu.getByRole('button', { name: 'Buy Stealth' })).toBeDisabled()
  await expect(menu).toContainText('Requires 500 peak mass')
  await expect(menu.getByRole('button', { name: 'Buy Rapid Dash' })).toBeEnabled()
  await menu.getByRole('button', { name: 'Buy Rapid Dash' }).click()
  await expect(page.getByRole('button', { name: 'Use Rapid Dash' })).toBeVisible()
  await expect(page.locator('#ability-status')).toContainText('Cooldown')
  await page.keyboard.press('e')
  await expect(shield).toBeVisible()
  if (!isMobile) {
    await page.getByLabel('Steering mode').selectOption('wasd')
    await page.keyboard.press('e')
  } else await page.getByRole('button', { name: 'Cycle purchased ability' }).tap()
  const pellets = page.getByLabel('Ejected pellets', { exact: true })
  await expect(page.getByRole('button', { name: 'Use Rapid Dash' })).toBeVisible()
  await tools.click()
  await expect(pellets).toHaveText('0')
  await page.getByRole('button', { name: 'Reset arena' }).click()
  await expect(shield).toHaveCount(0)
  await expect(choice).toHaveCount(0)
  await expect(page.locator('.arena-objective')).toHaveText('Protoform · Single cell')
  await mass.fill('300')
  await mass.press('Enter')
  await tools.click()
  await reopen.click()
  await choice.getByRole('button', { name: 'Buy Rapid Dash' }).click()
  await tools.click()
  await mass.fill('15')
  await mass.press('Enter')
  await tools.click()
  await expect(page.locator('#ability-status')).toHaveText('Ready')
  await page.getByRole('button', { name: 'Use Rapid Dash' }).click()
  await expect(page.locator('#ability-status')).toContainText(/Active|Cooldown/)
  expect(await page.pageErrors()).toEqual([])
})
