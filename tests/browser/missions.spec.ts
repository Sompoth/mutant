import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { loginWheelById } from '@mutant-io/game-config'
import { Arena } from '@mutant-io/simulation'
import { createGameServer } from '../../apps/server/src/server.js'
import { ProgressionService } from '../../apps/server/src/progression/service.js'
import type { LifeReceipt } from '../../apps/server/src/progression/contracts.js'
import {
  reconcile,
  reconcileMissionRewards,
  reconcileSeasonXp,
} from '../../apps/server/src/progression/schema.js'
import { testDatabase } from '../../apps/server/test/database.js'
import { openArenaSite } from './arena-site.js'

/** Set MISSION_SCREENSHOTS to a directory to keep the review captures. */
async function capture(page: Page, name: string, info: TestInfo) {
  const dir = process.env.MISSION_SCREENSHOTS
  if (dir) await mkdir(resolve(dir), { recursive: true })
  await page.screenshot({ path: dir ? resolve(dir, name) : info.outputPath(name) })
}
const day = 86_400_000
const life = (account: string, endedAt: Date, patch: Partial<LifeReceipt> = {}): LifeReceipt => ({
  id: randomUUID(),
  account,
  mode: 'public',
  endedAt,
  startedAtMs: endedAt.getTime() - 60_000,
  seconds: 60,
  activeSeconds: 60,
  food: 10,
  humans: 0,
  bots: 0,
  peak: 40,
  rank: 4,
  events: 0,
  species: [],
  ...patch,
})
async function fits(page: Page) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true)
}

