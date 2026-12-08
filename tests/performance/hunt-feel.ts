import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium, expect } from '@playwright/test'
import { Arena, type Player, type RivalDecision } from '@mutant-io/simulation'
import { readArenaOptions } from '../../apps/server/src/config.js'
import { createGameServer } from '../../apps/server/src/server.js'
import { openArenaSite } from '../browser/arena-site.js'
import { netemLink } from './netem-link.js'
import { observeDraws, type PredictedConsume } from './duel-render-probe.js'

/**
 * Feel gate: a mouse-steered hunter chases the room's AI through an emulated link at each
 * RTT. It reports how often an absorption shown at once was later undone, why, and whether the
 * presentation (interpolation buffer, corrections) stays the same from a fast link up to 300 ms.
 *
 * FEEL_RTT=50,300 FEEL_SECONDS=90 pnpm exec tsx tests/performance/hunt-feel.ts [--gate]
 */
const levels = (process.env.FEEL_RTT ?? '50,300').split(',').map(Number)
const seconds = Number(process.env.FEEL_SECONDS ?? 150)
const dir = process.env.FEEL_TRACE_DIR ?? '.tools/hunt-feel'
await mkdir(dir, { recursive: true })
const browser = await chromium.launch({
  args: [
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
  ],
})
type Summary = Awaited<ReturnType<typeof run>>
const results: Summary[] = []
try {
  for (const rtt of levels) results.push(await run(rtt))
} finally {
  await browser.close()
}
await writeFile(join(dir, 'summary.json'), JSON.stringify(results, null, 2))
if (process.argv.includes('--gate')) gate(results)

