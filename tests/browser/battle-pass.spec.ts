import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { genesisSeason, type SeasonDefinition } from '@mutant-io/game-config'
import { createGameServer } from '../../apps/server/src/server.js'
import { scheduleSeason, seasonAt } from '../../apps/server/src/progression/season-calendar.js'
import { awardXp } from '../../apps/server/src/progression/season-progress.js'
import { ProgressionService } from '../../apps/server/src/progression/service.js'
import {
  reconcile,
  reconcilePassClaims,
  reconcileSeasonXp,
} from '../../apps/server/src/progression/schema.js'
import { testDatabase } from '../../apps/server/test/database.js'
import { openArenaSite } from './arena-site.js'

/** Set PASS_SCREENSHOTS to a directory to keep the review captures. */
async function capture(page: Page, name: string, info: TestInfo) {
  const dir = process.env.PASS_SCREENSHOTS
  if (dir) await mkdir(resolve(dir), { recursive: true })
  await page.screenshot({ path: dir ? resolve(dir, name) : info.outputPath(name) })
}

test('earns tiers, claims free and premium rewards with keyboard and pointer, pages the track and archives the pass after the grace period', async ({
  page,
  browser,
  isMobile,
}, info) => {
  test.setTimeout(120_000)
  const today = Date.parse(new Date().toISOString().slice(0, 10))
  // Genesis began 41 days ago. The guest plays its last days, the grace period and the archive
  // within one 30-day session.
  let clock = new Date(today - 41 * 86_400_000)
  const db = await testDatabase(() => clock)
  const genesis = (await seasonAt(db.sql, clock))!
  clock = new Date(Date.parse(genesis.endsAt) - 4 * 86_400_000)
  const next = {
    ...genesisSeason(new Date(genesis.endsAt), 'second-culture'),
    name: 'Second Culture',
  }
  await scheduleSeason(db.sql, next)
  const directory = await mkdtemp(join(tmpdir(), 'mutant-pass-browser-'))
  // Development fixtures are enabled only on this test's own server.
  const service = new ProgressionService(db.repo, directory, false, { developmentGrants: true })
  const game = createGameServer({ handleSignals: false, progression: service })
  const otherContext = await browser.newContext({
    viewport: page.viewportSize()!,
    isMobile,
    hasTouch: isMobile,
  })
  let site: Awaited<ReturnType<typeof openArenaSite>> | undefined
  const earn = (account: string, season: SeasonDefinition, xp: number) =>
    db.sql.begin((tx) => awardXp(tx, account, season, 'test-xp', randomUUID(), clock, xp))
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const addr = game.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('Missing pass listener')
    site = await openArenaSite('http://127.0.0.1:' + addr.port, process.env.LOBBY_RELEASE_DIR)
    const key = await db.repo.session(),
      owner = await db.repo.authenticate(key)
    // One ordinary public life, then server journal XP up to tier four.
    await db.repo.record({
      id: randomUUID(),
      account: owner,
      mode: 'public',
      endedAt: clock,
      startedAtMs: clock.getTime() - 300_000,
      seconds: 300,
      activeSeconds: 300,
      food: 300,
      rank: 1,
      humans: 0,
      bots: 0,
      events: 0,
      species: [],
      peak: 300,
    })
    const { xp } = await db.repo.battlePass(owner, null)
    await earn(owner, genesis, 520 - xp)
    for (const context of [page.context(), otherContext])
      await context.addCookies([{ name: 'mutant_guest', value: key, url: site.origin }])
    await page.goto(site.origin)
    await expect(page.getByRole('button', { name: 'Battle Pass · Tier 4' })).toBeVisible()
    await page.getByRole('button', { name: 'Battle Pass', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Battle Pass' })
    await expect(dialog.getByRole('heading', { name: 'Genesis', exact: true })).toBeVisible()
    const standing = dialog.getByLabel('Battle Pass progress')
    await expect(standing).toContainText('Tier 4 / 50')
    await expect(standing).toContainText('520 seasonal XP · tier 5 at 700')
    await expect(dialog.locator('.pass-clock time')).toHaveText(/^\d+d \d+h remaining$/)
    await expect(dialog.getByRole('button', { name: 'Claim all (4)' })).toBeEnabled()
    await expect(
      dialog.getByRole('button', { name: 'Tier 5 free reward: Field Wave. Locked' }),
    ).toBeAttached()
    await capture(page, info.project.name + '-battle-pass.png', info)

    const details = dialog.getByLabel('Reward details')
    await dialog
      .getByRole('button', { name: 'Tier 2 premium reward: 25 coins. Premium required' })
      .click()
    await expect(details).toContainText('Tier reached. Requires the premium track for this season.')
    // Keyboard: focus the free reward, open its details and claim from the detail panel.
    await dialog
      .getByRole('button', { name: 'Tier 1 free reward: Genesis Spark. Ready to claim' })
      .focus()
    await page.keyboard.press('Enter')
    await expect(details).toContainText('Common Badge')
    await expect(details).toContainText('A badge awarded to every Genesis field researcher.')
    await expect(details.locator('.cosmetic-preview.animated')).toBeVisible()
    await details.getByRole('button', { name: 'Claim reward' }).focus()
    await page.keyboard.press('Enter')
    await expect(dialog.getByText('Claimed 1 reward: Genesis Spark.')).toBeVisible()
    await expect(details).toContainText('Claimed and added to your collection.')

    // A second browser on the same account races the tier two claim.
    const other = await otherContext.newPage()
    await other.goto(site.origin)
    await Promise.all([
      dialog.getByRole('button', { name: 'Claim tier 2 free reward' }).click(),
      other.evaluate(
        (season) =>
          Promise.all(
            Array.from({ length: 4 }, () =>
              fetch('/arena-net/account/pass-claim', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Mutant-Request': '1' },
                body: JSON.stringify({ season, tier: '2', track: 'free' }),
              }).then((r) => r.status),
            ),
          ),
        genesis.id,
      ),
    ])
    await expect(dialog.getByRole('button', { name: 'Claim all (2)' })).toBeEnabled()
    expect(
      await db.sql`select tier from pass_claims where account=${owner} and tier=2 and track='free'`,
    ).toHaveLength(1)
    expect(
      await db.sql`select 1 from currency_ledger where account=${owner} and source_event=${genesis.id + '/2/free'}`,
    ).toHaveLength(1)
    await dialog.getByRole('button', { name: 'Claim all (2)' }).click()
    await expect(dialog.getByText('Claimed 2 rewards: 30 coins.')).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Nothing to claim' })).toBeDisabled()

    // Paginate the 50-tier track.
    await dialog.getByRole('button', { name: 'Next tiers' }).click()
    await expect(dialog.getByText('Tiers 11–20')).toBeVisible()
    await expect(dialog.getByRole('button', { name: /^Tier 11 free reward/ })).toBeInViewport()
    await dialog.getByRole('button', { name: 'Current tier' }).click()
    await expect(dialog.getByText('Tiers 1–10')).toBeVisible()
    await expect(dialog.getByRole('button', { name: /^Tier 5 free reward/ })).toBeInViewport()

    // A development premium grant unlocks the premium tiers already reached.
    await dialog.getByRole('button', { name: 'Grant premium (development)' }).click()
    await expect(dialog.getByText('Premium track active')).toBeVisible()
    await dialog.getByRole('button', { name: 'Claim tier 4 premium reward' }).click()
    await expect(dialog.getByText('Claimed 1 reward: Orbit Salute.')).toBeVisible()
    await dialog.getByRole('button', { name: 'Claim all (3)' }).click()
    await expect(dialog.getByText('Claimed 3 rewards: Pioneer Sigil, 50 coins.')).toBeVisible()
    await dialog
      .getByRole('button', { name: 'Tier 4 premium reward: Orbit Salute. Claimed' })
      .click()
    await expect(details).toContainText('Rare Emote')
    if (isMobile) {
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      ).toBe(true)
      expect(
        await dialog
          .getByRole('list', { name: 'Reward track' })
          .evaluate((e) => e.scrollWidth > e.clientWidth),
      ).toBe(true)
    }
    await capture(page, info.project.name + '-battle-pass-premium.png', info)
    await page.getByRole('button', { name: 'Close dialog' }).click()

    // Grace period: the next season is running and Genesis remains claimable.
    await earn(owner, genesis, 1100 - 520)
    clock = new Date(Date.parse(genesis.endsAt) + 3600_000)
    await page.getByRole('button', { name: 'Battle Pass', exact: true }).click()
    await expect(dialog.getByRole('heading', { name: 'Second Culture', exact: true })).toBeVisible()
    await dialog.getByRole('button', { name: /^Genesis/ }).click()
    await expect(dialog.getByRole('heading', { name: 'Genesis', exact: true })).toBeVisible()
    await expect(dialog.getByText(/Season ended · claims close in/)).toBeVisible()
    await dialog.getByRole('button', { name: 'Claim tier 5 free reward' }).click()
    await expect(dialog.getByText('Claimed 1 reward: Field Wave.')).toBeVisible()
    await page.getByRole('button', { name: 'Close dialog' }).click()

    // After the claim period the pass is archived and unclaimed rewards expire.
    clock = new Date(genesis.claimUntil)
    await page.getByRole('button', { name: 'Battle Pass', exact: true }).click()
    await dialog.getByRole('button', { name: /^Genesis/ }).click()
    await expect(dialog.getByText('Archived · the claim period has ended')).toBeVisible()
    await expect(
      dialog.getByRole('button', { name: 'Tier 6 free reward: 15 coins. Expired' }),
    ).toBeAttached()
    await expect(
      dialog.getByRole('button', { name: 'Tier 1 free reward: Genesis Spark. Claimed' }),
    ).toBeAttached()
    await expect(dialog.getByRole('button', { name: 'Nothing to claim' })).toBeDisabled()
    await capture(page, info.project.name + '-battle-pass-archived.png', info)
    await page.getByRole('button', { name: 'Close dialog' }).click()
    await page.getByRole('button', { name: 'View season progression' }).click()
    const seasons = page.getByRole('dialog', { name: 'Seasons' })
    await seasons.getByRole('button', { name: 'View season archive' }).click()
    await expect(seasons.getByLabel('Season archive')).toContainText(
      'Battle Pass tier 6 · 9 rewards claimed · Premium',
    )
    expect((await db.repo.profile(owner)).owned).toEqual(
      expect.arrayContaining(['genesis-spark', 'pioneer-sigil', 'orbit-salute', 'field-wave']),
    )
    expect(await reconcile(db.sql)).toEqual([])
    expect(await reconcileSeasonXp(db.sql)).toEqual([])
    expect(await reconcilePassClaims(db.sql)).toEqual([])
  } finally {
    await otherContext.close()
    await page.close()
    await site?.site.close()
    await game.multiplayer.gracefullyShutdown(false)
    await service.outbox.close()
    await rm(directory, { recursive: true, force: true })
    await db.close()
  }
})

