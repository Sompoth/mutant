import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { createGameServer } from '../../apps/server/src/server.js'
import { ProgressionService } from '../../apps/server/src/progression/service.js'
import type { LifeReceipt } from '../../apps/server/src/progression/contracts.js'
import { reconcile } from '../../apps/server/src/progression/schema.js'
import { reconcileSeasonalClaims } from '../../apps/server/src/progression/seasonal-events.js'
import { testDatabase } from '../../apps/server/test/database.js'
import { openArenaSite } from './arena-site.js'

/** Set EVENT_SCREENSHOTS to a directory to keep the review captures. */
async function capture(page: Page, name: string, info: TestInfo) {
  const dir = process.env.EVENT_SCREENSHOTS
  if (dir) await mkdir(resolve(dir), { recursive: true })
  await page.screenshot({ path: dir ? resolve(dir, name) : info.outputPath(name) })
}
const day = 86_400_000

test('shows live and upcoming seasonal events, claims progress and enters only playable modes', async ({
  page,
}, info) => {
  test.setTimeout(120_000)
  // Migration seeds the events from the next UTC day. Move the server clock into Golden Harvest.
  const tomorrow = Math.floor(Date.now() / day) * day + day
  let clock = new Date()
  const db = await testDatabase(() => clock)
  clock = new Date(tomorrow + 2 * 3_600_000)
  const directory = await mkdtemp(join(tmpdir(), 'mutant-events-browser-'))
  const service = new ProgressionService(db.repo, directory, false)
  const game = createGameServer({
    handleSignals: false,
    progression: service,
    arena: { populationTarget: 0 },
  })
  let site: Awaited<ReturnType<typeof openArenaSite>> | undefined
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const addr = game.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('Missing events listener')
    site = await openArenaSite('http://127.0.0.1:' + addr.port, process.env.LOBBY_RELEASE_DIR)
    const key = await db.repo.session(),
      owner = await db.repo.authenticate(key)
    const life: LifeReceipt = {
      id: randomUUID(),
      account: owner,
      endedAt: clock,
      seconds: 300,
      activeSeconds: 300,
      food: 40,
      humans: 0,
      bots: 0,
      peak: 90,
      rank: 3,
      events: 2,
      species: [],
      gold: 64,
      eventKinds: ['golden-rain', 'golden-rain'],
    }
    await db.repo.record(life)
    await page.context().addCookies([{ name: 'mutant_guest', value: key, url: site.origin }])
    await page.goto(site.origin)

    const rail = page.getByRole('complementary', { name: 'Field activity' })
    const card = rail.getByRole('button', { name: 'Featured events' })
    await expect(card).toContainText('Golden Harvest')
    await expect(card).toContainText(/\d+d \d+h left/)
    await card.click()
    const dialog = page.getByRole('dialog', { name: 'Featured events' })
    const active = dialog.getByRole('region', { name: 'Active events' })
    const upcoming = dialog.getByRole('region', { name: 'Upcoming events' })
    await expect(active.getByRole('heading', { name: 'Golden Harvest' })).toBeVisible()
    await expect(active.getByRole('heading', { name: 'Ranked Championship' })).toBeVisible()
    await expect(upcoming.getByRole('heading', { name: 'Mutation Invasion' })).toBeVisible()
    await expect(active.getByText(/^Live · \d+d \d+h remaining$/).first()).toBeVisible()
    await expect(upcoming.getByText(/^Starts in \d+d \d+h$/)).toHaveCount(2)

    // The ranked event is visible but not offered as playable on this server.
    const championship = active.getByRole('listitem').filter({ hasText: 'Ranked Championship' })
    await expect(championship.getByRole('button', { name: 'Play Ranked Duel' })).toBeDisabled()
    await expect(championship.getByText('Ranked Duel is not available right now.')).toBeVisible()
    await expect(
      championship.getByText('Sign in to a verified account to take part.'),
    ).toBeVisible()
    // Mutation Invasion and Void Awakening are both scheduled. Neither is offered before it starts.
    for (const play of await upcoming.getByRole('button', { name: 'Play Endless Arena' }).all())
      await expect(play).toBeDisabled()

    const harvest = active.getByRole('listitem').filter({ hasText: 'Golden Harvest' })
    await expect(
      harvest.getByRole('progressbar', { name: 'Collect 60 golden particles' }),
    ).toHaveAttribute('value', '60')
    await expect(harvest.getByText('2 / 4 · 12 coins · 50 XP')).toBeVisible()
    await harvest.getByText('Rules and eligibility').click()
    await expect(harvest.getByText(/Rewards stay claimable for 72 hours/)).toBeVisible()
    await capture(page, info.project.name + '-events.png', info)
    const wallet = (await db.repo.profile(owner)).coins
    await harvest.getByRole('button', { name: 'Claim Collect 60 golden particles' }).click()
    await expect(dialog.getByText('Claimed 1 event reward.')).toBeVisible()
    await expect(harvest.getByText('Claimed', { exact: true })).toBeVisible()
    expect((await db.repo.profile(owner)).coins).toBe(wallet + 15)
    expect(await reconcile(db.sql)).toEqual([])
    expect(await reconcileSeasonalClaims(db.sql)).toEqual([])
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    ).toBe(true)

    // Play enters the event's mode. The arena shows the event theme without blocking input.
    await harvest.getByRole('button', { name: 'Play Endless Arena' }).click()
    await expect(dialog).toBeHidden()
    await page.getByRole('button', { name: 'Quick Play' }).click()
    await expect(page.getByLabel('Owned cells')).toHaveText('1', { timeout: 25_000 })
    const theme = page.locator('.season-theme-harvest')
    await expect(theme).toBeAttached({ timeout: 10_000 })
    await expect(theme).toHaveCSS('pointer-events', 'none')
    await expect(
      page.getByRole('status').filter({ hasText: 'Golden Harvest' }).first(),
    ).toBeAttached()
    await capture(page, info.project.name + '-events-arena.png', info)
  } finally {
    await page.close()
    await site?.site.close()
    await game.multiplayer.gracefullyShutdown(false)
    await service.outbox.close()
    await rm(directory, { recursive: true, force: true })
    await db.close()
  }
})
