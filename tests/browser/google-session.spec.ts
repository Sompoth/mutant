import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { createGameServer } from '../../apps/server/src/server.js'
import { testDatabase } from '../../apps/server/test/database.js'
import { openArenaSite } from './arena-site.js'
import { installBrowserProbe } from '../performance/browser-probe.js'

test('Google registration preserves an established guest and survives a full browser restart', async ({
  playwright,
  browserName,
  isMobile,
  viewport,
}) => {
  test.setTimeout(90000)
  const db = await testDatabase()
  const game = createGameServer({
    handleSignals: false,
    progression: db.service,
    arena: { rankedDuelEnabled: true },
    socialConfig: {
      origin: 'http://localhost',
      clans: false,
      google: {
        url: (state) => 'https://identity.example.test/consent?state=' + encodeURIComponent(state),
        async exchange(code) {
          if (code !== 'consented') throw Error('Unknown test authorization')
          return { sub: 'returning-pilot', email: 'returning-pilot@example.test' }
        },
      },
    },
  })
  const launch = () =>
    playwright[browserName].launchPersistentContext(join(db.directory, 'browser'), {
      viewport,
      isMobile,
      hasTouch: isMobile,
    })
  let context: Awaited<ReturnType<typeof launch>> | undefined
  let site: Awaited<ReturnType<typeof openArenaSite>> | undefined
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const address = game.httpServer.address()
    if (!address || typeof address === 'string') throw Error('Missing arena listener')
    site = await openArenaSite('http://127.0.0.1:' + address.port, process.env.LOBBY_RELEASE_DIR)
    const { origin } = site
    context = await launch()
    const page = await context.newPage()
    await page.goto(origin)
    await page.getByRole('button', { name: 'Player profile', exact: true }).click()
    await page.getByRole('button', { name: 'Edit profile', exact: true }).click()
    await page.getByLabel('Username', { exact: true }).fill('returningpilot')
    await page.getByLabel('Display name', { exact: true }).fill('Returning Pilot')
    await page.getByLabel('Profile visibility').selectOption('public')
    await page.getByRole('button', { name: 'Save profile', exact: true }).click()
    await expect(page.getByLabel('Public profile link')).toHaveValue(
      origin + '/?profile=returningpilot',
    )
    await page.getByRole('button', { name: 'Close dialog', exact: true }).click()
    const [guest] = await db.sql<
      { account: string }[]
    >`select account from social_players where username='returningpilot'`
    if (!guest) throw Error('Missing original guest')
    // Use the normal progression ledger in the isolated schema to give migration something to retain.
    await db.repo.record({
      id: randomUUID(),
      account: guest.account,
      endedAt: new Date(),
      seconds: 320,
      food: 150,
      humans: 2,
      bots: 1,
      peak: 300,
      rank: 2,
      events: 1,
      species: [],
    })
    await db.repo.buy(guest.account, 'tidal-ink')
    await db.repo.equip(guest.account, 'tidal-ink', false)
    const before = await db.repo.profile(guest.account)
    expect(before.coins).toBeGreaterThan(0)
    expect(before.owned).toContain('tidal-ink')

    await page.route('https://identity.example.test/consent?**', async (route) => {
      const callback = new URL('/arena-net/social/google/callback', origin)
      callback.searchParams.set('state', new URL(route.request().url()).searchParams.get('state')!)
      callback.searchParams.set('code', 'consented')
      await route.fulfill({
        contentType: 'text/html',
        body: '<a href="' + callback.href + '">Consent</a>',
      })
    })
    await page.getByRole('button', { name: 'Register', exact: true }).click()
    await page.getByRole('button', { name: 'Register with Google', exact: true }).click()
    await page.getByRole('link', { name: 'Consent', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Registered account' })).toBeVisible()
    await context.close()
    context = undefined

    context = await launch()
    const returning = await context.newPage()
    const captures = process.env.STAGE10_SCREENSHOTS
    if (captures)
      await returning.addInitScript({
        content: 'globalThis.__name = (v) => v;(' + installBrowserProbe.toString() + ')();',
      })
    await returning.goto(origin)
    const duel = returning.getByRole('button', { name: 'Ranked Duel', exact: true })
    await expect(duel).toHaveAccessibleDescription(/Unranked · 1000/)
    await expect(returning.getByRole('button', { name: 'My account' })).toContainText(
      'Returning Pilot',
    )
    await expect(returning.getByLabel('Coins: ' + before.coins, { exact: true })).toBeVisible()
    await expect(returning.getByRole('button', { name: 'Tidal Ink' })).toBeVisible()
    if (captures) {
      await mkdir(captures, { recursive: true })
      const sizes = isMobile
        ? [
            [390, 844],
            [820, 1180],
          ]
        : [
            [1920, 1080],
            [1366, 768],
            [2560, 1440],
          ]
      for (const [width, height] of sizes) {
        await returning.setViewportSize({ width: width!, height: height! })
        await expect(returning.locator('canvas[data-observation="active"]')).toBeVisible()
        await returning.evaluate(async () => {
          await document.fonts.ready
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          )
        })
        expect(
          await returning.evaluate(
            () =>
              document.documentElement.scrollWidth === innerWidth &&
              document.documentElement.scrollHeight === innerHeight,
          ),
        ).toBe(true)
        await returning.screenshot({
          scale: 'css',
          path: join(captures, 'lobby-' + width + 'x' + height + '.png'),
        })
      }
      const sample = () =>
        returning.evaluate(async () => {
          const probe = window.arenaProbe!
          const canvas = document.querySelector('canvas')!
          const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
          const info = gl?.getExtension('WEBGL_debug_renderer_info')
          const started = performance.now(),
            draws = probe.draws,
            commits = probe.commits
          await new Promise((done) => setTimeout(done, 1000))
          return {
            elapsedMs: Math.round(performance.now() - started),
            draws: probe.draws - draws,
            reactCommits: probe.commits - commits,
            webgl: !!gl,
            renderer: info
              ? String(gl?.getParameter(info.UNMASKED_RENDERER_WEBGL))
              : gl
                ? 'WebGL'
                : 'Canvas 2D',
          }
        })
      const active = await sample()
      await returning.getByRole('button', { name: 'Battle Pass', exact: true }).click()
      await expect(returning.locator('canvas[data-observation="paused"]')).toBeAttached()
      const paused = await sample()
      expect(paused.draws).toBe(0)
      await returning.getByRole('button', { name: 'Close dialog' }).click()
      await expect(returning.locator('canvas[data-observation="active"]')).toBeAttached()
      const resumed = await sample()
      if (active.webgl) {
        expect(active.draws).toBeGreaterThan(0)
        expect(resumed.draws).toBeGreaterThan(0)
      }
      console.info(
        'Lobby renderer sample',
        JSON.stringify({ viewport: returning.viewportSize(), active, paused, resumed }),
      )
    }
    await duel.click()
    await expect(
      returning.getByRole('button', { name: 'Find Ranked Match', exact: true }),
    ).toBeEnabled()
    await expect(returning.getByLabel('Guest name')).toHaveCount(0)
    const response = await returning.request.get(origin + '/arena-net/social/me')
    expect(response.status()).toBe(200)
    expect(await response.json()).toMatchObject({
      registered: true,
      google: true,
      username: 'returningpilot',
    })
    expect(await db.sql`select id from profiles`).toEqual([{ id: guest.account }])
    expect(await db.sql`select account from identities`).toEqual([{ account: guest.account }])
    expect(await db.repo.profile(guest.account)).toEqual({
      ...before,
      seasons: { ...before.seasons, serverTime: expect.any(String) },
    })
  } finally {
    await context?.close()
    await site?.site.close()
    await game.multiplayer.gracefullyShutdown(false)
    await game.ranked?.close()
    await db.close()
  }
})
