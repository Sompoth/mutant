import { expect, test, type Page } from '@playwright/test'
import { createGameServer } from '../../apps/server/src/server.js'
import { testDatabase } from '../../apps/server/test/database.js'
import { orderedLink } from '../performance/ordered-link.js'
import { openArenaSite } from './arena-site.js'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

test('all modes remain discoverable when the room directory is unavailable', async ({ page }) => {
  await page.route('**/arena-net/lobby/rooms', (route) =>
    route.fulfill({ status: 503, body: '{}' }),
  )
  await page.goto('/')
  await expect(button(page, 'Ranked Duel')).toHaveAccessibleDescription(/Server unavailable/)
  await expect(button(page, 'Ranked Duel')).toBeDisabled()
  for (const name of ['Endless Arena', 'Duo Battle', 'Ranked Survival', 'Team Wars', 'Practice']) {
    await expect(button(page, name)).toBeVisible()
  }
  await expect(page.getByRole('region', { name: 'Private Rooms' })).toBeVisible()
  await expect(button(page, 'Practice')).toBeDisabled()
  await expect(button(page, 'Practice')).toHaveAccessibleDescription(/Server unavailable/)
  await button(page, 'Play sandbox').focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('canvas[aria-label="Playable local specimen arena"]')).toBeVisible()
})

