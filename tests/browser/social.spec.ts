import { test, expect as browserExpect, type Page } from '@playwright/test'
import type { ObserverView } from '@mutant-io/shared'
import { createGameServer } from '../../apps/server/src/server.js'
import { testDatabase } from '../../apps/server/test/database.js'
import { orderedLink } from '../performance/ordered-link.js'
import { netemLink } from '../performance/netem-link.js'
import { openArenaSite } from './arena-site.js'

// A social action can include multiple HTTP exchanges over a lossy TCP link.
const expect = browserExpect.configure({ timeout: 12000 })
test('two independent field profiles become friends and enter the same private party arena', async ({
  browser,
  page,
  isMobile,
}, info) => {
  test.setTimeout(110000)
  const db = await testDatabase(),
    server = createGameServer({
      handleSignals: false,
      progression: db.service,
      socialConfig: { origin: 'http://localhost', clans: true },
      arena: { populationTarget: 0 },
    })
  await server.multiplayer.listen(0, '127.0.0.1')
  const listen = server.httpServer.address()
  if (!listen || typeof listen === 'string') throw Error()
  const link = await (process.env.SOCIAL_QA_NETEM === 'true' ? netemLink : orderedLink)(listen.port)
  const rtt = isMobile ? 200 : 100
  await link.setRtt(rtt)
  const { site, origin } = await openArenaSite(link.origin)
  const other = await browser.newContext({
      viewport: info.project.use.viewport ?? null,
      isMobile,
      hasTouch: isMobile,
    }),
    peer = await other.newPage()
  const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
  const open = async (p: Page, name: string) => {
    await p.goto(origin)
    await btn(p, 'Field network').click()
    await btn(p, 'Edit profile').click()
    await p.getByLabel('Username', { exact: true }).fill(name)
    await p.getByLabel('Display name', { exact: true }).fill(name)
    await p.getByLabel('Profile visibility').selectOption('public')
    await btn(p, 'Save profile').click()
    await expect(p.getByLabel('Public profile link')).toHaveValue(origin + '/?profile=' + name)
  }
  try {
    await open(page, 'mosspilot')
    await open(peer, 'tidalpilot')
    await peer.goto(origin + '/?profile=mosspilot')
    await expect(peer.getByRole('heading', { name: 'mosspilot', exact: true })).toBeVisible()
    await btn(peer, 'Close dialog').click()
    await btn(peer, 'Field network').click()
    await page.screenshot({ path: info.outputPath('field-profile.png') })
    await btn(page, 'Friends').click()
    await page.getByLabel('Find players').fill('tidal')
    await btn(page, 'Search').click()
    await btn(page, 'Add friend').click()
    await btn(peer, 'Friends').click()
    await btn(peer, 'Accept friend').click()
    await expect(peer.getByRole('heading', { name: 'My friends' })).toBeVisible()
    await btn(page, 'Party').click()
    await btn(page, 'Create party').click()
    await btn(page, 'Invite to party').click()
    await btn(peer, 'Party').click()
    await btn(peer, 'Accept invitation').click()
    await btn(page, 'Mark ready').click()
    await btn(peer, 'Mark ready').click()
    await expect(btn(page, 'Reserve party arena')).toBeEnabled()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    expect(overflow).toBeLessThanOrEqual(1)
    await page.screenshot({ path: info.outputPath('field-party.png') })
    // Losing the first account ticket must leave the peer's private seat available.
    await peer.route('**/arena-net/account/ticket', (route) => route.abort(), { times: 1 })
    await btn(page, 'Reserve party arena').click()
    await expect(page.getByLabel('Connected players')).toHaveText('2', { timeout: 28000 })
    await expect(peer.getByLabel('Connected players')).toHaveText('2')
    await btn(page, 'Leave arena').click()
    await btn(peer, 'Leave arena').click()
    await btn(page, 'Field network').click()
    await btn(page, 'History').click()
    await expect(page.getByText('Private practice ·', { exact: false })).toBeVisible()
    await btn(page, 'Clans').click()
    const clan = page.getByRole('heading', { name: 'Basin Watch' }),
      create = btn(page, 'Create clan')
    const interrupted = page
      .getByRole('alert')
      .filter({ hasText: /timed out|failed to fetch|load failed|network|abort/i })
    async function createClan() {
      await page.getByLabel('Clan name').fill('Basin Watch')
      await page.getByLabel('Clan tag').fill('BASN')
      await create.click()
    }
    if (isMobile)
      await page.route('**/arena-net/social/group/create', (route) => route.abort(), { times: 1 })
    await createClan()
    await expect(clan.or(interrupted).first()).toBeVisible({ timeout: 20000 })
    const clanReloadAfterTimeout = (await interrupted.isVisible()) && !(await clan.isVisible())
    if (clanReloadAfterTimeout) {
      // Read the authoritative group again before retrying a write with an unknown outcome.
      await btn(page, 'Close dialog').click()
      await btn(page, 'Field network').click()
      await btn(page, 'Clans').click()
      await expect(clan.or(create).first()).toBeVisible()
      if (await create.isVisible()) await createClan()
    }
    await expect(clan).toBeVisible({ timeout: 20000 })
    const [groups] =
      await db.sql`select count(*)::int as n from social_groups where name='Basin Watch'`
    expect(groups?.n).toBe(1)
    const errors = [...(await page.pageErrors()), ...(await peer.pageErrors())]
    // The SDK probes the optional WebSocket options argument before its native fallback.
    // Both independent sockets have already delivered a two-seat standings frame.
    const sdkProbes = errors.filter(
      (err) =>
        info.project.use.browserName === 'webkit' &&
        err.message === "Wrong protocol for WebSocket '[object Object]'" &&
        /colyseus/i.test(err.stack ?? ''),
    )
    expect(errors.filter((err) => !sdkProbes.includes(err))).toEqual([])
    const network = {
      rtt,
      clanReloadAfterTimeout,
      sdkProtocolProbes: sdkProbes.length,
      ...(await link.stats()),
    }
    console.log('social browser transport', JSON.stringify(network))
    await info.attach('social-transport', {
      body: JSON.stringify(network),
      contentType: 'application/json',
    })
  } finally {
    await other.close()
    await page.close()
    await server.multiplayer.gracefullyShutdown(false)
    await site.close()
    await link.close()
    await db.close()
  }
})

