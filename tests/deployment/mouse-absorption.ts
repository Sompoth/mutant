import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium, expect } from '@playwright/test'
import { arenaConfig } from '@mutant-io/game-config'
import { rehearsalBrowserArgs } from './browser-certificate.js'
import { observeDraws, type DuelDraw } from '../performance/duel-render-probe.js'

/** Compare the exact two cells drawn in each frame with their latest delivered server poses. */
function observedCoverage(frames: DuelDraw[]) {
  let matchedFrames = 0,
    unsupportedFrames = 0,
    longestMs = 0,
    baseRatioPairs = 0,
    baseRatioInsideReach = 0
  let closest: {
    tick: number
    massRatio: number
    distance: number
    reach: number
    gap: number
  } | null = null
  let ongoing = new Map<string, number>()
  for (const frame of frames) {
    const rival = frame.rival
    const next = new Map<string, number>()
    let matched = false
    if (rival?.snapshot)
      for (const own of frame.cells) {
        const confirmed = own.snapshot
        if (!confirmed) continue
        matched = true
        const drawnInside =
          Math.hypot(own.rendered.x - rival.rendered.x, own.rendered.y - rival.rendered.y) <=
          own.rendered.radius - arenaConfig.consumeDepth * rival.rendered.radius
        const distance = Math.hypot(confirmed.x - rival.snapshot.x, confirmed.y - rival.snapshot.y)
        const reach = confirmed.radius - arenaConfig.consumeDepth * rival.snapshot.radius
        const gap = distance - reach
        // A public trace can measure base mass and geometry. Defense and exact host ticks need host evidence.
        const massRatio = confirmed.mass / rival.snapshot.mass
        if (massRatio >= arenaConfig.consumeRatio) {
          baseRatioPairs++
          if (gap <= 0) baseRatioInsideReach++
          if (!closest || gap < closest.gap)
            closest = { tick: frame.tick, massRatio, distance, reach, gap }
        }
        if (!drawnInside || gap <= 0) continue
        const pair = confirmed.id + '/' + rival.snapshot.id
        const since = ongoing.get(pair) ?? frame.t
        next.set(pair, since)
        longestMs = Math.max(longestMs, frame.t - since)
      }
    if (matched) matchedFrames++
    if (next.size) unsupportedFrames++
    ongoing = next
  }
  return {
    matchedFrames,
    unsupportedFrames,
    longestMs: Math.round(longestMs),
    baseRatioPairs,
    baseRatioInsideReach,
    closest,
  }
}

if (process.argv.includes('--analyze-trace')) {
  const path = process.argv[process.argv.indexOf('--analyze-trace') + 1]
  assert.ok(path, 'Supply a previously recorded public-mouse.json')
  const saved = JSON.parse(await readFile(path, 'utf8')) as { frames: DuelDraw[] }
  assert.ok(Array.isArray(saved.frames), 'Missing recorded draws')
  console.info(JSON.stringify(observedCoverage(saved.frames)))
  process.exit(0)
}

