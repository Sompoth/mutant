import { rankedDefaults } from '@mutant-io/game-config'
import { expect, test, type Page } from '@playwright/test'
import { testDatabase } from '../../apps/server/test/database.js'
import { createGameServer } from '../../apps/server/src/server.js'
import { openArenaSite } from './arena-site.js'
import { orderedLink } from '../performance/ordered-link.js'

test('verified competitors search, confirm, finish a rated series and see committed tier changes', async ({
  page,
  browser,
  isMobile,
}, info) => {
  test.setTimeout(170000)
  const db = await testDatabase(undefined, { ...rankedDefaults, pageSize: 1 }),
    mail = new Map<string, string>()
  const server = createGameServer({
    handleSignals: false,
    progression: db.service,
    socialConfig: {
      origin: 'http://localhost',
      clans: false,
      mail: async (who, _kind, href) => {
        mail.set(who, href)
      },
    },
    arena: { previewModes: ['ranked-duel'], duelRoundSeconds: 8 },
  })
  const other = await browser.newContext({
      viewport: page.viewportSize()!,
      isMobile,
      hasTouch: isMobile,
    }),
    rival = await other.newPage()
  let link: Awaited<ReturnType<typeof orderedLink>> | undefined,
    site: Awaited<ReturnType<typeof openArenaSite>>['site'] | undefined
  try {
    await server.multiplayer.listen(0, '127.0.0.1')
    const addr = server.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('No test listener')
    link = await orderedLink(addr.port)
    link.setRtt(isMobile ? 200 : 100)
    const host = await openArenaSite(link.origin)
    site = host.site
    async function enter(tab: Page, name: string, rating: number, wins: number, losses: number) {
      const post = async (path: string, data: Record<string, unknown>) => {
        const r = await tab.request.post(host.origin + '/arena-net/' + path, {
          data,
          headers: { 'X-Mutant-Request': '1' },
        })
        expect(r.ok(), path).toBe(true)
      }
      const email = name.toLowerCase() + '@example.test'
      await post('account/session', {})
      await post('social/auth/register', { email })
      await expect.poll(() => mail.has(email)).toBe(true)
      await post('social/auth/verify', {
        token: new URLSearchParams(new URL(mail.get(email)!).hash.slice(1)).get('verify')!,
        password: 'local ranked verification password',
      })
      expect((await tab.request.get(host.origin + '/arena-net/social/me')).ok()).toBe(true)
      await post('social/profile', {
        username: name.toLowerCase(),
        label: name,
        avatar: 'protoform',
        visibility: 'public',
        show_presence: false,
        accept_requests: true,
      })
      const key = (await tab.context().cookies()).find((c) => c.name === 'mutant_guest')!.value
      const account = await db.repo.authenticate(key)
      await db.sql`insert into competitive_ratings(account,mode,season,rating,wins,losses) values(${account},'ranked-duel','season-1',${rating},${wins},${losses})`
      await tab.goto(host.origin)
      await expect(tab.getByRole('button', { name: 'My account' })).toContainText(name)
      await expect(tab.getByLabel('Guest name')).toHaveCount(0)
      await tab.getByRole('button', { name: 'Ranked Duel', exact: true }).click()
      await expect(tab.getByRole('button', { name: 'Find Ranked Match' })).toBeEnabled()
      await tab.getByRole('button', { name: 'Match history' }).click()
      await tab.getByRole('button', { name: 'Ranked Duel history' }).click()
      await expect(tab.getByLabel('Skill rating')).toHaveText(String(rating))
      return account
    }
    const a = await enter(page, 'Aster', 990, 5, 4)
    const b = await enter(rival, 'Lumen', 1002, 7, 5)
    await expect(page.getByText('Placements · 9 / 10')).toBeVisible()
    await page.getByRole('button', { name: 'Find ranked duel' }).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByLabel('Queue duration')).toBeVisible()
    await page.getByRole('button', { name: 'Cancel search' }).click()
    await expect(page.getByRole('button', { name: 'Find ranked duel' })).toBeEnabled()
    for (const tab of [page, rival])
      await tab.getByRole('button', { name: 'Find ranked duel' }).click()
    await expect(page.getByText('Match found', { exact: true })).toBeVisible({ timeout: 18000 })
    await page.screenshot({ path: info.outputPath('ranked-ready.png') })
    const samples = await db.sql`select latency from ranked_queue order by latency`
    expect(samples).toHaveLength(2)
    expect(samples[0]!.latency).toBeGreaterThanOrEqual((isMobile ? 200 : 100) - 35)
    for (const tab of [page, rival]) await tab.getByRole('button', { name: 'Accept match' }).click()
    for (const round of [1, 2]) {
      await expect(rival.getByLabel('Round number')).toHaveText('Round ' + round + ' of 3', {
        timeout: 21000,
      })
      const eject = rival.getByRole('button', { name: 'Eject mass', exact: true })
      if (isMobile) await eject.tap()
      else await eject.click()
      await expect
        .poll(async () => Number(await rival.getByLabel('Player mass').textContent()))
        .toBeLessThan(63)
      await expect(
        page.getByRole('heading', { name: round === 1 ? 'Round won' : 'Victory', exact: true }),
      ).toBeVisible({ timeout: 14000 })
    }
    await expect(rival.getByRole('heading', { name: 'Defeat', exact: true })).toBeVisible()
    await expect(page.getByLabel('Duel competitors')).toContainText('Aster')
    await expect(page.getByLabel('Duel competitors')).toContainText('Lumen')
    for (const tab of [page, rival]) await tab.getByRole('button', { name: 'Play Again' }).click()
    await expect(page.getByText('Rank up · Silver')).toBeVisible({ timeout: 14000 })
    await expect(rival.getByText('Rank down · Bronze')).toBeVisible({ timeout: 14000 })
    await expect(page.getByLabel('Skill rating')).toHaveText('1011')
    await expect(rival.getByLabel('Skill rating')).toHaveText('985')
    await expect(page.getByLabel('Recent rating changes')).toContainText('+21')
    await page.screenshot({ path: info.outputPath('ranked-record.png') })
    await page.getByRole('button', { name: 'Leaderboard', exact: true }).click()
    await expect(page.getByLabel('Competitive leaderboard')).toContainText('1011')
    await page.getByRole('button', { name: 'Next', exact: true }).click()
    await expect(page.getByLabel('Competitive leaderboard')).toContainText('985')
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled()
    await expect(page.getByRole('link', { name: /Lumen/ })).toHaveAttribute(
      'href',
      '/?profile=lumen',
    )
    const popup = page.waitForEvent('popup')
    await page.getByRole('link', { name: /Lumen/ }).click()
    const field = await popup
    try {
      await expect(field.getByText(/Ranked Duel · Bronze · 985 rating/)).toBeVisible({
        timeout: 12000,
      })
    } finally {
      await field.close()
    }
    await page.getByRole('button', { name: 'Previous' }).click()
    await expect(page.getByLabel('Competitive leaderboard')).toContainText('1011')
    const width = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    expect(width).toBeLessThanOrEqual(1)
    const history =
      await db.sql`select match_id,account,before_rating,after_rating from competitive_history order by after_rating desc`
    expect(history).toHaveLength(2)
    expect(history.map((h) => h.account)).toEqual([a, b])
    expect(history[0]!.match_id).toBe(history[1]!.match_id)
    for (const tab of [page, rival])
      await tab.getByRole('button', { name: 'Find ranked duel' }).click()
    await expect(page.getByText('Searching for an opponent')).toBeVisible()
    await server.ranked!.dispatch()
    expect(await db.sql`select id from ranked_matches`).toHaveLength(1)
    await page.getByRole('button', { name: 'Cancel search' }).click()
    await rival.getByRole('button', { name: 'Cancel search' }).click()
    expect(await page.pageErrors()).toEqual([])
    expect(await rival.pageErrors()).toEqual([])
    console.info(
      'Ranked browser verification',
      JSON.stringify({
        targetRtt: isMobile ? 200 : 100,
        regionalProbeMs: samples.map((x) => x.latency),
        ...link.stats(),
        deltas: history.map((r) => r.after_rating - r.before_rating),
      }),
    )
  } finally {
    await other.close()
    await page.close()
    await site?.close()
    await link?.close()
    await server.multiplayer.gracefullyShutdown(false)
    await db.close()
  }
})