test('two new competitors register through the lobby and finish a rated Duel', async ({
  page,
  browser,
  isMobile,
}, info) => {
  test.setTimeout(165000)
  const db = await testDatabase()
  const game = createGameServer({
    handleSignals: false,
    progression: db.service,
    arena: { rankedDuelEnabled: true, duelRoundSeconds: 8 },
    socialConfig: {
      origin: 'http://localhost',
      clans: false,
      // The test identity provider supplies only consent and two verified subjects.
      // Account creation, cookies, OAuth state, matchmaking and rating use the game server.
      google: {
        url: (state) => 'https://identity.example.test/consent?state=' + encodeURIComponent(state),
        async exchange(code) {
          if (code !== 'aster' && code !== 'lumen') throw Error('Unknown test subject')
          return { sub: code, email: code + '@example.test' }
        },
      },
    },
  })
  const other = await browser.newContext({
    viewport: page.viewportSize()!,
    isMobile,
    hasTouch: isMobile,
  })
  const rival = await other.newPage()
  let site: Awaited<ReturnType<typeof openArenaSite>> | undefined
  let link: Awaited<ReturnType<typeof orderedLink>> | undefined
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const addr = game.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('No test listener')
    link = await orderedLink(addr.port)
    link.setRtt(isMobile ? 200 : 100)
    site = await openArenaSite(link.origin, process.env.LOBBY_RELEASE_DIR)
    const origin = site.origin
    const players = [
      [page, 'aster'],
      [rival, 'lumen'],
    ] as const
    for (const [p, name] of players) {
      await p.route('https://identity.example.test/consent?**', async (route) => {
        const state = new URL(route.request().url()).searchParams.get('state')!
        const callback = new URL('/arena-net/social/google/callback', origin)
        callback.searchParams.set('state', state)
        callback.searchParams.set('code', name)
        await route.fulfill({
          contentType: 'text/html',
          body: '<a href="' + callback.href + '">Use test identity</a>',
        })
      })
      await p.goto(origin)
      await expect(button(p, 'Ranked Duel')).toHaveAccessibleDescription(/Sign in to compete/)
    }
    expect(await db.sql`select id from profiles`).toHaveLength(0)
    // A first visit has no guest profile yet. Missions are not "unavailable".
    await expect(
      page
        .getByRole('complementary', { name: 'Field activity' })
        .getByText('Play a match to start your daily missions.'),
    ).toBeVisible()
    for (const name of ['Duo Battle', 'Ranked Survival', 'Team Wars']) {
      await expect(button(page, name)).toBeDisabled()
      await expect(button(page, name)).toHaveAccessibleDescription(/Coming Soon/)
    }
    await expect(page.locator('canvas[data-observation="active"]')).toBeVisible()
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    await page.screenshot({ path: info.outputPath('lobby-guest.png') })
    await button(page, 'Ranked Duel').click()
    await button(page, 'Find Ranked Match').click()
    await expect(page.getByText('Sign in to a verified account to queue.')).toBeVisible()
    await button(page, 'Account and sign-in options').click()
    await expect(button(page, 'Sign in with Google')).toBeVisible({ timeout: 15000 })
    await button(page, 'Close dialog').click()
    await expect(page.getByRole('dialog', { name: 'Ranked Duel' })).toBeVisible()
    await button(page, 'Close dialog').click()
    for (const [p] of players) {
      await button(p, 'Register').click()
      await button(p, 'Register with Google').click()
      await p.getByRole('link', { name: 'Use test identity' }).click()
      await expect(p.getByRole('heading', { name: 'Registered account' })).toBeVisible()
      await button(p, 'Close dialog').click()
      await expect(button(p, 'Ranked Duel')).toHaveAccessibleDescription(/Unranked · 1000/)
      await button(p, 'Ranked Duel').click()
      await button(p, 'Find Ranked Match').click()
    }
    for (const [p] of players) {
      await expect(p.getByText('Match found', { exact: true })).toBeVisible({ timeout: 18000 })
      await button(p, 'Accept match').click()
    }
    for (const round of [1, 2]) {
      await expect(rival.getByLabel('Round number')).toHaveText('Round ' + round + ' of 3', {
        timeout: 23000,
      })
      await button(rival, 'Eject mass').click()
      await expect
        .poll(async () => Number(await rival.getByLabel('Player mass').textContent()))
        .toBeLessThan(63)
      await expect(
        page.getByRole('heading', { name: round === 1 ? 'Round won' : 'Victory', exact: true }),
      ).toBeVisible({ timeout: 15000 })
    }
    await expect(rival.getByRole('heading', { name: 'Defeat', exact: true })).toBeVisible()
    await page.screenshot({ path: info.outputPath('duel-victory.png') })
    for (const [p, name] of players) {
      const rating = name === 'aster' ? 1020 : 980
      await button(p, 'Return to lobby').click()
      await expect(button(p, 'Ranked Duel')).toHaveAccessibleDescription(
        new RegExp('Unranked · ' + rating),
      )
      await button(p, 'Match history').click()
      await button(p, 'Ranked Duel history').click()
      await expect(p.getByLabel('Skill rating')).toHaveText(String(rating))
      await expect(p.getByLabel('Recent rating changes')).toContainText(
        name === 'aster' ? '+20' : '-20',
      )
      await expect(p.getByText('Placements · 1 / 10')).toBeVisible()
      await button(p, 'Close dialog').click()
      expect(await p.pageErrors()).toEqual([])
    }
    const rows =
      await db.sql`select match_id,before_rating,after_rating from competitive_history order by after_rating desc`
    expect(rows).toHaveLength(2)
    expect(rows[0]!.match_id).toBe(rows[1]!.match_id)
    expect(rows.map((r) => [r.before_rating, r.after_rating])).toEqual([
      [1000, 1020],
      [1000, 980],
    ])
    await button(page, 'Leaderboards').click()
    await button(page, 'Ranked ladder').click()
    await expect(page.getByLabel('Competitive leaderboard')).toContainText('No placed players')
    await button(page, 'Close dialog').click()
    for (const [shortcut, tab] of [
      ['Player profile', 'Profile'],
      ['Friends', 'Friends'],
      ['Party management', 'Party'],
      ['Clans', 'Clans'],
    ] as const) {
      await button(page, shortcut).click()
      const dialog = page.getByRole('dialog', { name: 'Field network' })
      await expect(dialog.getByRole('button', { name: tab, exact: true })).toHaveAttribute(
        'aria-current',
        'page',
      )
      if (tab === 'Clans') await expect(dialog.getByText(/Clans are disabled/)).toBeVisible()
      await button(page, 'Close dialog').click()
    }
    await button(page, 'My account').click()
    await expect(button(page, 'Sign out')).toBeVisible()
    // The logout succeeds before the guest renewal is interrupted. Only the read/session
    // bootstrap can be retried. Signing out a second time would mask the stale-account bug.
    await page.route(
      '**/arena-net/account/session',
      (route) =>
        route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Interrupted guest renewal.' }),
        }),
      { times: 1 },
    )
    await button(page, 'Sign out').click()
    await expect(page.getByRole('heading', { name: 'Guest account' })).toBeVisible({
      timeout: 20000,
    })
    await button(page, 'Close dialog').click()
    await expect(button(page, 'Ranked Duel')).toHaveAccessibleDescription(/Sign in to compete/)
    await button(page, 'Sign in').click()
    await button(page, 'Sign in with Google').click()
    await page.getByRole('link', { name: 'Use test identity' }).click()
    await expect(page.getByRole('heading', { name: 'Registered account' })).toBeVisible()
    await button(page, 'Close dialog').click()
    await expect(button(page, 'Ranked Duel')).toHaveAccessibleDescription(/Unranked · 1020/)
    expect(await db.sql`select account from identities`).toHaveLength(2)
    console.info('Fresh ranked series', {
      targetRttMs: isMobile ? 200 : 100,
      ratings: rows.map((r) => r.after_rating),
      ...link.stats(),
    })
  } finally {
    await other.close()
    await page.close()
    await site?.site.close()
    await link?.close()
    await game.multiplayer.gracefullyShutdown(false)
    await game.ranked?.close()
    await db.close()
  }
})
