import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { dayMs, genesisSeason } from '@mutant-io/game-config'
import { createGameServer } from '../../apps/server/src/server.js'
import { scheduleSeason, seasonAt } from '../../apps/server/src/progression/season-calendar.js'
import { rankedPlayer } from '../../apps/server/test/ranked-fixture.js'
import { testDatabase } from '../../apps/server/test/database.js'
import { openArenaSite } from './arena-site.js'

test('shows server XP and rollover to a player and an independent guest, then claims the previous season reward', async ({
  page,
  browser,
  isMobile,
}, info) => {
  test.setTimeout(90_000)
  const end = Date.parse(new Date().toISOString().slice(0, 10))
  let clock = new Date(end - 45 * dayMs)
  const db = await testDatabase(() => clock)
  const first = (await seasonAt(db.sql, clock))!,
    second = { ...genesisSeason(new Date(first.endsAt), 'next-culture'), name: 'Next Culture' }
  await scheduleSeason(db.sql, second)
  clock = new Date(end - 1200)
  const game = createGameServer({ handleSignals: false, progression: db.service })
  const secondContext = await browser.newContext({
    viewport: page.viewportSize()!,
    isMobile,
    hasTouch: isMobile,
  })
  let site: Awaited<ReturnType<typeof openArenaSite>> | undefined
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const addr = game.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('Missing season listener')
    site = await openArenaSite('http://127.0.0.1:' + addr.port, process.env.LOBBY_RELEASE_DIR)
    const key = await db.repo.session(),
      owner = await db.repo.authenticate(key)
    await db.repo.record({
      id: randomUUID(),
      account: owner,
      mode: 'public',
      endedAt: clock,
      seconds: 300,
      activeSeconds: 300,
      food: 400,
      rank: 1,
      humans: 0,
      bots: 0,
      events: 0,
      species: [],
      peak: 300,
    })
    await page.context().addCookies([{ name: 'mutant_guest', value: key, url: site.origin }])
    const guest = await secondContext.newPage()
    await Promise.all([page.goto(site.origin), guest.goto(site.origin)])
    const season = (p: typeof page) => p.getByRole('button', { name: 'View season progression' })
    await expect(page.locator('.season-module')).toContainText('Genesis')
    await expect(guest.locator('.season-module')).toContainText('Genesis')
    await season(page).focus()
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog', { name: 'Seasons' })
    await expect(dialog.getByRole('heading', { name: 'Genesis', exact: true })).toBeVisible()
    await expect(dialog.getByLabel('Account progression')).toContainText('Level 2 · 100 account XP')
    await expect(dialog.getByLabel('Season progression')).toContainText('100 seasonal XP')
    await expect(dialog).toContainText('First Culture at 150 XP')
    await expect(dialog).toContainText('Next Culture')
    await page.screenshot({ path: info.outputPath('genesis-progression.png') })
    clock = new Date(end)
    await expect(dialog.getByRole('heading', { name: 'Next Culture', exact: true })).toBeVisible({
      timeout: 12000,
    })
    await expect(guest.locator('.season-module')).toContainText('Next Culture', { timeout: 12000 })
    await expect(dialog.getByLabel('Season progression')).toContainText('0 seasonal XP')
    const reward = dialog
      .getByRole('listitem')
      .filter({ hasText: 'Week 7 · Collect 300 nutrients' })
      .getByRole('button', { name: 'Claim reward' })
    await reward.click()
    await expect(dialog.getByLabel('Account progression')).toContainText('145 account XP')
    await dialog.getByRole('button', { name: 'View season archive' }).click()
    await expect(dialog.getByLabel('Season archive')).toContainText('145 seasonal XP')
    expect((await db.repo.profile(owner)).seasons?.claimableSeasons[0]?.xp).toBe(145)
    expect(await db.sql`select reward from season_claims`).toEqual([{ reward: 'week/6/forage' }])
    expect(await db.sql`select id from profiles`).toHaveLength(1)
    await page.getByRole('button', { name: 'Close dialog' }).click()
    await expect(page.getByRole('button', { name: 'Quick Play', exact: true })).toBeEnabled()
  } finally {
    await secondContext.close()
    await page.close()
    await site?.site.close()
    await game.multiplayer.gracefullyShutdown(false)
    await db.close()
  }
})