test('an ordinary server shows the pass without development grants and refuses self-granted premium', async ({
  page,
}) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Battle Pass', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Battle Pass' })
  await expect(dialog.getByLabel('Battle Pass progress')).toContainText('Tier 0 / 50')
  await expect(dialog.getByRole('button', { name: 'Nothing to claim' })).toBeDisabled()
  await expect(dialog.getByText(/Reached tiers unlock as soon as premium is added/)).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Grant premium (development)' })).toHaveCount(0)
  await expect(
    dialog.getByRole('button', { name: 'Tier 1 premium reward: Pioneer Sigil. Locked' }),
  ).toBeAttached()
  const statuses = await page.evaluate(async () => {
    const post = (path: string, body: object) =>
      fetch('/arena-net/account/' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Mutant-Request': '1' },
        body: JSON.stringify(body),
      }).then((r) => r.status)
    const season = (await (await fetch('/arena-net/account/battle-pass')).json()).season.id
    return [
      await post('dev/premium-pass', { season }),
      await post('pass-claim', { season, tier: '1', track: 'premium' }),
      await post('pass-claim', { season, tier: '1', track: 'free', xp: '29500' }),
    ]
  })
  expect(statuses).toEqual([404, 409, 400])
  await expect(dialog.getByText(/Reached tiers unlock as soon as premium is added/)).toBeVisible()
})