test('shows, claims and resets daily, weekly, season and login rewards and dates achievements', async ({
  page,
  browser,
  isMobile,
}, info) => {
  test.setTimeout(120_000)
  const today = Date.parse(new Date().toISOString().slice(0, 10))
  let clock = new Date(today + 10 * 3600_000)
  const db = await testDatabase(() => clock)
  const directory = await mkdtemp(join(tmpdir(), 'mutant-missions-browser-'))
  const service = new ProgressionService(db.repo, directory, false)
  const game = createGameServer({ handleSignals: false, progression: service })
  const otherContext = await browser.newContext({
    viewport: page.viewportSize()!,
    isMobile,
    hasTouch: isMobile,
  })
  let site: Awaited<ReturnType<typeof openArenaSite>> | undefined
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const addr = game.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('Missing missions listener')
    site = await openArenaSite('http://127.0.0.1:' + addr.port, process.env.LOBBY_RELEASE_DIR)
    const key = await db.repo.session(),
      owner = await db.repo.authenticate(key)
    // Five lives yesterday make today's daily set a regular one. One strong life completes it.
    for (let i = 0; i < 5; i++)
      await db.repo.record(
        life(owner, new Date(clock.getTime() - day - i * 60_000), {
          seconds: 20,
          activeSeconds: 20,
        }),
      )
    await db.repo.record(
      life(owner, clock, {
        seconds: 3600,
        activeSeconds: 3600,
        food: 3200,
        bots: 60,
        peak: 2000,
        events: 6,
        eventKinds: [
          'golden-rain',
          'golden-rain',
          'treasure-zone',
          'world-boss',
          'portals',
          'king-arena',
        ],
        species: ['predator', 'titan', 'spiky', 'phantom'],
        abilityCasts: 12,
        counters: 10,
        bestMulti: 2,
      }),
    )
    const before = await db.repo.missions(owner)
    const ready = [...before.daily, ...before.weekly, ...before.seasonal, ...before.event].filter(
      (m) => m.state === 'complete',
    )
    expect(before.daily.map((m) => m.state)).toEqual([
      'complete',
      'complete',
      'complete',
      'complete',
    ])
    const wallet = (await db.repo.profile(owner)).coins
    for (const context of [page.context(), otherContext])
      await context.addCookies([{ name: 'mutant_guest', value: key, url: site.origin }])

    await page.goto(site.origin)
    const rail = page.getByRole('complementary', { name: 'Field activity' })
    await expect(rail.getByText('4 ready')).toBeVisible()
    await expect(rail.getByRole('button', { name: 'Spin the daily wheel' })).toBeVisible()
    await expect(rail.locator('.mission-progress li')).toHaveCount(3)
    await rail.getByRole('button', { name: 'View all missions' }).click()
    const dialog = page.getByRole('dialog', { name: 'Missions' })
    const todays = dialog.getByRole('region', { name: 'Today' })
    await expect(todays.locator('.mission-card')).toHaveCount(4)
    await expect(
      dialog.getByRole('button', { name: 'Daily', exact: true }),
    ).toHaveAccessibleDescription('4 ready')
    await expect(dialog.locator('.mission-note time')).toHaveText(/^\d+h \d+m remaining$/)
    await fits(page)
    await capture(page, info.project.name + '-missions-daily.png', info)

    // Keyboard claim of the first daily mission.
    const first = before.daily[0]!
    await todays.getByRole('button', { name: 'Claim ' + first.name }).focus()
    await page.keyboard.press('Enter')
    await expect(dialog.getByText('Reward claimed.')).toBeVisible()
    await expect(todays.locator('.mission-claimed')).toHaveCount(1)

    // Claim All races a second browser on the same account. Each reward is paid once.
    const other = await otherContext.newPage()
    await other.goto(site.origin)
    const claimAll = dialog.getByRole('button', { name: 'Claim all (' + (ready.length - 1) + ')' })
    await expect(claimAll).toBeEnabled()
    const [, raced] = await Promise.all([
      claimAll.click(),
      other.evaluate(() =>
        fetch('/arena-net/account/mission-claim-all', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Mutant-Request': '1' },
          body: '{}',
        }).then((r) => r.status),
      ),
    ])
    expect(raced).toBe(200)
    await expect(dialog.getByText(/^Claimed \d+ mission rewards?\.$/)).toBeVisible()
    await expect(todays.locator('.mission-claimed')).toHaveCount(4)
    await expect
      .poll(async () => (await db.repo.profile(owner)).coins)
      .toBe(wallet + ready.reduce((sum, m) => sum + m.coins, 0))

    await dialog.getByRole('button', { name: 'Weekly', exact: true }).click()
    await expect(
      dialog.getByRole('region', { name: 'Weekly challenges' }).locator('.mission-card'),
    ).toHaveCount(3)
    await expect(dialog.getByRole('region', { name: 'Featured event' })).toContainText('events')
    await expect(dialog.locator('.mission-note time')).toHaveText(
      /^\d+d \d+h remaining$|^\d+h \d+m remaining$/,
    )
    await dialog.getByRole('button', { name: 'Season', exact: true }).click()
    const season = dialog.getByRole('region', { name: 'Season challenges' })
    await expect(season.locator('.mission-card')).toHaveCount(2)
    await expect(season).toContainText('60 / 250')

    await dialog.getByRole('button', { name: 'Login rewards', exact: true }).click()
    const login = dialog.getByRole('region', { name: 'Daily wheel' })
    await login.getByRole('button', { name: 'Spin the wheel' }).click()
    await expect(login.getByRole('button', { name: 'Spun today' })).toBeDisabled()
    await expect(login.getByText(/^Today: /)).toBeVisible({ timeout: 6000 })
    await fits(page)
    await capture(page, info.project.name + '-missions-login.png', info)
    // A repeated claim, even with a forged date, pays nothing more.
    const repeats = await other.evaluate(async () => {
      const post = (body: object) =>
        fetch('/arena-net/account/login-claim', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Mutant-Request': '1' },
          body: JSON.stringify(body),
        }).then((r) => r.status)
      return [await post({}), await post({ day: '2099-01-01' })]
    })
    expect(repeats).toEqual([200, 400])

    await dialog.getByRole('button', { name: 'Achievements', exact: true }).click()
    const achievements = dialog.getByRole('region', { name: 'Achievements', exact: true })
    await expect(
      achievements.locator('.achievement-earned').filter({ hasText: 'First Bite' }),
    ).toContainText('Earned')
    await expect(achievements.locator('.achievement-hidden').first()).toContainText(
      'Hidden achievement',
    )
    await fits(page)
    await capture(page, info.project.name + '-missions-achievements.png', info)
    await page.getByRole('button', { name: 'Close dialog' }).click()
    await expect(rail.getByRole('button', { name: 'Daily wheel spun' })).toBeVisible()

    const wheelCoins = async () => {
      const [spin] = await db.sql`select prize from login_claims where account=${owner}`
      const prize = loginWheelById.get(String(spin?.prize))?.prize
      return prize?.kind === 'coins' ? prize.coins : 0
    }
    // The next UTC day brings new missions and another spin.
    clock = new Date(today + day + 5_000)
    await page.reload()
    await expect(rail.getByRole('button', { name: 'Spin the daily wheel' })).toBeVisible()
    await expect(rail.getByText(/ready$/)).toHaveCount(0)
    await rail.getByRole('button', { name: 'View all missions' }).click()
    const next = page.getByRole('dialog', { name: 'Missions' })
    await expect(
      next.getByRole('region', { name: 'Today' }).locator('.mission-active'),
    ).toHaveCount(4)
    expect((await db.repo.profile(owner)).coins).toBe(
      wallet + ready.reduce((sum, m) => sum + m.coins, 0) + (await wheelCoins()),
    )
    expect(await reconcile(db.sql)).toEqual([])
    expect(await reconcileSeasonXp(db.sql)).toEqual([])
    expect(await reconcileMissionRewards(db.sql)).toEqual([])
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

