import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import {
  chromium,
  webkit,
  devices,
  expect as browserExpect,
  type BrowserContext,
  type Page,
} from '@playwright/test'
import type { GuestProfile, HistoryPage, SocialMe } from '@mutant-io/shared'
import { verifyFollowedPlayers } from '../browser/spectator-camera.js'
import { rehearsalBrowserArgs } from './browser-certificate.js'

const origin = new URL(process.env.PLAYTEST_BASE_URL || 'https://localhost:18443')
assert.equal(origin.protocol, 'https:')
const expect = browserExpect.configure({ timeout: 20000 }),
  tag = 'qa' + randomBytes(5).toString('hex')
const desktop = await chromium.launch({ args: await rehearsalBrowserArgs(origin) })
const touch = await webkit.launch()
const host = await desktop.newContext({
    baseURL: origin.origin,
    viewport: { width: 1440, height: 900 },
  }),
  guest = await touch.newContext({
    baseURL: origin.origin,
    ...devices['iPhone 13'],
    viewport: { width: 390, height: 844 },
  }),
  observer = await desktop.newContext({
    baseURL: origin.origin,
    viewport: { width: 1280, height: 800 },
  })
const windowErrors: string[] = []
const pollingFailures: { path: string; cause: string; sinceNavigationMs: number }[] = []
await guest.exposeBinding('recordSocialWindowError', (_source, message: string) => {
  windowErrors.push(message)
})
await guest.addInitScript(() => {
  const record = Reflect.get(window, 'recordSocialWindowError') as (
    message: string,
  ) => Promise<void>
  window.addEventListener('error', (event) => void record(event.message))
  window.addEventListener('unhandledrejection', (event) => void record(String(event.reason)))
})
const [a, b, c] = await Promise.all([host.newPage(), guest.newPage(), observer.newPage()])
const pageErrors: string[] = []
let caughtWebKitProbes = 0
for (const page of [a, b, c]) {
  let navigatedAt = performance.now()
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) navigatedAt = performance.now()
  })
  page.on('requestfailed', (request) => {
    const path = new URL(request.url()).pathname
    if (path === '/arena-net/lobby/rooms' || path === '/arena-net/social/state')
      pollingFailures.push({
        path,
        cause: request.failure()?.errorText ?? 'unavailable',
        sinceNavigationMs: Math.round(performance.now() - navigatedAt),
      })
  })
  page.on('pageerror', (error) => {
    // WebKit reports the SDK's caught constructor probe even in fingerprinted production bundles.
    if (page === b && error.message === "Wrong protocol for WebSocket '[object Object]'")
      caughtWebKitProbes++
    else pageErrors.push(error.name + ': ' + error.message)
  })
}
const fresh = new Map<BrowserContext, string | null>([
  [host, tag + 'a'],
  [guest, tag + 'b'],
  [observer, null],
])
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
async function read<T>(ctx: BrowserContext, path: string): Promise<T> {
  const reply = await ctx.request.get('/arena-net/' + path)
  assert.equal(reply.status(), 200, path)
  return reply.json() as Promise<T>
}
async function openField(p: Page) {
  await button(p, 'Field network').click()
  await expect(button(p, 'Profile')).toBeVisible()
}
async function claim(p: Page, name: string) {
  await p.goto('/?playtest=internal')
  await openField(p)
  await button(p, 'Edit profile').click()
  await p.getByLabel('Username', { exact: true }).fill(name)
  await p.getByLabel('Display name', { exact: true }).fill(name)
  await p.getByLabel('Profile visibility').selectOption('public')
  await button(p, 'Save profile').click()
  await expect(p.getByLabel('Public profile link')).toHaveValue(origin.origin + '/?profile=' + name)
}
async function leaveIfPlaying(p: Page) {
  if (await button(p, 'Leave arena').isVisible()) await button(p, 'Leave arena').click()
}
async function wallet(ctx: BrowserContext) {
  const { coins, crystals, xp, owned, equipped, stats } = await read<GuestProfile>(
    ctx,
    'account/profile',
  )
  return { coins, crystals, xp, owned, equipped, stats }
}
// All three browser contexts are created empty within this process. Never clean up another identity.
async function retire(ctx: BrowserContext, expected: string | null) {
  const me = await ctx.request.get('/arena-net/social/me')
  if (me.status() === 401) return false
  assert.equal(me.status(), 200)
  const self = (await me.json()) as SocialMe
  assert.equal(self.registered, false)
  assert.ok(self.username === null || self.username === expected)
  const r = await ctx.request.post('/arena-net/social/auth/delete', {
    headers: { Origin: origin.origin, 'X-Mutant-Request': '1' },
    data: { confirmation: 'DELETE' },
  })
  assert.equal(r.status(), 200)
  assert.equal((await ctx.request.get('/arena-net/social/me')).status(), 401)
  return true
}
const runAt = new Date().toISOString()
let outcome: Record<string, unknown> | undefined
const failures: unknown[] = []
const sockets = new Set<string>()
for (const p of [a, b, c]) p.on('websocket', (s) => sockets.add(new URL(s.url()).protocol))
try {
  await Promise.all([claim(a, tag + 'a'), claim(b, tag + 'b')])
  const capabilities = await read<SocialMe>(host, 'social/me')
  await button(a, 'Account').click()
  await expect(a.getByRole('heading', { name: 'Guest account' })).toBeVisible()
  if (!capabilities.emailEnabled) {
    await button(a, 'Register guest').click()
    await expect(
      a.getByText(
        capabilities.googleEnabled
          ? /Email delivery is unavailable/
          : /New account registration is unavailable/,
      ),
    ).toBeVisible()
  }
  if (!capabilities.googleEnabled) await expect(button(a, 'Sign in with Google')).toHaveCount(0)
  if (!capabilities.clans) {
    await button(a, 'Clans').click()
    await expect(a.getByText(/Clans are disabled/)).toBeVisible()
  }
  const balances = await Promise.all([wallet(host), wallet(guest)])
  for (const page of [a, b]) {
    const response = await page.context().request.post('/arena-net/account/session', {
      headers: { Origin: origin.origin, 'X-Mutant-Request': '1' },
      data: {},
    })
    assert.equal(response.status(), 200)
    const cookieHeader = response
      .headersArray()
      .find((h) => h.name.toLowerCase() === 'set-cookie' && h.value.startsWith('mutant_guest='))
    assert.ok(cookieHeader, 'Missing session cookie on renewal')
    const attributes = cookieHeader.value
      .split(';')
      .slice(1)
      .map((part) => part.trim().toLowerCase())
    for (const required of ['secure', 'httponly', 'samesite=lax', 'path=/'])
      assert.ok(attributes.includes(required), 'Missing ' + required)
    assert.equal(
      await page.evaluate(() =>
        document.cookie.split(';').some((c) => c.trim().startsWith('mutant_guest=')),
      ),
      false,
    )
  }
  await b.goto('/?profile=' + tag + 'a')
  await expect(b.getByRole('heading', { name: tag + 'a', exact: true })).toBeVisible()
  await button(b, 'Close dialog').click()
  await openField(b)
  await button(a, 'Friends').click()
  await a.getByLabel('Find players').fill(tag + 'b')
  await button(a, 'Search').click()
  await button(a, 'Add friend').click()
  await button(b, 'Friends').click()
  await button(b, 'Accept friend').click()
  await button(a, 'Party').click()
  await button(a, 'Create party').click()
  await button(a, 'Invite to party').click()
  await button(b, 'Party').click()
  await button(b, 'Accept invitation').click()
  await button(a, 'Mark ready').click()
  await button(b, 'Mark ready').click()
  await expect(button(a, 'Reserve party arena')).toBeEnabled()
  let dropped = 0
  await b.route(
    '**/arena-net/account/ticket',
    (route) => {
      dropped++
      return route.abort()
    },
    { times: 1 },
  )
  await button(a, 'Reserve party arena').click()
  for (const p of [a, b])
    await expect(p.getByLabel('Connected players')).toHaveText('2', { timeout: 30000 })
  assert.equal(dropped, 1)
  const arena = (await a.getByLabel('Room ID').textContent())?.trim()
  assert.ok(arena)
  await expect(b.getByLabel('Room ID')).toHaveText(arena)
  await Promise.all([leaveIfPlaying(a), leaveIfPlaying(b)])
  await openField(a)
  await button(a, 'History').click()
  const match = a.getByText('Private practice ·', { exact: false })
  await expect(match).toBeVisible()
  await match.click()
  await expect(a.getByText('0 coins · 0 XP', { exact: true })).toBeVisible()
  for (const ctx of [host, guest]) {
    await expect
      .poll(async () => (await read<HistoryPage>(ctx, 'social/history?mode=private')).rows.length)
      .toBe(1)
    const [row] = (await read<HistoryPage>(ctx, 'social/history?mode=private')).rows
    assert.ok(row && row.mode === 'private' && row.coins === 0 && row.xp === 0)
  }
  assert.deepEqual(await Promise.all([wallet(host), wallet(guest)]), balances)
  await button(a, 'Close dialog').click()

  // Two playing seats fill the room. A third guest must remain a read-only viewer.
  await button(a, 'Create private room').click()
  await a.getByLabel('Human capacity').fill('2')
  await a.getByLabel('AI opponents').uncheck()
  await a.getByLabel('Allow spectators').check()
  const password = randomBytes(8).toString('hex')
  await a.getByLabel('Password (optional)').fill(password)
  await button(a, 'Create arena').click()
  await button(a, 'Room & invite').click()
  const invitation = new URL(await a.getByLabel('Invitation link').inputValue()),
    code = invitation.searchParams.get('room')
  assert.equal(invitation.origin, origin.origin)
  assert.ok(code)
  await button(a, 'Close dialog').click()
  await b.goto(invitation.href)
  const join = b.getByRole('dialog', { name: 'Join room' })
  await join.getByLabel('Room password').fill(password)
  await join.getByRole('button', { name: 'Join arena' }).click()
  await expect(a.getByLabel('Connected players')).toHaveText('2')

  await c.goto('/?playtest=internal')
  await openField(c)
  await button(c, 'Spectate').click()
  await c.getByLabel('Invitation code').fill(code)
  await c.getByLabel('Room password').fill(password)
  await button(c, 'Watch arena').click()
  const select = c.getByLabel('Follow player'),
    camera = c.getByRole('img', { name: /Spectator camera/ })
  await expect(select.locator('option')).toHaveCount(3)
  await verifyFollowedPlayers(c, select, camera)
  await select.selectOption({ index: 0 })
  const beforePan = await camera.getAttribute('viewBox')
  await camera.focus()
  await camera.press('ArrowRight')
  await expect.poll(() => camera.getAttribute('viewBox')).not.toBe(beforePan)
  await expect(a.getByLabel('Connected players')).toHaveText('2')
  await button(c, 'Exit spectator mode').click()
  await button(c, 'History').click()
  await expect(c.getByText('Completed matches appear here after death or departure.')).toBeVisible()
  await Promise.all([leaveIfPlaying(a), leaveIfPlaying(b)])
  await openField(a)
  await button(a, 'Edit profile').click()
  await a.getByLabel('Profile visibility').selectOption('private')
  await button(a, 'Save profile').click()
  await expect
    .poll(async () =>
      (await observer.request.get('/arena-net/social/profile?username=' + tag + 'a')).status(),
    )
    .toBe(404)
  if (pageErrors.length) console.error(JSON.stringify({ pollingFailures, windowErrors }))
  assert.deepEqual(pageErrors, [])
  assert.deepEqual(windowErrors, [])
  assert.deepEqual([...sockets], ['wss:'])
  outcome = {
    at: runAt,
    origin: origin.origin,
    desktop: desktop.version(),
    mobileWebKit: touch.version(),
    browserContexts: 3,
    publicShare: true,
    privateProfileHidden: true,
    friendAccepted: true,
    readyPartySeats: 2,
    accountTicketRetried: true,
    privateHistoryPerPlayer: 1,
    privateRewardDelta: 0,
    secureCookies: true,
    spectatorAtCapacity: true,
    viewerHistory: 0,
    viewerFollowSwitchAndPan: true,
    emailConfigured: capabilities.emailEnabled,
    googleConfigured: capabilities.googleEnabled,
    clansEnabled: capabilities.clans,
    pageErrors: pageErrors.length,
    uncaughtWindowErrors: windowErrors.length,
    caughtWebKitProbes,
  }
} catch (error) {
  failures.push(error)
}
let retired = 0
try {
  const exits = await Promise.allSettled([leaveIfPlaying(a), leaveIfPlaying(b)])
  for (const exit of exits) if (exit.status === 'rejected') failures.push(exit.reason)
  for (const [ctx, n] of fresh) {
    try {
      if (await retire(ctx, n)) retired++
    } catch (error) {
      failures.push(error)
    }
  }
} finally {
  await Promise.all([desktop.close(), touch.close()])
}
if (failures.length) throw new AggregateError(failures, 'Production social verification failed')
assert.ok(outcome)
assert.equal(retired, fresh.size)
console.info(JSON.stringify({ ...outcome, qaAccountsRetired: retired }))