test('verified email upgrades the original guest and signs in from a second browser', async ({
  page,
  browser,
  isMobile,
}, info) => {
  test.setTimeout(75000)
  const db = await testDatabase(),
    messages: string[] = []
  const game = createGameServer({
    handleSignals: false,
    progression: db.service,
    socialConfig: {
      origin: 'http://localhost',
      clans: false,
      mail: async (_to, _kind, href) => {
        messages.push(href)
      },
    },
  })
  await game.multiplayer.listen(0, '127.0.0.1')
  const addr = game.httpServer.address()
  if (!addr || typeof addr === 'string') throw Error()
  const { site, origin } = await openArenaSite('http://127.0.0.1:' + addr.port)
  const independent = await browser.newContext({
      viewport: info.project.use.viewport ?? null,
      isMobile,
      hasTouch: isMobile,
    }),
    second = await independent.newPage()
  const btn = (p: Page, n: string) => p.getByRole('button', { name: n, exact: true })
  try {
    await page.goto(origin)
    await btn(page, 'Field network').click()
    await btn(page, 'Edit profile').click()
    await page.getByLabel('Username', { exact: true }).fill('verifiedpilot')
    await btn(page, 'Save profile').click()
    await expect(btn(page, 'Edit profile')).toBeVisible()
    await btn(page, 'Account').click()
    await btn(page, 'Register guest').click()
    await page.getByLabel('Email address').fill('pilot@example.test')
    await btn(page, 'Email verification link').click()
    await expect.poll(() => messages.length).toBe(1)
    await page.goto(origin + '/' + new URL(messages[0]!).hash)
    await page.getByLabel('Choose a password').fill('fixture login password')
    await btn(page, 'Save password').click()
    await expect(page.getByRole('heading', { name: 'Registered account' })).toBeVisible()
    expect(await page.evaluate(() => document.cookie)).not.toContain('mutant_guest')
    await second.goto(origin)
    await btn(second, 'Field network').click()
    await btn(second, 'Account').click()
    await second.getByLabel('Email address').fill('pilot@example.test')
    await second.getByLabel('Password', { exact: true }).fill('fixture login password')
    await btn(second, 'Sign in with email').click()
    await expect(second.getByRole('heading', { name: 'Registered account' })).toBeVisible()
    await btn(second, 'Profile').click()
    await expect(second.getByText('@verifiedpilot · Level 1')).toBeVisible()
    await btn(second, 'Account').click()
    await btn(second, 'Sign out').click()
    await expect(second.getByRole('heading', { name: 'Guest account' })).toBeVisible()
    expect(await page.pageErrors()).toEqual([])
    expect(await second.pageErrors()).toEqual([])
  } finally {
    await independent.close()
    await page.close()
    await game.multiplayer.gracefullyShutdown(false)
    await site.close()
    await db.close()
  }
})

