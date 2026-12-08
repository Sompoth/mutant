import { expect, test } from '@playwright/test'
import { abilityKeys, gameModes, speciesChoices, speciesRules } from '@mutant-io/game-config'
import { Arena, groupCenter } from '@mutant-io/simulation'
import { createGameServer } from '../../apps/server/src/server.js'
import { ArenaPeer } from '../../apps/server/test/peer.js'
import { openArenaSite } from './arena-site.js'

for (const species of speciesChoices)
  test('plays ' + species + ' against an independent guest', async ({ page, isMobile }, info) => {
    test.setTimeout(50000)
    // Mass-bought packs, as operators may configure. Crystal packs are covered in arena-packs.test.ts.
    const world = new Arena(1701, 0, undefined, { ...gameModes.endless, packCurrency: 'mass' })
    const game = createGameServer({
      handleSignals: false,
      arena: {
        createWorld: () => world,
        populationTarget: 0,
        protectionSeconds: 0,
        packCurrency: 'mass',
      },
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
      // The host arranges an encounter. The ability bar and its key are ordinary guest inputs.
      world.setPlayerMass(player.id, speciesRules[species].unlockMass + 40)
      world.setPlayerMass(rival.id, 300)
      r.x = c.x
      r.y = c.y + 200
      world.index.update(r)
      const bar = page.getByRole('group', { name: 'Abilities' })
      await expect(bar.getByRole('button')).toHaveCount(4)
      await expect(page.getByRole('button', { name: 'Ability shop' })).toHaveCount(0)
      await expect(page.getByText('Mutation tree')).toHaveCount(0)
      const rule = speciesRules[species]
      const control = bar.getByRole('button', { name: 'Use ' + rule.ability.name }),
        status = control.locator('small')
      await expect(control.locator('kbd')).toHaveText(abilityKeys[species])
      await expect(status).toHaveText(rule.ability.cost + ' mass')
      if (species === 'predator') {
        await page.screenshot({ path: info.outputPath('ability-bar.png') })
        expect(
          await page.evaluate(
            () =>
              document.documentElement.scrollWidth === innerWidth &&
              document.documentElement.scrollHeight === innerHeight,
          ),
        ).toBe(true)
      }
      const start = groupCenter(player),
        peerStart = peer.events.length
      // One press buys the pack from mass, equips the form and casts it.
      if (isMobile) await control.tap()
      else await page.keyboard.press(abilityKeys[species].toLowerCase())
      await expect.poll(() => player.abilityReadyAt[species] ?? 0).toBeGreaterThan(0)
      // A phased owner's form is withheld from the observer until the phase ends.
      const remoteForm = () =>
        expect.poll(() => peer.frame?.forms.find((f) => f.id === player.id)?.species).toBe(species)
      if (rule.ability.effect !== 'phase') await remoteForm()
      expect(world.massFlow.abilitySpent).toBe(rule.ability.cost)
      expect(player.charges[species]).toBe(rule.ability.charges - 1)
      if (rule.ability.effect === 'phase') {
        // Keep the observer inside the distortion radius while the owner is phased.
        r.x = c.x
        r.y = c.y + 160
        world.index.update(r)
        await expect.poll(() => peer.frame?.distortion && !peer.bodies.has(c.id)).toBe(true)
        await expect(status).toContainText('Active')
        await page.screenshot({ path: info.outputPath('phase-owner.png') })
        await page.getByRole('button', { name: 'Eject mass' }).click()
        await expect.poll(() => peer.bodies.has(c.id)).toBe(true)
        await remoteForm()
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
        } else {
          await expect(status).toContainText('Active')
          await expect
            .poll(() => peer.frame?.forms.find((f) => f.id === player.id)?.abilityUntil ?? 0)
            .toBeGreaterThan(world.tick)
          // A larger opponent overlaps the protected cell, then separates before expiry.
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
      // A late "ended" receipt can replace the notice, so press again until the refusal shows.
      await expect(async () => {
        // The refused button is aria-disabled but still reports why when tapped.
        if (isMobile) await control.tap({ force: true })
        else await page.keyboard.press(abilityKeys[species].toLowerCase())
        await expect(page.locator('.field-notification')).toHaveText(/cooling down/, {
          timeout: 1000,
        })
      }).toPass()
      expect(await page.pageErrors()).toEqual([])
    } finally {
      await observer?.leave()
      await page.close()
      await game.multiplayer.gracefullyShutdown(false)
      await site.close()
    }
  })

test('uses one key per ability and mouse buttons for eject and split in the offline practice arena', async ({
  page,
  isMobile,
}) => {
  await page.route('**/health', (route) => route.fulfill({ status: 503, body: 'Offline' }))
  await page.goto('/')
  await page.getByRole('button', { name: 'Play sandbox' }).click()
  const field = page.locator('canvas[aria-label="Playable local specimen arena"]')
  // Software WebGL in CI can take several seconds to mount after the online cases.
  await expect(field).toBeVisible({ timeout: 20_000 })
  const tools = page.locator('.sandbox-tools summary'),
    mass = page.getByRole('spinbutton', { name: 'Player mass' })
  await tools.click()
  await mass.fill('300')
  await mass.press('Enter')
  await tools.click()
  const bar = page.getByRole('group', { name: 'Abilities' })
  await expect(bar.getByRole('button')).toHaveCount(4)
  for (const id of speciesChoices)
    await expect(
      bar.getByRole('button', { name: 'Use ' + speciesRules[id].ability.name }).locator('kbd'),
    ).toHaveText(abilityKeys[id])
  const shield = bar.getByRole('button', { name: 'Use Energy Shield' }),
    dash = bar.getByRole('button', { name: 'Use Rapid Dash' }),
    stealth = bar.getByRole('button', { name: 'Use Stealth' })
  await expect(stealth).toContainText('Unlocks at 500')
  if (isMobile) await shield.tap()
  else await page.keyboard.press('w')
  // Another key waits for the active effect to end. It does not cycle or replace it.
  // Dash is aria-disabled while the shield is up; a forced tap still reaches it.
  await expect(dash).toHaveAttribute('aria-disabled', 'true')
  if (isMobile) await dash.tap({ force: true })
  else await page.keyboard.press('q')
  await expect(page.locator('.field-notification')).toHaveText(/already active/)
  await expect(shield.locator('small')).toHaveText(/Active|Cooldown/)
  await expect(shield.locator('small')).toHaveText(/Cooldown/, { timeout: 6000 })
  if (isMobile) await dash.tap()
  else await page.keyboard.press('q')
  await expect(dash.locator('small')).toHaveText(/Active|Cooldown/)
  await expect(shield.locator('small')).toHaveText(/Cooldown/)
  if (isMobile) await stealth.tap({ force: true })
  else await page.keyboard.press('r')
  await expect(page.locator('.field-notification')).toHaveText(/Unlocks at 500/)
  if (!isMobile) {
    // Left click ejects mass and right click splits, as Space does.
    await expect(dash.locator('small')).toHaveText(/Cooldown/)
    const box = (await field.boundingBox())!
    await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2)
    await page.mouse.down({ button: 'left' })
    await page.mouse.up({ button: 'left' })
    await tools.click()
    await expect(page.getByLabel('Ejected pellets', { exact: true })).not.toHaveText('0')
    await tools.click()
    await page.mouse.click(box.x + box.width / 2 + 120, box.y + box.height / 2, {
      button: 'right',
    })
    await expect(page.getByLabel('Owned cells')).not.toHaveText('1')
    await page.getByLabel('Steering mode').selectOption('wasd')
    await expect(shield.locator('kbd')).toHaveText('F')
  }
  expect(await page.pageErrors()).toEqual([])
})
