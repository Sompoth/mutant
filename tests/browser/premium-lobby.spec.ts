import { expect, test, type Page } from '@playwright/test'
import { groupCenter, type Arena } from '@mutant-io/simulation'
import { createGameServer } from '../../apps/server/src/server.js'
import { publicWorld } from '../../apps/server/src/arena-room.js'
import { testDatabase } from '../../apps/server/test/database.js'
import { openArenaSite } from './arena-site.js'

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
test('the lobby opens its services, joins human Endless seats and fights a separate AI Practice Duel', async ({
  page,
  browser,
  isMobile,
}) => {
  test.setTimeout(120000)
  const db = await testDatabase()
  let endless: Arena | undefined, practice: Arena | undefined
  const game = createGameServer({
    handleSignals: false,
    progression: db.service,
    arena: {
      rankedDuelEnabled: true,
      populationTarget: 20,
      createWorld: (mode) => {
        const a = publicWorld(734, undefined, mode)
        if (mode?.duel === 'ai') practice = a
        else if (mode?.name === 'Endless Arena') endless = a
        return a
      },
    },
  })
  const second = await browser.newContext({
    viewport: page.viewportSize()!,
    isMobile,
    hasTouch: isMobile,
  })
  const peer = await second.newPage()
  let site: Awaited<ReturnType<typeof openArenaSite>> | undefined
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const addr = game.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('Missing listener')
    site = await openArenaSite('http://127.0.0.1:' + addr.port, process.env.LOBBY_RELEASE_DIR)
    let releaseIdentity!: () => void
    const identity = new Promise<void>((resolve) => {
      releaseIdentity = resolve
    })
    await page.route(
      '**/arena-net/social/session?view=lobby',
      async (route) => {
        await identity
        await route.continue()
      },
      { times: 1 },
    )
    try {
      await Promise.all([page.goto(site.origin), peer.goto(site.origin)])
      await expect(button(page, 'Quick Play')).toBeEnabled()
      await expect(button(page, 'Account')).toBeVisible()
      await expect(page.getByLabel('Guest name')).toHaveCount(0)
    } finally {
      releaseIdentity()
    }
    await expect(page.getByLabel('Guest name')).toBeVisible()
    await expect(button(page, 'Ranked Duel')).toHaveAccessibleDescription(/Sign in to compete/)
    expect(await db.sql`select id from profiles`).toHaveLength(0)
    for (const mode of ['Duo Battle', 'Ranked Survival', 'Team Wars']) {
      await expect(button(page, mode)).toBeDisabled()
      await expect(button(page, mode)).toHaveAccessibleDescription(/Coming Soon/)
    }
    await button(page, 'Ranked Duel').click()
    await expect(button(page, 'Quick Play')).toHaveCount(0)
    await button(page, 'Find Ranked Match').click()
    await expect(page.getByText('Sign in to a verified account to queue.')).toBeVisible()
    expect(endless).toBeUndefined()
    await button(page, 'Close dialog').click()
    await button(page, 'Zoom in').click()
    await expect(page.getByLabel('Camera zoom')).toHaveText('125%')
    await button(page, 'Reset view').click()
    await expect(page.getByLabel('Camera zoom')).toHaveText('100%')
    await button(page, 'Shop').click()
    let dialog = page.getByRole('dialog', { name: 'Shop' })
    await expect(dialog.getByLabel('Category')).toBeVisible()
    await expect(page.locator('canvas[data-observation="paused"]')).toBeAttached()
    await button(page, 'Close dialog').click()
    await expect(page.getByLabel('Coins: 0', { exact: true })).toBeVisible()
    await button(page, 'Missions').click()
    dialog = page.getByRole('dialog', { name: 'Missions' })
    await expect(dialog.getByRole('button', { name: 'Daily', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(dialog.getByRole('region', { name: 'Today' }).locator('progress')).toHaveCount(3)
    await dialog.getByRole('button', { name: 'Weekly', exact: true }).click()
    await expect(dialog.getByRole('region', { name: 'Weekly challenges' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Achievements', exact: true }).click()
    await expect(dialog.getByRole('region', { name: 'Achievements', exact: true })).toContainText(
      'First Bite',
    )
    await button(page, 'Close dialog').click()
    for (const [name, title] of [
      ['Battle Pass', 'Battle Pass'],
      ['Featured events', 'Featured events'],
      ['View season progression', 'Seasons'],
      ['Notifications', 'Field network'],
    ]) {
      await button(page, name!).click()
      await expect(page.getByRole('dialog', { name: title! })).toBeVisible()
      await button(page, 'Close dialog').click()
    }
    await button(page, 'Endless Arena').click()
    await button(page, 'Quick Play').click()
    await expect(page.getByLabel('Owned cells')).toHaveText('1', { timeout: 25000 })
    const world = endless!
    expect(
      world.worldEvents.trigger(world, 'golden-rain', groupCenter([...world.players.values()][0]!)),
    ).toBe(true)
    await expect(button(peer, 'Featured events')).toContainText(/Incoming event|Live arena event/, {
      timeout: 10000,
    })
    await button(peer, 'Quick Play').click()
    await expect(peer.getByLabel('Owned cells')).toHaveText('1', { timeout: 25000 })
    await expect(page.getByLabel('Connected players')).toHaveText('2')
    await expect(peer.getByLabel('Connected players')).toHaveText('2')
    expect(endless?.players.size).toBe(2)
    await button(page, 'Leave arena').click()
    await button(page, 'Practice').click()
    await expect(button(page, 'Quick Play')).toHaveCount(0)
    await button(page, 'Start Practice').click()
    await expect(page.getByLabel('Duel competitors')).toContainText('Practice AI')
    await expect(page.getByText(/Unrated duel/i).first()).toBeVisible()
    await button(page, 'Ready to play').click()
    await expect(page.getByLabel('Round number')).toHaveText('Round 1 of 3', { timeout: 16000 })
    await button(page, 'Split cell').click()
    await expect(page.getByLabel('Owned cells')).toHaveText('2')
    const ai = [...practice!.players.values()].find((p) => p.cells.size === 1)!
    const original = groupCenter(ai)
    await expect
      .poll(() => {
        const pos = groupCenter(ai)
        return Math.hypot(pos.x - original.x, pos.y - original.y)
      })
      .toBeGreaterThan(2)
    expect(await db.sql`select id from ranked_matches`).toHaveLength(0)
    expect(await db.sql`select match_id from competitive_history`).toHaveLength(0)
  } finally {
    await second.close()
    await page.close()
    await site?.site.close()
    await game.multiplayer.gracefullyShutdown(false)
    await game.ranked?.close()
    await db.close()
  }
})

test('survival and duo advertise their own ranked routes when enabled independently of duel', async ({
  page,
}) => {
  const db = await testDatabase()
  const game = createGameServer({
    handleSignals: false,
    progression: db.service,
    arena: {
      capacity: 20,
      rankedDuelEnabled: false,
      unratedDuelEnabled: true,
      duoBattleEnabled: true,
      survivalEnabled: true,
      practiceDuelEnabled: true,
    },
  })
  let site: Awaited<ReturnType<typeof openArenaSite>> | undefined
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const addr = game.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('Missing listener')
    site = await openArenaSite('http://127.0.0.1:' + addr.port, process.env.LOBBY_RELEASE_DIR)
    await page.goto(site.origin)
    await expect(button(page, 'Practice')).toBeEnabled()
    await expect(button(page, 'Ranked Duel')).toBeDisabled()
    for (const [mode, action] of [
      ['Duo Battle', 'Find Duo Match'],
      ['Ranked Survival', 'Find Survival Match'],
    ] as const) {
      await button(page, mode).click()
      await expect(button(page, 'Quick Play')).toHaveCount(0)
      await button(page, action).click()
      await expect(page.getByRole('dialog', { name: mode })).toBeVisible()
      await button(page, 'Close dialog').click()
    }
  } finally {
    await page.close()
    await site?.site.close()
    await game.multiplayer.gracefullyShutdown(false)
    await game.ranked?.close()
    await db.close()
  }
})