test('private spectators can follow, switch and pan without taking a player seat', async ({
  page,
  browser,
  isMobile,
}, info) => {
  test.setTimeout(65000)
  const device = { viewport: info.project.use.viewport ?? null, isMobile, hasTouch: isMobile }
  const ctx = await browser.newContext(device),
    visiting = await browser.newContext(device)
  const viewer = await ctx.newPage(),
    teammate = await visiting.newPage()
  const origin = String(info.project.use.baseURL)
  const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
  try {
    await page.goto(origin)
    await btn(page, 'Create private room').click()
    await page.getByLabel('Human capacity').fill('2')
    await page.getByLabel('AI opponents').uncheck()
    await page.getByLabel('Allow spectators').check()
    await page.getByLabel('Password (optional)').fill('tidal')
    await btn(page, 'Create arena').click()
    await expect(page.getByLabel('Owned cells')).toHaveText('1')
    await btn(page, 'Room & invite').click()
    const invitation = await page.getByLabel('Invitation link').inputValue()
    const code = new URL(invitation).searchParams.get('room')!
    await btn(page, 'Close dialog').click()
    await teammate.goto(invitation)
    const joinRoom = teammate.getByRole('dialog', { name: 'Join room' })
    await joinRoom.getByLabel('Guest name').fill('Reef Pilot')
    await joinRoom.getByLabel('Room password').fill('tidal')
    await joinRoom.getByRole('button', { name: 'Join arena' }).click()
    await expect(page.getByLabel('Connected players')).toHaveText('2')
    await viewer.goto(origin)
    await btn(viewer, 'Field network').click()
    await btn(viewer, 'Spectate').click()
    await viewer.getByLabel('Invitation code').fill(code)
    await viewer.getByLabel('Room password').fill('tidal')
    await btn(viewer, 'Watch arena').click()
    const follow = viewer.getByLabel('Follow player'),
      camera = viewer.getByRole('img', { name: /Spectator camera/ })
    await expect(follow.locator('option')).toHaveCount(3, { timeout: 15000 })
    await expect(camera).toBeVisible()
    for (const index of [1, 2]) {
      // The first player can spawn at the free camera's exact center.
      const owner = await follow.locator('option').nth(index).getAttribute('value')
      const response = viewer.waitForResponse((r) => {
        const url = new URL(r.url())
        return url.pathname.endsWith('/social/spectate') && url.searchParams.get('follow') === owner
      })
      await follow.selectOption({ index })
      const frame = (await (await response).json()) as ObserverView
      const cell = frame.cells.find((c) => c.owner === Number(owner))
      expect(cell).toBeDefined()
      expect(frame.x).toBeCloseTo(cell!.x, 5)
      expect(frame.y).toBeCloseTo(cell!.y, 5)
      await expect(camera).toHaveAttribute(
        'viewBox',
        [frame.x - 850, frame.y - 550, 1700, 1100].join(' '),
      )
    }
    await follow.selectOption({ index: 0 })
    const old = await camera.getAttribute('viewBox')
    await camera.focus()
    await camera.press('ArrowRight')
    await expect.poll(() => camera.getAttribute('viewBox')).not.toBe(old)
    await viewer.screenshot({ path: info.outputPath('spectator.png') })
    await expect(page.getByLabel('Connected players')).toHaveText('2')
    await btn(viewer, 'Exit spectator mode').click()
    await btn(viewer, 'History').click()
    await expect(
      viewer.getByText('Completed matches appear here after death or departure.'),
    ).toBeVisible()
  } finally {
    await ctx.close()
    await visiting.close()
    await page.close()
  }
})