test('announces a completed mission during a public life without covering the arena or saving early', async ({
  page,
}, info) => {
  test.setTimeout(90_000)
  const clock = () => new Date()
  const db = await testDatabase(clock)
  const directory = await mkdtemp(join(tmpdir(), 'mutant-mission-notice-'))
  const service = new ProgressionService(db.repo, directory, false)
  const world = new Arena(41, 0)
  const game = createGameServer({
    handleSignals: false,
    progression: service,
    arena: { createWorld: () => world, populationTarget: 0, graceSeconds: 3 },
  })
  let site: Awaited<ReturnType<typeof openArenaSite>> | undefined
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const addr = game.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('Missing notice listener')
    site = await openArenaSite('http://127.0.0.1:' + addr.port, process.env.LOBBY_RELEASE_DIR)
    // Find a new guest whose first-day set includes the nutrient mission.
    let key = '',
      owner = '',
      forage
    for (let i = 0; i < 24 && !forage; i++) {
      key = await db.repo.session()
      owner = await db.repo.authenticate(key)
      forage = (await db.repo.profile(owner)).missions.find((m) => m.mission === 'forage')
    }
    expect(forage).toBeTruthy()
    // An earlier life today left the mission two nutrients short.
    await db.repo.record(life(owner, new Date(Date.now() - 60_000), { food: forage!.target - 2 }))
    await page.context().addCookies([{ name: 'mutant_guest', value: key, url: site.origin }])
    await page.goto(site.origin)
    await page.getByRole('button', { name: 'Quick Play' }).click()
    const out = (label: string) => page.locator('output[aria-label="' + label + '"]')
    await expect(out('Owned cells')).toHaveText('1', { timeout: 15_000 })
    const toasts = page.getByRole('list', { name: 'Mission notices' })
    // Nutrients placed on the player's cell are eaten by the host simulation.
    await expect
      .poll(
        async () => {
          const player = [...world.players.values()][0]
          const cell = player && [...player.cells][0]
          if (cell) {
            world.addFood({ x: cell.x + 4, y: cell.y })
            world.addFood({ x: cell.x - 4, y: cell.y })
          }
          return toasts.count()
        },
        { timeout: 20_000 },
      )
      .toBe(1)
    await expect(toasts).toContainText('Mission complete ' + forage!.name)
    // The notice sits below the player, clear of the HUD readouts and the action bar.
    const box = (await toasts.boundingBox())!,
      viewport = page.viewportSize()!
    expect(box.y).toBeGreaterThan(viewport.height / 2 + 40)
    for (const label of ['Player mass', 'Food eaten']) {
      const hud = (await out(label).boundingBox())!
      expect(box.y > hud.y + hud.height || box.y + box.height < hud.y).toBe(true)
    }
    const split = (await page
      .getByRole('button', { name: /^Split/ })
      .first()
      .boundingBox())!
    const radar = await page.locator('.radar').boundingBox()
    if (radar)
      expect(
        box.x + box.width <= radar.x ||
          box.y >= radar.y + radar.height ||
          box.y + box.height <= radar.y,
      ).toBe(true)
    expect(box.y + box.height).toBeLessThanOrEqual(split.y)
    await capture(page, info.project.name + '-mission-notice.png', info)
    // Nothing is saved until the life ends.
    expect((await db.repo.profile(owner)).missions.find((m) => m.key === forage!.key)?.state).toBe(
      'active',
    )
    await expect(toasts).toHaveCount(0, { timeout: 8_000 })
  } finally {
    await page.close()
    await site?.site.close()
    await game.multiplayer.gracefullyShutdown(false)
    await service.outbox.close()
    await rm(directory, { recursive: true, force: true })
    await db.close()
  }
})
