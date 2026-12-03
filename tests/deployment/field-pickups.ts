import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, expect, type Page } from '@playwright/test'
import { arenaConfig, isCounterTool, isSpecies, type CounterTool } from '@mutant-io/game-config'
import type { Point } from '@mutant-io/simulation'
import { createGameServer } from '../../apps/server/src/server.js'
import { openArenaSite } from '../browser/arena-site.js'
import { observeDraws } from '../performance/duel-render-probe.js'
import { netemLink } from '../performance/netem-link.js'
import { rehearsalBrowserArgs } from './browser-certificate.js'

async function localSite() {
  const server = createGameServer({ handleSignals: false })
  await server.multiplayer.listen(0, '127.0.0.1')
  const address = server.httpServer.address()
  assert(address && typeof address !== 'string')
  const link = await netemLink(address.port)
  const site = await openArenaSite(link.origin, process.env.DUEL_DIST)
  return {
    url: new URL(site.origin),
    link,
    close: async () => {
      await site.site.close()
      await link.close()
      await server.multiplayer.gracefullyShutdown(false)
    },
  }
}
const local = process.argv.includes('--local') ? await localSite() : null
const origin = local?.url ?? new URL(process.env.PLAYTEST_BASE_URL ?? 'https://localhost:18443')
assert(local || origin.protocol === 'https:')
const browser = await chromium.launch({
  args: [
    ...(await rehearsalBrowserArgs(origin)),
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
  ],
})
const point = async (page: Page, p: Point) => {
  const pos = await page.evaluate((p) => window.duelTrace.screen(p), p)
  await page.mouse.move(pos.x, pos.y)
}
const state = (p: Page) => p.evaluate(() => window.duelTrace.fieldState())
const receipts = (p: Page) => p.evaluate(() => window.duelTrace.fieldReceipts)
const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
try {
  const cs = await Promise.all(
    [0, 1].map(() => browser.newContext({ viewport: { width: 1100, height: 700 } })),
  )
  const [a, b] = await Promise.all(cs.map((c) => c.newPage()))
  assert(a && b)
  const pass = randomBytes(14).toString('hex')
  await a.goto(origin.origin)
  await a.getByLabel('Guest name').fill('Field collector')
  await a.getByRole('button', { name: 'Create private room' }).click()
  await a.getByLabel('AI opponents').uncheck()
  await a.getByLabel('World events').selectOption('off')
  await a.getByLabel('Human capacity').fill('2')
  await a.getByLabel('Password (optional)').fill(pass)
  await a.getByRole('button', { name: 'Create arena' }).click()
  await a.getByRole('button', { name: 'Room & invite' }).click()
  const invite = await a.getByLabel('Invitation link').inputValue()
  await a.getByRole('button', { name: 'Close dialog' }).click()
  await b.goto(invite)
  const join = b.getByRole('dialog', { name: 'Join room' })
  await join.getByLabel('Guest name').fill('Field witness')
  await join.getByLabel('Room password').fill(pass)
  await join.getByRole('button', { name: 'Join arena' }).click()
  await expect(a.getByLabel('Connected players')).toHaveText('2', { timeout: 30000 })
  const [actor, witness] = await Promise.all([observeDraws(a, true), observeDraws(b, true)])
  if (local) await local.link.setRtt(Number(process.env.FIELD_RTT ?? 0))
  let lastStatus = 0
  const until = Date.now() + 165000
  let waypoint = 0,
    lastPickup = 0,
    lastCounter = 0
  const patrol = [
    { x: 2300, y: 2300 },
    { x: 9800, y: 2300 },
    { x: 9800, y: 9800 },
    { x: 2300, y: 9800 },
  ]
  while (Date.now() < until) {
    for (const p of [a, b])
      if (await p.getByLabel('Close ability choices').isVisible()) await p.keyboard.press('Escape')
    const [s, w, observed] = await Promise.all([state(a), state(b), receipts(a)])
    assert(s.count && w.count, 'Both live guest lives must survive the field check')
    const own = observed.filter((r) => r.event.owner === actor)
    lastPickup = own.filter((r) => isSpecies(r.event.pickup)).length
    lastCounter = own.filter((r) => isCounterTool(r.event.pickup)).length
    const ready = lastPickup > 0 && lastCounter > 0
    if (Date.now() - lastStatus > 20000) {
      console.log(
        JSON.stringify({
          stage: 'seeking',
          visible: s.items.length,
          abilities: lastPickup,
          counters: lastCounter,
          remainingSeparation: Math.round(dist(s.center, w.center)),
        }),
      )
      lastStatus = Date.now()
    }
    if (ready && dist(s.center, w.center) < 1000) break
    const candidate = s.items
      .filter((i) => (isCounterTool(i.pickup) ? !lastCounter : !lastPickup))
      .sort((x, y) => dist(x, s.center) - dist(y, s.center))[0]
    if (!ready) {
      const to = candidate ?? patrol[waypoint % patrol.length]!
      await point(a, to)
      if (!candidate && dist(s.center, to) < 220) waypoint++
    } else await a.getByLabel('Steering mode').selectOption('wasd')
    const dx = s.center.x < arenaConfig.size / 2 ? 500 : -500
    await point(b, { x: s.center.x + dx, y: s.center.y + 220 })
    await delay(110)
  }
  assert(lastPickup && lastCounter, 'Collect both categories through normal mouse steering')
  await a.getByLabel('Steering mode').selectOption('wasd')
  await b.getByLabel('Steering mode').selectOption('wasd')
  await a.bringToFront()
  await a.getByLabel('Online arena controls').focus()
  await a.keyboard.press('Space')
  await expect.poll(async () => (await state(a)).count, { timeout: 12000 }).toBeGreaterThan(1)
  await delay(850)
  const before = await state(a)
  const cursor = {
    x: before.center.x + (before.center.x < 6000 ? 95 : -95),
    y: before.center.y + (before.center.y < 6000 ? 125 : -125),
  }
  // Select an unobstructed point on the actual play surface. The HUD can cover the intended screen point.
  const screen = await a.evaluate((p) => {
    const preferred = window.duelTrace.screen(p)
    const box = document.querySelector('.arena-surface')!.getBoundingClientRect()
    for (const delta of [
      [0, 0],
      [0, -90],
      [0, 90],
      [-120, 0],
      [120, 0],
    ]) {
      const x = preferred.x + delta[0]!,
        y = preferred.y + delta[1]!
      if (
        x > box.left &&
        x < box.right &&
        y > box.top &&
        y < box.bottom &&
        document.elementFromPoint(x, y)?.closest('.arena-surface')
      )
        return { x, y }
    }
    throw Error('No clear cursor target on the arena surface')
  }, cursor)
  await a.mouse.move(screen.x, screen.y)
  const aimed = await a.evaluate(() => window.duelTrace.aim())
  assert(aimed, 'The actual mouse reached the game surface')
  for (const key of ['1', '2', '3']) await a.keyboard.press(key)
  const tools: CounterTool[] = ['disruptor', 'dust', 'wave']
  for (const p of [a, b])
    await expect
      .poll(
        async () =>
          (await receipts(p)).filter((r) => r.event.owner === actor && r.event.tool).length,
        { timeout: 16000 },
      )
      .toBe(3)
  const seen = (await receipts(a)).filter((r) => r.event.owner === actor)
  const peer = (await receipts(b)).filter((r) => r.event.owner === actor)
  const casts = seen.filter((r) => r.event.tool)
  for (const tool of tools) {
    const cast = casts.find((r) => r.event.tool === tool)!,
      echo = peer.find((r) => r.event.tool === tool)!
    assert(cast && echo)
    assert.equal(cast.event.inputSeq !== undefined, true)
    assert.equal(echo.event.inputSeq, undefined)
    if (tool !== 'disruptor') {
      assert.equal(cast.event.pulses?.length, before.count)
      assert.equal(new Set(cast.event.pulses.map((p) => p.cellId)).size, before.count)
      assert.equal(echo.event.pulses?.length, before.count)
    }
  }
  const shot = casts.find((r) => r.event.tool === 'disruptor')!
  const from = { x: shot.event.fromX, y: shot.event.fromY },
    tip = shot.event.ricochets?.[0] ?? shot.event
  const alignment =
    ((tip.x - from.x) * (aimed.x - from.x) + (tip.y - from.y) * (aimed.y - from.y)) /
    (dist(tip, from) * dist(aimed, from))
  assert(dist(shot.center, from) < 25, 'Beam leaves the confirmed group center')
  assert(
    alignment > 0.99,
    'Beam tracks the independent cursor ' + JSON.stringify({ from, tip, aimed, cursor, alignment }),
  )
  const after = await state(a)
  for (const tool of tools) assert.equal(after.stock[tool], before.stock[tool] - 1)
  const token = seen.find((r) => isSpecies(r.event.pickup))!,
    refill = seen.find((r) => isCounterTool(r.event.pickup))!
  assert.equal(token.event.kind, 'ability-start')
  assert.equal(token.field, token.event.pickup)
  assert(refill.event.pickup && isCounterTool(refill.event.pickup))
  assert(refill.stock[refill.event.pickup] >= 2)
  const { feedback, keys } = await a.evaluate(() => ({
    feedback: window.duelTrace.fieldFeedback,
    keys: window.duelTrace.toolKeyTimes,
  }))
  const timing = [...casts, token, refill].map((receipt) => {
    const event = receipt.event
    const matching = feedback.filter(({ event: local }) =>
      event.tool
        ? local.tool === event.tool && local.inputSeq === event.inputSeq
        : local.sourceId === event.sourceId && local.pickup === event.pickup,
    )
    assert.equal(matching.length, 1, 'One local effect for a confirmed cast or pickup')
    const shown = matching[0]!
    assert(
      shown.drawnAt !== undefined && shown.drawnFrame !== undefined,
      'Observe an actual render after local feedback',
    )
    const key = event.tool ? keys[String(tools.indexOf(event.tool) + 1)] : undefined
    if (event.tool) {
      assert(key, 'Record the actual counter keydown')
      const frames = shown.drawnFrame - key.frame
      assert(frames >= 1 && frames <= 2, 'Show each rapid counter cast within two rendered frames')
    }
    return {
      action: event.tool ?? event.pickup,
      source: event.tool ? 'key' : 'pickup',
      ...(key === undefined
        ? {}
        : {
            keyToDrawFrames: shown.drawnFrame - key.frame,
            keyToDrawMs: Math.round(shown.drawnAt - key.at),
            keyToConfirmationMs: Math.round(receipt.arrivedAt - key.at),
          }),
      feedbackToDrawMs: Math.round(shown.drawnAt - shown.at),
      drawToConfirmationMs: Math.round(receipt.arrivedAt - shown.drawnAt),
    }
  })
  const result = {
    origin: origin.hostname,
    actor,
    witness,
    ability: token.event.pickup,
    counter: refill.event.pickup,
    collectedUses: refill.stock[refill.event.pickup],
    splitCells: before.count,
    originError: dist(shot.center, from),
    aimAlignment: alignment,
    pulseCounts: casts
      .filter((r) => r.event.pulses)
      .map((r) => [r.event.tool, r.event.pulses!.length]),
    observedCasts: peer.filter((r) => r.event.tool).length,
    timing,
    ...(local ? await local.link.stats() : {}),
  }
  console.log(JSON.stringify(result))
  if (process.env.FIELD_TRACE) {
    await mkdir(dirname(process.env.FIELD_TRACE), { recursive: true })
    await writeFile(process.env.FIELD_TRACE, JSON.stringify(result, null, 2))
  }
} finally {
  await browser.close()
  await local?.close()
}