test('finishes a two-browser rated Duel across the season boundary and shows the archived score', async ({
  page,
  browser,
  isMobile,
}) => {
  test.setTimeout(95000)
  const end = Date.parse(new Date().toISOString().slice(0, 10))
  let clock = new Date(end - 45 * dayMs)
  const db = await testDatabase(() => clock),
    first = (await seasonAt(db.sql, clock))!
  await scheduleSeason(db.sql, {
    ...genesisSeason(new Date(end), 'duel-season-two'),
    name: 'Duel Season Two',
  })
  clock = new Date(end - 1000)
  const game = createGameServer({
    handleSignals: false,
    progression: db.service,
    arena: { rankedDuelEnabled: true, duelRoundSeconds: 8 },
  })
  const remote = await browser.newContext({
      viewport: page.viewportSize()!,
      isMobile,
      hasTouch: isMobile,
    }),
    rival = await remote.newPage()
  let site: Awaited<ReturnType<typeof openArenaSite>> | undefined
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const addr = game.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('Missing rated arena')
    site = await openArenaSite('http://127.0.0.1:' + addr.port, process.env.LOBBY_RELEASE_DIR)
    for (const tab of [page, rival]) {
      const player = await rankedPlayer(db)
      await tab
        .context()
        .addCookies([{ name: 'mutant_guest', value: player.secret, url: site.origin }])
      await tab.goto(site.origin)
      await tab.getByRole('button', { name: 'Ranked Duel', exact: true }).click()
      await tab.getByRole('button', { name: 'Find Ranked Match' }).click()
    }
    for (const tab of [page, rival])
      await tab.getByRole('button', { name: 'Accept match' }).click({ timeout: 18000 })
    for (const round of [1, 2]) {
      await expect(rival.getByLabel('Round number')).toHaveText('Round ' + round + ' of 3', {
        timeout: 15000,
      })
      if (round === 1) clock = new Date(end)
      await rival.getByRole('button', { name: 'Eject mass' }).click()
      await expect(
        page.getByRole('heading', { name: round === 1 ? 'Round won' : 'Victory', exact: true }),
      ).toBeVisible({ timeout: 15000 })
    }
    await expect(rival.getByRole('heading', { name: 'Defeat', exact: true })).toBeVisible()
    for (const [tab, rating, carried] of [
      [page, 1020, 1010],
      [rival, 980, 990],
    ] as const) {
      await tab.getByRole('button', { name: 'Return to lobby' }).click()
      await expect(
        tab.getByRole('button', { name: 'Ranked Duel', exact: true }),
      ).toHaveAccessibleDescription(new RegExp('Unranked · ' + carried))
      await tab.getByRole('button', { name: 'View season progression' }).click()
      const panel = tab.getByRole('dialog', { name: 'Seasons' })
      await expect(
        panel.getByRole('heading', { name: 'Duel Season Two', exact: true }),
      ).toBeVisible()
      await panel.getByRole('button', { name: 'View season archive' }).click()
      await expect(panel.getByLabel('Season archive')).toContainText(rating + ' rating')
    }
    const results = await db.sql`select season,phase,result_reason from ranked_matches`
    expect(results).toEqual([{ season: first.id, phase: 'completed', result_reason: 'time-limit' }])
    expect(
      await db.sql`select account from competitive_history where season=${first.id}`,
    ).toHaveLength(2)
    expect(await db.sql`select entry from xp_events where reason='ranked-match'`).toHaveLength(0)
  } finally {
    await remote.close()
    await page.close()
    await site?.site.close()
    await game.multiplayer.gracefullyShutdown(false)
    await game.ranked?.close()
    await db.close()
  }
})
