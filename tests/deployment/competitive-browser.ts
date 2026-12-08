import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect as browserExpect, type Page } from '@playwright/test'
import type { DirectoryView } from '@mutant-io/shared'
import { createGameServer } from '../../apps/server/src/server.js'
import { testDatabase } from '../../apps/server/test/database.js'
import { openArenaSite } from '../browser/arena-site.js'
import { rehearsalBrowserArgs } from './browser-certificate.js'

const local = process.argv.includes('--local')
const expect = browserExpect.configure({ timeout: 25000 })
const db = local ? await testDatabase() : undefined
if (local) process.env.NODE_ENV = 'production'
const game =
  db &&
  createGameServer({
    handleSignals: false,
    progression: db.service,
    arena: {
      rankedDuelEnabled: true,
      maxRooms: 2,
      capacity: 25,
    },
  })
let site: Awaited<ReturnType<typeof openArenaSite>> | undefined
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
try {
  if (game) {
    await game.multiplayer.listen(0, '127.0.0.1')
    const address = game.httpServer.address()
    assert(address && typeof address !== 'string')
    site = await openArenaSite('http://127.0.0.1:' + address.port, 'apps/client/dist')
  }
  const origin = new URL(site?.origin ?? process.env.PLAYTEST_BASE_URL ?? 'https://localhost:18443')
  if (!local) assert.equal(origin.protocol, 'https:')
  const directory = async () => {
    const r = await fetch(origin.origin + '/arena-net/lobby/rooms')
    assert.equal(r.status, 200)
    return (await r.json()) as DirectoryView
  }
  const lobby = await directory()
  assert.equal(lobby.rankedQueue, true)
  assert.deepEqual(lobby.competitiveModes, ['practice-duel'])
  assert(!lobby.duoQueue && !lobby.survivalQueue)
  assert.equal(lobby.humans, 0, 'Run the two-room smoke in a quiet window')
  browser = await chromium.launch({ args: await rehearsalBrowserArgs(origin) })
  const contexts = await Promise.all([
    browser.newContext({ viewport: { width: 1366, height: 768 } }),
    browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }),
  ])
  const pages = await Promise.all(contexts.map((context) => context.newPage()))
  const errors: string[] = []
  let publicGoogleSignIn = false
  for (const p of pages) p.on('pageerror', (e) => errors.push(e.name + ': ' + e.message))
  const screenshotDir = process.env.LOBBY_SCREENSHOTS
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true })
  await Promise.all(
    pages.map(async (p, index) => {
      const button = (name: string) => p.getByRole('button', { name, exact: true })
      await p.goto(origin.origin + '/?playtest=internal')
      await expect(button('Ranked Duel')).toHaveAccessibleDescription(/Sign in to compete/)
      await expect(button('Endless Arena')).toBeEnabled()
      await expect(p.getByRole('region', { name: 'Private Rooms' })).toBeVisible()
      for (const name of ['Duo Battle', 'Ranked Survival', 'Team Wars']) {
        await expect(button(name)).toBeDisabled()
        await expect(button(name)).toHaveAccessibleDescription(/Coming Soon/)
      }
      await expect(p.locator('canvas[data-observation="active"]')).toBeVisible()
      if (screenshotDir) {
        await p.evaluate(() => document.fonts.ready.then(() => undefined))
        await p.screenshot({
          path: join(screenshotDir, index === 0 ? 'lobby-desktop.png' : 'lobby-mobile.png'),
        })
      }
      await button('Register').click()
      await expect(p.getByRole('heading', { name: 'Guest account' })).toBeVisible()
      const me = await p.request.get(origin.origin + '/arena-net/social/me')
      assert.equal(me.status(), 200)
      const capabilities = (await me.json()) as {
        googleEnabled: boolean
        emailEnabled: boolean
        clans: boolean
      }
      if (capabilities.googleEnabled) await expect(button('Register with Google')).toBeVisible()
      if (capabilities.emailEnabled) await expect(button('Email verification link')).toBeVisible()
      if (!capabilities.googleEnabled && !capabilities.emailEnabled)
        await expect(p.getByText(/New account registration is unavailable/)).toBeVisible()
      await button('Close dialog').click()
      await button('Sign in').click()
      await expect(button('Sign in with email')).toBeVisible()
      if (capabilities.googleEnabled) await expect(button('Sign in with Google')).toBeVisible()
      if (capabilities.googleEnabled && !local && index === 0) {
        await button('Sign in with Google').click()
        await p.waitForURL((url) => url.origin === 'https://accounts.google.com', {
          timeout: 25000,
        })
        await expect(p.getByRole('textbox', { name: /email or phone/i })).toBeVisible()
        publicGoogleSignIn = true
        await p.goto(origin.origin + '/?playtest=internal')
      } else await button('Close dialog').click()
      for (const [destination, control] of [
        ['Player profile', 'Edit profile'],
        ['Friends', 'Search'],
        ['Party management', 'Create party'],
        ['Match history', 'Ranked Duel history'],
      ] as const) {
        await button(destination).click()
        await expect(button(control)).toBeVisible()
        await button('Close dialog').click()
      }
      await button('Clans').click()
      if (capabilities.clans) await expect(button('Search clans')).toBeVisible()
      else await expect(p.getByText(/Clans are disabled/)).toBeVisible()
      await button('Close dialog').click()
      await button('Collection').click()
      await expect(p.getByLabel('Coin balance')).toBeVisible()
      await expect(button('Inventory')).toHaveAttribute('aria-pressed', 'true')
      await button('Close dialog').click()
      await button('Shop').click()
      await expect(button('Cosmetics')).toHaveAttribute('aria-pressed', 'true')
      await expect(p.getByText('Field Scout', { exact: true })).toBeVisible()
      await button('Close dialog').click()
      await button('Leaderboards').click()
      await expect(p.getByLabel('Competitive leaderboard')).toBeVisible()
      await button('Close dialog').click()
      await button('Ranked Duel').click()
      await button('Find Ranked Match').click()
      await expect(p.getByLabel('Skill rating')).toHaveText('1000')
      await expect(p.getByText('Sign in to a verified account to queue.')).toBeVisible()
      await p.getByRole('button', { name: 'Leaderboard', exact: true }).click()
      await expect(p.getByLabel('Competitive leaderboard')).toBeVisible()
      await p.getByLabel('Close dialog').click()
      await button('Practice').click()
      await button('Start Practice').click()
      await expect(p.getByLabel('Duel competitors')).toContainText('Practice AI')
      await p.getByRole('button', { name: 'Ready to play' }).click()
      await expect(p.getByLabel('Round number')).toContainText('Round 1')
    }),
  )
  const ids = await Promise.all(pages.map((p) => p.getByLabel('Room ID').innerText()))
  assert.equal(new Set(ids).size, 2)
  await expect.poll(async () => (await directory()).humans).toBe(2)
  async function measure(p: Page) {
    await p.getByRole('button', { name: 'Split cell', exact: true }).click()
    await expect(p.getByLabel('Owned cells')).toHaveText('2')
    await p.keyboard.press('Shift+F3')
    const diag = p.getByRole('complementary', { name: 'Network diagnostics' })
    const metric = (label: string) =>
      diag
        .locator('div')
        .filter({ has: p.getByText(label, { exact: true }) })
        .locator('dd')
        .innerText()
    await expect.poll(async () => parseInt(await metric('WebSocket RTT'))).toBeGreaterThanOrEqual(0)
    return { fps: await metric('Client frames'), rtt: await metric('WebSocket RTT') }
  }
  const samples = await Promise.all(pages.map(measure))
  await Promise.all(pages.map((p) => p.getByRole('button', { name: 'Leave arena' }).click()))
  await expect.poll(async () => (await directory()).humans).toBe(0)
  assert.deepEqual(errors, [])
  console.log(
    JSON.stringify({
      origin: origin.origin,
      rooms: 2,
      connectedBrowserPlayers: 2,
      practiceAi: 2,
      rankedLobby: true,
      publicGoogleSignIn,
      samples,
      pageErrors: errors.length,
    }),
  )
} finally {
  await browser?.close()
  await site?.site.close()
  await game?.multiplayer.gracefullyShutdown(false)
  await game?.ranked?.close()
  await db?.close()
}