async function run(rtt: number) {
  const arena = new Arena(40213 + rtt, 0, 'off')
  let hunter: Player | undefined
  // Every host decision about the hunter's cells, by rival cell, for the trial's undone claims.
  const decisions = new Map<number, RivalDecision[]>()
  arena.onRivalDecision = (d) => {
    if (d.attacker.owner !== hunter?.id) return
    const list = decisions.get(d.target.id) ?? []
    list.push(d)
    if (list.length > 400) list.shift()
    decisions.set(d.target.id, list)
  }
  // Test placements run at the start of a host tick, so the tick's history and its snapshot agree.
  let queued: (() => void) | undefined
  const step = arena.step.bind(arena)
  arena.step = (inputs) => {
    queued?.()
    queued = undefined
    const input = hunter ? inputs?.get(hunter.id) : undefined
    step(inputs)
    // A rival's Repulse Wave that reached the hunter: a defense no client can foresee.
    if (hunter)
      for (const e of arena.events)
        if (
          e.kind === 'tool' &&
          e.tool === 'wave' &&
          e.owner !== hunter.id &&
          [...hunter.cells].some(
            (c) => Math.hypot(c.x - e.x, c.y - e.y) <= (e.radius ?? 0) + c.radius + 40,
          )
        ) {
          waves.push(arena.tick)
          lastWave = Date.now()
        }
    if (hunter)
      views.set(arena.tick, {
        seq: (input as { seq?: number } | undefined)?.seq,
        view: input?.view,
        late: input?.lateViews ? [...input.lateViews] : undefined,
      })
    if (views.size > 20000) views.delete(views.keys().next().value!)
  }
  const waves: number[] = []
  let lastWave = 0
  /** The hunter's command each host tick ran: its sequence (none when held) and view ticks. */
  const views = new Map<
    number,
    { seq: number | undefined; view: number | undefined; late: number[] | undefined }
  >()
  const poses: {
    tick: number
    cells: {
      id: number
      x: number
      y: number
      m: number
      r: number
      vx: number
      vy: number
      ix: number
      iy: number
    }[]
    rivals?: { id: number; x: number; y: number }[]
  }[] = []
  const poseLog = new Map<number, (typeof poses)[number]>()
  const server = createGameServer({
    handleSignals: false,
    arena: {
      createWorld: () => arena,
      populationTarget: 24,
      protectionSeconds: 3,
      lagCompensationMs: readArenaOptions({}).lagCompensationMs,
      onTick: () => {
        if (!hunter) return
        poses.push({
          tick: arena.tick,
          cells: [...hunter.cells].map((c) => ({
            id: c.id,
            x: Math.round(c.x),
            y: Math.round(c.y),
            m: Math.round(c.mass),
            r: Math.round(c.radius),
            vx: Math.round(c.vx * 10) / 10,
            vy: Math.round(c.vy * 10) / 10,
            ix: Math.round(c.impulseX * 10) / 10,
            iy: Math.round(c.impulseY * 10) / 10,
          })),
        })
        const lead = [...hunter.cells][0]
        poses[poses.length - 1]!.rivals = lead
          ? arena.index
              .query(lead.x - 500, lead.y - 500, lead.x + 500, lead.y + 500)
              .filter((e) => e.kind === 'cell' && e.owner !== hunter!.id)
              .map((e) => ({ id: e.id, x: Math.round(e.x), y: Math.round(e.y) }))
          : []
        if (poses.length > 600) poses.shift()
      },
    },
  })
  await server.multiplayer.listen(0, '127.0.0.1')
  const address = server.httpServer.address()
  assert(address && typeof address !== 'string')
  const link = await netemLink(address.port)
  const site = await openArenaSite(link.origin, process.env.FEEL_DIST)
  const context = await browser.newContext({ viewport: { width: 1100, height: 700 } })
  try {
    const page = await context.newPage()
    page.on('pageerror', (e) => console.error(e.message))
    await page.goto(site.origin, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.getByLabel('Guest name').fill('Feel hunter')
    await page.getByRole('button', { name: 'Create private room' }).click()
    await page.getByRole('button', { name: 'Create arena' }).click()
    await expect(page.getByLabel('Owned cells')).toHaveText('1', { timeout: 25000 })
    const id = await observeDraws(page)
    // Records are completed in place when the host settles them; only take finished ones.
    await page.evaluate(() => {
      Reflect.set(globalThis, 'settled', () => {
        const list = window.duelTrace.predictions
        const done = list.filter((p) => p.outcome)
        window.duelTrace.predictions = list.filter((p) => !p.outcome)
        return done
      })
    })
    hunter = arena.players.get(id)
    assert(hunter)
    await expect
      .poll(() => [...arena.players.values()].filter((p) => p.id !== id && p.cells.size).length, {
        timeout: 20000,
      })
      .toBeGreaterThan(3)
    await link.setRtt(rtt)
    await wait(1500 + 2 * rtt)
    await page.getByLabel('Online arena controls').focus()
    const boost = () => {
      if (hunter!.cells.size === 1) arena.setPlayerMass(hunter!.id, 220)
    }
    boost()
    const predictions: PredictedConsume[] = []
    const samples = {
      pending: [] as number[],
      buffer: [] as number[],
      correction: [] as number[],
      ping: [] as number[],
    }
    const deadline = Date.now() + seconds * 1000
    const placePrey = () => {
      const lead = [...hunter!.cells].sort((a, b) => b.mass - a.mass)[0]!
      const prey = [...arena.players.values()]
        .filter((p) => p.id !== id && p.cells.size === 1 && p.protectedUntil <= arena.tick)
        .map((p) => [...p.cells][0]!)
        .filter((c) => c.mass * 1.6 < lead.mass)
        .sort(
          (a, b) => Math.hypot(a.x - lead.x, a.y - lead.y) - Math.hypot(b.x - lead.x, b.y - lead.y),
        )[0]
      if (!prey) return
      const speed = Math.hypot(lead.vx, lead.vy)
      const ux = speed > 1 ? lead.vx / speed : 1,
        uy = speed > 1 ? lead.vy / speed : 0
      const gap = lead.radius + prey.radius + 30
      prey.x = prey.previousX = Math.min(
        arena.size - prey.radius,
        Math.max(prey.radius, lead.x + ux * gap),
      )
      prey.y = prey.previousY = Math.min(
        arena.size - prey.radius,
        Math.max(prey.radius, lead.y + uy * gap),
      )
      prey.vx = prey.vy = prey.impulseX = prey.impulseY = 0
      // The host refuses claims across this jump, because it exceeds ordinary travel.
      arena.index.update(prey)
    }
    // The first half hunts whole, where catches show at once. The second half splits, where
    // the owner's predicted layout drifts and catches wait for the host.
    const splitFrom = deadline - (seconds * 1000) / 2
    let lastPlace = 0
    let lastBoost = Date.now(),
      lastSplit = 0,
      lastDash = 0,
      splits = 0
    while (Date.now() < deadline) {
      const state = await page.evaluate(() => window.duelTrace.choose(0, true))
      if (!state) {
        const again = page.getByRole('button', { name: 'Play again' })
        if (await again.isVisible()) {
          await again.click({ timeout: 900 }).catch(() => undefined)
          await expect.poll(() => hunter!.cells.size, { timeout: 8000 }).toBeGreaterThan(0)
          boost()
        }
        await wait(110)
        continue
      }
      // Bring a smaller bot within chasing distance ahead of the hunter every few seconds. Its
      // own controller and the hunter's real mouse input decide what happens next.
      if (Date.now() - lastPlace > 3000 && hunter!.cells.size) {
        lastPlace = Date.now()
        queued = placePrey
      }
      // Keep the hunter large enough to keep catching AI cells for the whole run.
      if (Date.now() - lastBoost > 15000 && state.mass < 150) {
        boost()
        lastBoost = Date.now()
      }
      const pos = await page.evaluate(({ aim, bot, point }) => {
        window.duelTrace.target = bot ? aim : 0
        return point ? window.duelTrace.screen(point) : window.duelTrace.cursor(aim)
      }, state)
      if (pos) await page.mouse.move(pos.x, pos.y)
      if (state.splitReach && Date.now() > splitFrom && Date.now() - lastSplit > 1200) {
        lastSplit = Date.now()
        splits++
        await page.keyboard.press('Space')
      } else if (state.dashReach && Date.now() - lastDash > 1500) {
        lastDash = Date.now()
        await page.keyboard.press('q')
      }
      const sample = await page.evaluate(() => ({
        predictions: settled(),
        feel: window.duelTrace.feel(),
      }))
      predictions.push(...sample.predictions)
      for (const f of poses.splice(0)) poseLog.set(f.tick, f)
      if (sample.feel.bufferMs !== null) samples.buffer.push(sample.feel.bufferMs)
      if (sample.feel.pending !== null) samples.pending.push(sample.feel.pending)
      // A rival's knockback the client could not foresee is corrected for about a round trip.
      if (sample.feel.correction !== null && Date.now() - lastWave > 1000 + 2 * rtt)
        samples.correction.push(sample.feel.correction)
      if (sample.feel.ping !== null) samples.ping.push(sample.feel.ping)
      await wait(60)
    }
    await wait(1500 + 2 * rtt)
    const tail = await page.evaluate(() => ({
      predictions: settled(),
      feel: window.duelTrace.feel(),
      consumes: window.duelTrace.consumes.length,
    }))
    predictions.push(...tail.predictions)
    const eats = tail.feel.eats
    const undone = predictions.filter((p) => p.outcome === 'rejected')
    // Host view of each undone claim: the decisions it made about that rival around the claim.
    const hostReasons: Record<string, number> = {}
    let repelled = 0
    for (const p of undone) {
      const near = (decisions.get(p.target) ?? []).filter(
        (d) => d.tick >= p.tick - 3 && d.tick <= p.tick + 20,
      )
      const last = near.at(-1)
      const view = (p.claim as { view?: number } | undefined)?.view ?? p.tick - 30
      const wave = waves.some((t) => t >= view && t <= p.tick + 2)
      if (wave) repelled++
      const key = wave
        ? 'repelled by wave'
        : !last
          ? 'no host contact'
          : last.outcome === 'superseded'
            ? 'superseded'
            : last.current.reason && last.current.reason !== 'distance'
              ? 'current:' + last.current.reason
              : last.rewind?.reason
                ? 'rewind:' + last.rewind.reason
                : 'outcome:' + last.outcome
      hostReasons[key] = (hostReasons[key] ?? 0) + 1
    }
    const pct = (list: number[], q: number) => {
      if (!list.length) return null
      const sorted = [...list].sort((a, b) => a - b)
      return (
        Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]! * 10) / 10
      )
    }
    const summary = {
      rtt,
      seconds,
      ping: pct(samples.ping, 0.5),
      eats,
      undoRate: eats && eats.predicted ? +(eats.undone / eats.predicted).toFixed(3) : null,
      // Undone by the prey's own Repulse Wave after the hunter's view: a fair escape.
      repelled,
      hostReasons,
      hostConsumes: tail.consumes,
      splits,
      bufferMs: { p50: pct(samples.buffer, 0.5), p95: pct(samples.buffer, 0.95) },
      // Unacknowledged commands. A round trip plus batching explains (RTT + 100 ms) / 33 ms.
      pending: { p50: pct(samples.pending, 0.5), p95: pct(samples.pending, 0.95) },
      correction: { p50: pct(samples.correction, 0.5), p95: pct(samples.correction, 0.95) },
      catchMs: tail.feel.catchMs,
      catchVisibleMs: tail.feel.catchVisibleMs,
      drop: await link.stats(),
    }
    console.log(JSON.stringify(summary))
    const r1 = (n: number) => Math.round(n * 10) / 10
    const detail = undone.map((p) => {
      const claim = p.claim as { view: number } | undefined
      const ran = [...views].filter(([, v]) => claim && v.view === claim.view).map(([t]) => t)
      const bySeq = [...views].find(([, v]) => v.seq === p.seq)
      const asLate = [...views].find(([, v]) => claim && v.late?.includes(claim.view))
      const at = (t: number) => poseLog.get(t)
      const ranTick = ran[0]
      return {
        ...p,
        trace: {
          seqRanAt: bySeq ? { tick: bySeq[0], ...bySeq[1] } : null,
          lateAt: asLate ? { tick: asLate[0], ...asLate[1] } : null,
          around: [...views]
            .filter(([t]) => t >= p.tick - 4 && t <= p.tick + 40)
            .map(
              ([t, v]) =>
                `${t}:${v.seq ?? 'held'}/${v.view ?? '-'}${v.late ? '+' + v.late.join(',') : ''}`,
            )
            .join(' '),
        },
        hostRan:
          ranTick === undefined
            ? null
            : {
                tick: ranTick,
                ticks: ran,
                attacker: at(ranTick)?.cells.find((c) => c.id === p.cellId) ?? null,
                targetNow: at(ranTick)?.rivals?.find((c) => c.id === p.target) ?? null,
                targetAtView: claim
                  ? (at(claim.view)?.rivals?.find((c) => c.id === p.target) ?? null)
                  : null,
              },
        own: [...poseLog.values()]
          .filter((f) => f.tick >= p.tick - 6 && f.tick <= p.tick + 20)
          .map((f) => ({
            tick: f.tick,
            cell: f.cells.find((c) => c.id === p.cellId) ?? null,
            count: f.cells.length,
            all: f.cells,
          })),
        host: (decisions.get(p.target) ?? [])
          .filter((d) => d.tick >= p.tick - 10 && d.tick <= p.tick + 30)
          .map((d) => ({
            tick: d.tick,
            outcome: d.outcome,
            current: d.current.reason ?? 'ok',
            attacker: {
              id: d.attacker.id,
              x: r1(d.attacker.x),
              y: r1(d.attacker.y),
              r: r1(d.attacker.radius),
              m: r1(d.attacker.mass),
            },
            target: {
              x: r1(d.target.x),
              y: r1(d.target.y),
              r: r1(d.target.radius),
              m: r1(d.target.mass),
            },
            distance: r1(d.current.distance),
            reach: r1(d.current.reach),
            rewind: d.rewind
              ? {
                  view: d.rewind.tick,
                  reason: d.rewind.reason ?? 'ok',
                  distance: d.rewind.historical ? r1(d.rewind.historical.distance) : null,
                  reach: d.rewind.historical ? r1(d.rewind.historical.reach) : null,
                  seen: d.rewind.samples
                    ? {
                        x: r1(d.rewind.samples.target.x),
                        y: r1(d.rewind.samples.target.y),
                        m: r1(d.rewind.samples.target.mass),
                      }
                    : null,
                }
              : null,
          })),
      }
    })
    await writeFile(
      join(dir, rtt + '.json'),
      JSON.stringify({
        summary,
        predictions,
        detail,
        pendingTrace: samples.pending.filter((_, i) => i % 10 === 0),
      }),
    )
    return summary
  } finally {
    hunter = undefined
    await context.close()
    await site.site.close()
    await link.close()
    await server.multiplayer.gracefullyShutdown(false)
  }
}