const origin = new URL(process.env.PLAYTEST_BASE_URL ?? 'https://localhost:18443')
assert.equal(origin.protocol, 'https:')
const output = process.env.DUEL_TRACE_DIR ?? '.tools/duel-browser'
await mkdir(output, { recursive: true })
const password = randomBytes(16).toString('hex')
const browser = await chromium.launch({
  args: [
    ...(await rehearsalBrowserArgs(origin)),
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
  ],
})
try {
  const contexts = await Promise.all(
    [0, 1].map(() => browser.newContext({ viewport: { width: 1100, height: 700 } })),
  )
  if (process.argv.includes('--low'))
    await Promise.all(
      contexts.map((context) =>
        context.addInitScript(() => {
          localStorage.setItem('mutant.presentation.v1', JSON.stringify({ quality: 'low' }))
        }),
      ),
    )
  const [a, b] = await Promise.all(contexts.map((c) => c.newPage()))
  assert(a && b)
  await a.goto(origin.origin)
  await a.getByLabel('Guest name').fill('Field observer')
  await a.getByRole('button', { name: 'Create private room' }).click()
  await a.getByLabel('AI opponents').check()
  await a.getByLabel('Human capacity').fill(process.env.DUEL_CAPACITY ?? '12')
  await a.getByLabel('Password (optional)').fill(password)
  await a.getByRole('button', { name: 'Create arena' }).click()
  await a.getByRole('button', { name: 'Room & invite' }).click()
  const invite = await a.getByLabel('Invitation link').inputValue()
  await a.getByRole('button', { name: 'Close dialog' }).click()
  await b.goto(invite)
  const dialog = b.getByRole('dialog', { name: 'Join room' })
  await dialog.getByLabel('Guest name').fill('Field witness')
  await dialog.getByLabel('Room password').fill(password)
  await dialog.getByRole('button', { name: 'Join arena' }).click()
  const roomId = await a.getByLabel('Room ID').textContent()
  assert(roomId)
  await expect(b.getByLabel('Room ID')).toHaveText(roomId, { timeout: 30000 })
  await expect(a.getByLabel('Connected players')).toHaveText('2', { timeout: 30000 })
  const [hunter, peer] = await Promise.all([observeDraws(a), observeDraws(b)])
  await a.bringToFront()
  await a.getByLabel('Online arena controls').focus()
  if (process.argv.includes('--sparring')) {
    // Two normal guests converge for one warm-up split. Strict acceptance only counts the separately tracked AI.
    const until = Date.now() + 35000
    let split = false
    await b.getByLabel('Online arena controls').focus()
    while (Date.now() < until) {
      const [own, friend] = await Promise.all([
        a.evaluate(() => window.duelTrace.fieldState()),
        b.evaluate(() => window.duelTrace.fieldState()),
      ])
      if (!own.count || !friend.count || own.mass >= 105) break
      const positions = await Promise.all([
        a.evaluate((p) => window.duelTrace.screen(p), friend.center),
        b.evaluate((p) => window.duelTrace.screen(p), own.center),
      ])
      await Promise.all([
        a.mouse.move(positions[0]!.x, positions[0]!.y),
        b.mouse.move(positions[1]!.x, positions[1]!.y),
      ])
      if (
        !split &&
        Math.hypot(own.center.x - friend.center.x, own.center.y - friend.center.y) < 260
      ) {
        await b.keyboard.press('Space')
        split = true
      }
      await wait(100)
    }
    const respawn = b.getByRole('button', { name: 'Play again' })
    if (await respawn.isVisible()) await respawn.click({ timeout: 600 }).catch(() => undefined)
    await a.bringToFront()
    await a.getByLabel('Online arena controls').focus()
  }
  const intercept = process.argv.includes('--intercept')
  const deadline = Date.now() + Number(process.env.DUEL_SECONDS ?? 180) * 1000
  const targets = new Set<number>(),
    splits = new Set<number>(),
    frames: DuelDraw[] = []
  let lastDash = 0,
    dashPresses = 0,
    lastStatus = 0,
    lastShop = 0,
    trackedAt = 0,
    last = 0,
    kills = 0,
    maxMass = 0
  while (Date.now() < deadline) {
    const state = await a.evaluate(
      ({ peer, intercept }) => window.duelTrace.choose(peer, intercept),
      { peer, intercept },
    )
    if (!state) {
      const again = a.getByRole('button', { name: 'Play again' })
      if (await again.isVisible()) await again.click({ timeout: 900 }).catch(() => undefined)
      await wait(110)
      continue
    }
    const close = a.getByLabel('Close ability choices')
    if (intercept && state.shop && Date.now() - lastShop > 1800) {
      lastShop = Date.now()
      if (!(await close.isVisible()))
        await a
          .getByRole('button', { name: 'Ability shop', exact: true })
          .click({ timeout: 550 })
          .catch(() => undefined)
      const pack = a.getByRole('button', { name: state.shop, exact: true })
      if ((await pack.isVisible()) && (await pack.isEnabled()))
        await pack.click({ timeout: 550 }).catch(() => undefined)
    }
    if (await close.isVisible()) await a.keyboard.press('Escape')
    maxMass = Math.max(maxMass, state.mass)
    kills = Math.max(kills, state.eats)
    if (state.bot) targets.add(state.aim)
    if (last !== state.aim) {
      trackedAt = Date.now()
      last = state.aim
    }
    const pos = await a.evaluate(({ aim, bot, point }) => {
      window.duelTrace.target = bot ? aim : 0
      document.querySelector<HTMLCanvasElement>('.arena-surface canvas')!.dataset.profileRival =
        String(window.duelTrace.target)
      return point ? window.duelTrace.screen(point) : window.duelTrace.cursor(aim)
    }, state)
    if (pos) await a.mouse.move(pos.x, pos.y)
    if (intercept && state.dashReach && Date.now() - lastDash > 1500) {
      lastDash = Date.now()
      dashPresses++
      await a.keyboard.press('q')
    }
    if (Date.now() - lastStatus > 30000) {
      console.log(
        JSON.stringify({
          stage: 'hunting',
          mass: Math.round(state.mass),
          targets: targets.size,
          splits: splits.size,
          dashPresses,
        }),
      )
      lastStatus = Date.now()
    }
    if (
      state.bot &&
      (intercept || Date.now() - trackedAt > 1500) &&
      !splits.has(state.aim) &&
      state.splitReach
    ) {
      splits.add(state.aim)
      await a.keyboard.press('Space')
    }
    frames.push(...(await a.evaluate(() => window.duelTrace.draws.splice(0))))
    if (
      kills &&
      (await a.evaluate(() => window.duelTrace.consumes)).some((r) => targets.has(r.victim))
    )
      break
    await wait(65)
  }
  const covered = frames.filter(
    (f) =>
      f.rival &&
      f.cells.some(
        ({ rendered: c }) =>
          Math.hypot(c.x - f.rival!.rendered.x, c.y - f.rival!.rendered.y) <=
          c.radius - arenaConfig.consumeDepth * f.rival!.rendered.radius,
      ),
  )
  const receipts = (await a.evaluate(() => window.duelTrace.consumes)).filter(
    (r) => targets.has(r.victim) && r.victimOwner !== peer && r.victimOwner !== hunter,
  )
  const lastReceipt = receipts.at(-1)
  let removedOnLaterFrame = false
  if (lastReceipt) {
    await expect
      .poll(() => a.evaluate((id) => window.duelTrace.visible(id).tick, lastReceipt.victim), {
        timeout: 15000,
      })
      .toBeGreaterThan(lastReceipt.tick)
    removedOnLaterFrame = !(await a.evaluate(
      (id) => window.duelTrace.visible(id).present,
      lastReceipt.victim,
    ))
  }
  const summary = {
    origin: origin.hostname,
    hunter,
    independentSeats: 2,
    targets: targets.size,
    kills,
    maxMass,
    frames: frames.length,
    covered: covered.length,
    coverage: observedCoverage(frames),
    splits: splits.size,
    dashPresses,
    trackedVictimReceipts: receipts,
    removedOnLaterFrame,
    rtt:
      frames
        .map((f) => f.rtt)
        .filter((x): x is number => x !== null)
        .at(-1) ?? null,
  }
  await writeFile(join(output, 'public-mouse.json'), JSON.stringify({ summary, frames }))
  console.log(JSON.stringify(summary))
  if (process.argv.includes('--require-capture')) {
    assert(kills > 0 && receipts.length > 0, 'A pursued AI needs a server-issued consume receipt')
    assert.equal(
      new Set(receipts.map((r) => r.victim)).size,
      receipts.length,
      'Duplicate victim receipt',
    )
    assert(removedOnLaterFrame, 'The consumed AI cell must be gone from a later snapshot')
    assert(summary.coverage.matchedFrames > 0, 'Compare real drawn and delivered cell poses')
    assert(summary.coverage.longestMs < 1000, 'Sustained visible cover outside snapshot reach')
  }
} finally {
  await browser.close()
}
