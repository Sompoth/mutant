/**
 * Stage 10 production verification with two independent browsers.
 *
 *   tsx tests/deployment/stage10-production.ts            plays, earns, claims, buys and captures
 *   tsx tests/deployment/stage10-production.ts --after    reloads the saved desktop session after a restart
 *
 * PLAYTEST_BASE_URL selects the origin. STAGE10_STATE names a private file for the desktop
 * session; it holds a guest credential, so keep it outside the repository and delete it afterwards.
 * Prints only session digests, never the credential.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect as browserExpect, type BrowserContext, type Page } from '@playwright/test'

const expect = browserExpect.configure({ timeout: 25000 })
const origin = new URL(process.env.PLAYTEST_BASE_URL ?? 'https://playmutant.io').origin
const after = process.argv.includes('--after')
const stateFile = process.env.STAGE10_STATE
assert(stateFile, 'Set STAGE10_STATE to a private file path.')
const shots = 'docs/screenshots/stage-10-production'
await mkdir(shots, { recursive: true })
const results: Record<string, unknown> = { origin, phase: after ? 'after-restart' : 'live' }
const failures: string[] = []
const browser = await chromium.launch()

const button = (p: Page, name: string, exact = true) => p.getByRole('button', { name, exact })
const hub = (p: Page, name: string) =>
  p.getByRole('navigation', { name: 'Player hub' }).getByRole('button', { name })
const dialog = (p: Page, name: string) => p.getByRole('dialog', { name })
async function step(p: Page, name: string, run: () => Promise<void>) {
  try {
    await run()
    await p.screenshot({ path: join(shots, name + '.png') })
  } catch (e) {
    failures.push(name + ': ' + (e as Error).message.split('\n')[0])
    await p.screenshot({ path: join(shots, name + '-FAILED.png') }).catch(() => {})
  }
  for (let i = 0; i < 3; i++) {
    const close = button(p, 'Close dialog').first()
    if (await close.isVisible().catch(() => false)) await close.click()
    else break
  }
}
async function digestOf(context: BrowserContext) {
  const secret = (await context.cookies(origin)).find((c) => c.name === 'mutant_guest')?.value
  return secret ? createHash('sha256').update(secret).digest('hex') : null
}
async function wallet(p: Page) {
  const coins = p.getByLabel('Currency balances').getByLabel(/^Coins: \d+$/)
  await expect(coins).toBeVisible()
  return Number((await coins.getAttribute('aria-label'))!.replace(/[^\d]/g, ''))
}
async function playLife(p: Page, seconds: number, layout: string) {
  await button(p, 'Quick Play').click()
  await expect(p.getByLabel('Owned cells')).toHaveText(/^[1-9]/, { timeout: 30000 })
  const box = (await p.getByLabel('Online arena controls').boundingBox())!
  const cx = box.x + box.width / 2,
    cy = box.y + box.height / 2,
    r = Math.min(box.width, box.height) * 0.35
  const end = Date.now() + seconds * 1000
  let a = 0
  let captured = false
  while (Date.now() < end) {
    a += 0.08
    await p.mouse.move(cx + Math.cos(a) * r, cy + Math.sin(a * 0.7) * r)
    await p.waitForTimeout(100)
    if (!captured && Date.now() > end - (seconds * 1000) / 2) {
      captured = true
      await p.screenshot({ path: join(shots, layout + '-02-arena.png') })
    }
    // A death returns the player to a respawn choice; the life is finalized either way.
    if (
      !(await p
        .getByLabel('Owned cells')
        .isVisible()
        .catch(() => false))
    )
      break
  }
  const food = await p
    .getByLabel('Food eaten')
    .textContent()
    .catch(() => null)
  const leave = button(p, 'Leave arena')
  if (await leave.isVisible().catch(() => false)) await leave.click()
  await expect(button(p, 'Quick Play')).toBeVisible({ timeout: 30000 })
  return food
}

try {
  if (after) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      storageState: stateFile,
    })
    const page = await context.newPage()
    const before = JSON.parse(await readFile(stateFile + '.expect.json', 'utf8')) as {
      coins: number
      item: string | null
    }
    await page.goto(origin)
    await step(page, 'desktop-20-after-restart', async () => {
      results.coins = await wallet(page)
      assert.equal(results.coins, before.coins, 'coin balance after restart')
      if (before.item) {
        await hub(page, 'Collection').click()
        await expect(
          page.getByRole('button', { name: 'Unequip ' + before.item, exact: true }),
        ).toBeVisible()
      }
    })
    results.digest = await digestOf(context)
    await context.close()
  } else {
    const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const mobile = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 2,
    })
    const a = await desktop.newPage()
    const b = await mobile.newPage()
    await Promise.all([a.goto(origin), b.goto(origin)])
    // A first visit has no guest profile until the player plays or opens the shop.
    await step(a, 'desktop-01-lobby', async () => {
      await expect(button(a, 'Ranked Duel')).toBeVisible()
      await expect(a.getByText('Genesis').first()).toBeVisible()
    })
    await step(b, 'mobile-01-lobby', async () => {
      await expect(button(b, 'Quick Play')).toBeVisible()
    })
    // Both guests play in the public arena at the same time.
    const [foodA] = await Promise.all([
      playLife(a, 150, 'desktop'),
      playLife(b, 40, 'mobile').catch((e: Error) => {
        failures.push('mobile life: ' + e.message.split('\n')[0])
      }),
    ])
    results.foodEaten = foodA
    await a.goto(origin)
    results.coinsAfterLife = await wallet(a)
    await step(a, 'desktop-03-login-reward', async () => {
      await hub(a, 'Missions').click()
      const d = dialog(a, 'Missions')
      await d.getByRole('button', { name: 'Login rewards', exact: true }).click()
      const collect = d.getByRole('button', { name: /^Collect day \d+ reward$/ })
      if (await collect.isEnabled().catch(() => false)) await collect.click()
      await expect(d.getByRole('button', { name: 'Collected today' })).toBeVisible()
    })
    await step(a, 'desktop-04-missions', async () => {
      await hub(a, 'Missions').click()
      const d = dialog(a, 'Missions')
      await d.getByRole('button', { name: 'Daily', exact: true }).click()
      const all = d.getByRole('button', { name: /^Claim all \(\d+\)$/ })
      results.missionsClaimable = (await all.count()) ? await all.first().textContent() : 0
      if ((await all.count()) && (await all.first().isEnabled())) await all.first().click()
      await expect(d.getByRole('region', { name: 'Today', exact: true })).toBeVisible()
    })
    await step(a, 'desktop-05-battle-pass', async () => {
      await hub(a, 'Battle Pass').click()
      const d = dialog(a, 'Battle Pass')
      await expect(d).toContainText(/Tier \d+/)
      await expect(d).toContainText('Reached tiers unlock as soon as premium is added')
      const all = d.getByRole('button', { name: /^Claim all \(\d+\)$/ })
      if ((await all.count()) && (await all.first().isEnabled())) {
        results.passClaimed = await all.first().textContent()
        await all.first().click()
        await expect(d.getByRole('button', { name: 'Nothing to claim' })).toBeVisible()
      }
    })
    await a.goto(origin)
    results.coinsBeforePurchase = await wallet(a)
    let bought: string | null = null
    await step(a, 'desktop-06-shop-purchase', async () => {
      await hub(a, 'Shop').click()
      const d = dialog(a, 'Shop')
      await expect(d.getByText('Featured', { exact: true })).toBeVisible()
      const catalog = d.getByRole('region', { name: 'Catalog' })
      const items = catalog.getByRole('button', { name: /, Common / })
      for (let i = 0; i < (await items.count()) && !bought; i++) {
        const label =
          (await items.nth(i).getAttribute('aria-label')) ?? (await items.nth(i).textContent())
        await items.nth(i).click()
        const buy = d.getByRole('button', { name: /^Buy for \d+ coins?$/ })
        if (!(await buy.isVisible().catch(() => false)) || !(await buy.isEnabled())) continue
        await buy.click()
        await d.getByRole('button', { name: 'Confirm purchase' }).click()
        await expect(d.getByText(/^Purchased .+\. It is in your inventory\.$/)).toBeVisible()
        bought = (label ?? '').split(',')[0]!.trim()
        await d.getByRole('button', { name: 'Equip', exact: true }).click()
        await expect(d.getByText('Owned · Equipped')).toBeVisible()
      }
      assert(bought, 'No Common design was affordable.')
    })
    results.purchased = bought
    await a.goto(origin)
    results.coinsAfterPurchase = await wallet(a)
    await step(a, 'desktop-07-inventory', async () => {
      await hub(a, 'Collection').click()
      if (bought)
        await expect(
          a.getByRole('button', { name: 'Unequip ' + bought, exact: true }),
        ).toBeVisible()
    })
    await step(a, 'desktop-08-featured-events', async () => {
      await a.getByRole('button', { name: 'Featured events' }).first().click()
      await expect(
        dialog(a, 'Featured events').getByRole('region', { name: 'Active events' }),
      ).toBeVisible()
    })
    await step(a, 'desktop-09-season', async () => {
      await a.getByRole('button', { name: 'View season progression' }).click()
      await expect(dialog(a, 'Seasons')).toContainText(/Level \d+/)
    })
    await step(a, 'desktop-10-ranked-gate', async () => {
      await button(a, 'Ranked Duel').click()
      await button(a, 'Find Ranked Match').click()
      await expect(a.getByText('Sign in to a verified account to queue.')).toBeVisible()
    })
    await a.goto(origin)
    await step(a, 'desktop-11-google-redirect', async () => {
      await button(a, 'Account and sign-in options').click()
      await button(a, 'Sign in with Google').click()
      await a.waitForURL(/accounts\.google\.com/, { timeout: 30000 })
      const url = new URL(a.url())
      results.googleRedirect = {
        host: url.host,
        clientIdPresent: /client_id=|client_id%3D/.test(a.url()),
        redirectsToSite: decodeURIComponent(a.url()).includes(origin + '/social/google/callback'),
      }
    })
    await a.goto(origin)
    for (const [name, open] of [
      ['mobile-12-battle-pass', () => hub(b, 'Battle Pass').click()],
      ['mobile-13-missions', () => hub(b, 'Missions').click()],
      ['mobile-14-shop', () => hub(b, 'Shop').click()],
    ] as const)
      await step(b, name, async () => {
        await open()
        await expect(b.getByRole('dialog').first()).toBeVisible()
      })
    await desktop.storageState({ path: stateFile })
    await writeFile(
      stateFile + '.expect.json',
      JSON.stringify({ coins: results.coinsAfterPurchase, item: bought }),
    )
    results.digests = { desktop: await digestOf(desktop), mobile: await digestOf(mobile) }
    await desktop.close()
    await mobile.close()
  }
} finally {
  await browser.close()
}
results.failures = failures
console.log(JSON.stringify(results, null, 2))
if (failures.length) process.exitCode = 1