/** The 300 ms promise: eats rarely slip back, and a fast link looks the same as a 300 ms one. */
function gate(all: Summary[]) {
  for (const s of all) {
    assert(s.eats && s.eats.predicted >= 8, `${s.rtt} ms: too few predicted eats to judge`)
    // A prey's Repulse Wave after the hunter's view legitimately refuses the catch.
    const undone = s.eats.undone - s.repelled
    assert(
      (undone + s.eats.recaught) / s.eats.predicted <= 0.1,
      `${s.rtt} ms: ${undone} of ${s.eats.predicted} shown eats undone without a wave`,
    )
    assert((s.correction.p95 ?? 0) <= 12, `${s.rtt} ms: owner corrections p95 ${s.correction.p95}`)
  }
  const fast = all.find((s) => s.rtt <= 100),
    slow = all.find((s) => s.rtt >= 300)
  if (fast && slow) {
    assert(
      Math.abs((fast.bufferMs.p50 ?? 0) - (slow.bufferMs.p50 ?? 0)) <= 25,
      `interpolation differs: ${fast.bufferMs.p50} vs ${slow.bufferMs.p50} ms`,
    )
    // The part of an absorption that reads as the eat must look the same on both links.
    assert(
      Math.abs((fast.catchVisibleMs.p50 ?? 0) - (slow.catchVisibleMs.p50 ?? 0)) <= 40,
      `catch animation differs: ${fast.catchVisibleMs.p50} vs ${slow.catchVisibleMs.p50} ms`,
    )
    // The remnant under the attacker waits for the host, so it may linger longer at 300 ms.
    assert((slow.catchMs.p50 ?? 0) <= 650, `remnant lingers ${slow.catchMs.p50} ms at 300 ms RTT`)
  }
}
