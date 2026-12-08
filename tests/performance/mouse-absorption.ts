import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium, expect, type Page } from '@playwright/test'
import {
  Arena,
  absorptionVerdict,
  radiusForMass,
  type Cell,
  type Player,
  type RivalDecision,
} from '@mutant-io/simulation'
import { arenaConfig } from '@mutant-io/game-config'
import { readArenaOptions } from '../../apps/server/src/config.js'
import { createGameServer } from '../../apps/server/src/server.js'
import { openArenaSite } from '../browser/arena-site.js'
import { netemLink } from './netem-link.js'
import {
  observeDraws,
  type DuelDraw,
  type ObservedConsume,
  type PredictedConsume,
} from './duel-render-probe.js'

// A release archive can supply the exact compiled authority under investigation.
const archived = process.env.DUEL_RUNTIME
const runtime = (file: string) => import(pathToFileURL(resolve(archived!, file)).href)
const makeServer: typeof createGameServer = archived
  ? (await runtime('apps/server/dist/server.js')).createGameServer
  : createGameServer
const World: typeof Arena = archived
  ? (await runtime('packages/simulation/dist/index.js')).Arena
  : Arena
const dir = process.env.DUEL_TRACE_DIR ?? '.tools/duel-browser'
await mkdir(dir, { recursive: true })
const levels = (process.env.DUEL_RTT ?? '0,50,100,200,350,500').split(',').map(Number)
const caps = (process.env.DUEL_CAPS ?? '0,100').split(',').map(Number)
const browser = await chromium.launch({
  args: [
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
  ],
})
const snap = (c: Cell) => ({
  id: c.id,
  owner: c.owner,
  x: c.x,
  y: c.y,
  mass: c.mass,
  radius: c.radius,
  bornAt: c.bornAt,
  vx: c.vx,
  vy: c.vy,
})
const guard = (p: Player) => ({
  id: p.id,
  bornAt: p.bornAt,
  protectedUntil: p.protectedUntil,
  species: p.species,
  abilityUntil: p.abilityUntil,
})
interface HostTick {
  tick: number
  t: number
  attacker: ReturnType<typeof snap>[]
  target: ReturnType<typeof snap> | null
  owner: ReturnType<typeof guard>
  victim: ReturnType<typeof guard>
  decisions: RivalDecision[]
  current: ReturnType<typeof absorptionVerdict>[]
  consumes: number
  transferRadius: number | null
  deaths: number
}
function takeDraws(page: Page): Promise<DuelDraw[]> {
  return page.evaluate(() => window.duelTrace.draws.splice(0))
}
const distance = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.hypot(a.x - b.x, a.y - b.y)
function compare(draws: DuelDraw[], ticks: HostTick[]) {
  let inside = 0,
    falseNow = 0,
    falseSnapshot = 0,
    since = 0,
    longest = 0,
    matched = 0,
    hostIndex = 0
  const lookup = new Map(ticks.map((row) => [row.tick, row]))
  for (const draw of draws) {
    while (hostIndex + 1 < ticks.length && ticks[hostIndex + 1]!.t <= draw.t) hostIndex++
    const pair = draw.claimed ? null : draw.rival
    if (!pair) {
      since = 0
      continue
    }
    const cell = draw.cells
      .map((c) => c.rendered)
      .sort((a, b) => distance(a, pair.rendered) - distance(b, pair.rendered))[0]
    if (!cell) continue
    const host = ticks[hostIndex],
      latest = lookup.get(draw.tick)
    if (!host || host.t > draw.t || !host.target || host.target.id !== pair.rendered.id) {
      since = 0
      continue
    }
    const at = host.attacker.find((c) => c.id === cell.id)
    if (!at) {
      since = 0
      continue
    }
    matched++
    const covered =
      distance(cell, pair.rendered) <= cell.radius - pair.rendered.radius * arenaConfig.consumeDepth
    if (!covered) {
      since = 0
      continue
    }
    inside++
    if (
      latest?.target &&
      latest.current.find((_, i) => latest.attacker[i]?.id === cell.id)?.reason === 'distance'
    )
      falseSnapshot++
    if (distance(at, host.target) > at.radius - host.target.radius * arenaConfig.consumeDepth) {
      falseNow++
      if (!since) since = draw.t
      longest = Math.max(longest, draw.t - since)
    } else since = 0
  }
  return {
    frames: draws.length,
    matched,
    inside,
    falseNow,
    falseSnapshot,
    longestFalseMs: Math.round(longest),
  }
}
const args = process.env.DUEL_CASES?.split(',')
try {
  for (const cap of caps)
    for (const rtt of levels) {
      const arena = new World(126991, 0, 'off')
      let owner: Player | undefined,
        target: Cell | undefined,
        ticks: HostTick[] = [],
        decisions: RivalDecision[] = []
      arena.onRivalDecision = (d) => {
        if (d.attacker.owner === owner?.id && d.target.id === target?.id) decisions.push(d)
      }
      const server = makeServer({
        handleSignals: false,
        arena: {
          createWorld: () => arena,
          populationTarget: 3,
          protectionSeconds: 3,
          lagCompensationMs: readArenaOptions({
            ABSORPTION_LAG_COMPENSATION_ENABLED: String(cap > 0),
            LAG_COMPENSATION_MS: String(cap || 100),
          }).lagCompensationMs,
          onTick: () => {
            if (!owner || !target) return
            const victim = arena.players.get(target.owner)!
            ticks.push({
              tick: arena.tick,
              t: Date.now(),
              attacker: [...owner.cells].map(snap),
              target: arena.entities.has(target.id) ? snap(target) : null,
              owner: guard(owner),
              victim: guard(victim),
              decisions,
              current: [...owner.cells].map((c) => absorptionVerdict(arena, c, target!)),
              transferRadius:
                arena.events.find((e) => e.kind === 'consume' && e.sourceId === target!.id)
                  ?.radius ?? null,
              consumes: arena.events.filter(
                (e) => e.kind === 'consume' && e.sourceId === target!.id,
              ).length,
              deaths: arena.events.filter((e) => e.kind === 'death' && e.owner === target!.owner)
                .length,
            })
            decisions = []
          },
        },
      })
      await server.multiplayer.listen(0, '127.0.0.1')
      const address = server.httpServer.address()
      assert(address && typeof address !== 'string')
      const link = await netemLink(address.port)
      const site = await openArenaSite(link.origin, process.env.DUEL_DIST)
      const contexts = await Promise.all(
        [0, 1].map(() => browser.newContext({ viewport: { width: 1100, height: 700 } })),
      )
      try {
        const [a, b] = await Promise.all(contexts.map((c) => c.newPage()))
        assert(a && b)
        const ids: number[] = []
        let invitation: string | undefined
        for (const [i, page] of [a, b].entries()) {
          page.on('pageerror', (e) => console.error(e.message))
          await page.goto(invitation ?? site.origin, {
            waitUntil: 'domcontentloaded',
            timeout: 60000,
          })
          if (!invitation) {
            await page.getByLabel('Guest name').fill('Trace ' + i)
            await page.getByRole('button', { name: 'Create private room' }).click()
            await page.getByRole('button', { name: 'Create arena' }).click()
          } else {
            const invite = page.getByRole('dialog', { name: 'Join room' })
            await invite.getByLabel('Guest name').fill('Trace ' + i)
            await invite.getByRole('button', { name: 'Join arena' }).click()
          }
          await expect(page.getByLabel('Owned cells')).toHaveText('1', { timeout: 25000 })
          if (i === 0) {
            await page.getByRole('button', { name: 'Room & invite' }).click()
            invitation = await page.getByLabel('Invitation link').inputValue()
            await page.getByRole('button', { name: 'Close dialog' }).click()
          }
          ids.push(await observeDraws(page))
        }
        await expect(a.getByLabel('Connected players')).toHaveText('2', { timeout: 15000 })
        const ours = arena.players.get(ids[0]!)!,
          human = arena.players.get(ids[1]!)!
        await expect
          .poll(
            () =>
              [...arena.players.values()].filter((p) => !ids.includes(p.id) && p.cells.size).length,
            { timeout: 15000 },
          )
          .toBeGreaterThan(0)
        const botInRoom = () =>
          [...arena.players.values()].find((p) => !ids.includes(p.id) && p.cells.size)
        await link.setRtt(rtt)
        const place = (c: Cell, x: number, y: number) => {
          c.x = c.previousX = x
          c.y = c.previousY = y
          c.vx = c.vy = c.impulseX = c.impulseY = 0
          arena.index.update(c)
        }
        const focus = async (p: Page) => {
          await p.getByLabel('Online arena controls').focus()
          await p.keyboard.press('ArrowUp')
        }
        const cellOf = (p: Player) => [...p.cells][0]!
        const reset = async (p: Player, page?: Page) => {
          if (!p.cells.size) {
            if (page) {
              await page.getByRole('button', { name: 'Play again' }).click()
              await expect.poll(() => p.cells.size).toBeGreaterThan(0)
            } else {
              await expect.poll(() => p.cells.size, { timeout: 20000 }).toBeGreaterThan(0)
            }
          }
        }
        for (const name of [
          'mouse-ai',
          'pursuit-ai',
          'parallel-ai',
          'contact-ai',
          'rush-ai',
          'escape',
          'stationary',
          'moving',
          'defense',
          'split',
        ].filter((s) => !args || args.includes(s))) {
          target = undefined
          owner = undefined
          for (const p of arena.players.values()) p.protectedUntil = arena.tick + 1500
          await reset(ours, a)
          await reset(human, b)
          ours.protectedUntil = human.protectedUntil = arena.tick + 1500
          await Promise.all([focus(a), focus(b)])
          await expect.poll(() => !!botInRoom(), { timeout: 20000 }).toBe(true)
          const bot = botInRoom()!
          // Finish any siblings from the preceding split trial through the ordinary merge rule.
          for (const p of [ours, human, bot]) {
            if (p.cells.size < 2) continue
            const center = cellOf(p)
            for (const c of p.cells) {
              place(c, center.x, center.y)
              c.mergeAt = arena.tick
            }
            await expect.poll(() => p.cells.size, { timeout: 8000 }).toBe(1)
          }
          for (const p of arena.players.values())
            if (p !== ours && p !== human && p !== bot)
              for (const c of p.cells) place(c, 2300, 2300)
          const ai = name.endsWith('-ai')
          const victim = ai ? bot : human,
            other = ai ? human : bot
          const lead = cellOf(ours),
            prey = cellOf(victim)
          place(cellOf(other), 1800, 1800)
          place(lead, 5500, 5500)
          place(prey, 5800, 5500)
          arena.setPlayerMass(ours.id, name === 'split' ? 320 : 160)
          arena.setPlayerMass(victim.id, 40)
          ours.species = null
          other.protectedUntil = arena.tick + 1500
          victim.species = null
          victim.abilityUntil = 0
          await wait(750 + 2 * rtt)
          await a.bringToFront()
          await a.keyboard.press('Escape')
          await a.getByLabel('Online arena controls').focus()
          await b.keyboard.press('Escape')
          const sep = absorptionVerdict(arena, lead, prey).reach
          const gap =
            name === 'mouse-ai'
              ? sep + 8
              : name === 'escape'
                ? sep + 12
                : name === 'defense'
                  ? 1
                  : name === 'split'
                    ? 200
                    : 150
          if (name === 'defense') {
            victim.species = 'titan'
            victim.abilityStartedAt = arena.tick
            victim.abilityUntil = arena.tick + 105
          }
          // A fresh, fully settled AOI before each trial. The host sets only the starting conditions.
          if (name === 'escape' || name === 'moving') {
            await b.getByLabel('Online arena controls').focus()
            const direction = name === 'escape' ? 1 : -1
            await b.keyboard.down(direction > 0 ? 'ArrowRight' : 'ArrowLeft')
            // Start measurement once the authority has received the defender's steering through TCP.
            await expect.poll(() => direction * prey.vx, { timeout: 12000 }).toBeGreaterThan(180)
          }
          place(lead, 5500, 5500)
          place(prey, 5500 + gap, 5500)
          if (name === 'mouse-ai' || name === 'escape') prey.vx = 190
          ours.protectedUntil = victim.protectedUntil = 0
          if (name === 'contact-ai') {
            // A moving room bot and a mouse-steered hunter start just inside the real reach.
            // They have separate life IDs and follow the normal controller on the decision tick.
            const screen = await a.getByLabel('Online arena controls').boundingBox()
            assert(screen)
            await a.mouse.move(screen.x + screen.width / 2 + 160, screen.y + screen.height / 2)
            place(lead, 5500, 5500)
            place(prey, 5500 + sep - 18, 5500)
            lead.vx = 175
            prey.vx = 165
          }
          if (name === 'rush-ai') {
            // A travelling Phantom can split at a real Titan fleeing toward the arena edge.
            // The actual mouse, space key and bot controller determine the outcome.
            ours.species = 'phantom'
            victim.species = 'titan'
            victim.abilityReadyAt = { titan: arena.tick + 900 }
            arena.setPlayerMass(ours.id, 180)
            const screen = await a.getByLabel('Online arena controls').boundingBox()
            assert(screen)
            place(lead, arenaConfig.size - 850, 5500)
            place(prey, arenaConfig.size - 250, 5500)
            await a.mouse.move(screen.x + screen.width / 2 + 180, screen.y + screen.height / 2)
            await expect.poll(() => lead.vx, { timeout: 12000 }).toBeGreaterThan(100)
            place(prey, lead.x + 115, lead.y)
            prey.vx = lead.vx
          }
          if (name === 'pursuit-ai') {
            // The equipped base forms have no active ability during this approach.
            ours.species = 'predator'
            victim.species = 'titan'
            arena.setPlayerMass(victim.id, 80)
            const surface = await a.getByLabel('Online arena controls').boundingBox()
            assert(surface)
            const mx = surface.x + surface.width / 2,
              my = surface.y + surface.height / 2
            place(lead, 5100, 5500)
            place(prey, 5310, 5500)
            await a.mouse.move(mx + 130, my)
            await wait(2300 + rtt)
            const speed = Math.hypot(prey.vx, prey.vy) || 1,
              ux = prey.vx / speed,
              uy = prey.vy / speed
            const gap = absorptionVerdict(arena, lead, prey).reach + 25
            place(lead, prey.x - ux * gap, prey.y - uy * gap)
            lead.vx = ux * speed
            lead.vy = uy * speed
            await a.mouse.move(mx + ux * 125, my + uy * 125)
          }
          if (name === 'parallel-ai') {
            // Equipping these two forms makes a large hunter and a small bot similarly fast. Let the real mouse input and the bot controller drive the entire measured run.
            ours.species = 'phantom'
            victim.species = 'titan'
            arena.setPlayerMass(ours.id, 240)
            arena.setPlayerMass(victim.id, 64)
            victim.abilityReadyAt = { titan: arena.tick + 450 }
            place(prey, 8500, 5500)
            const surface = await a.getByLabel('Online arena controls').boundingBox()
            assert(surface)
            const mx = surface.x + surface.width / 2,
              my = surface.y + surface.height / 2
            await a.mouse.move(mx + 145, my - 2)
            await a.mouse.move(mx + 150, my)
            await expect.poll(() => lead.vx, { timeout: 8000 }).toBeGreaterThan(110)
            await wait(5200 + rtt)
            const gap = 2.02 * (lead.radius + prey.radius)
            place(prey, lead.x + gap, lead.y)
            prey.vx = lead.vx
          }
          ticks = []
          decisions = []
          owner = ours
          target = prey
          const startingKills = ours.cellsEaten,
            budget = ai || name === 'escape' ? 6000 : 6500
          const started = Date.now()
          for (const [page, id] of [
            [a, prey.id],
            [b, lead.id],
          ] as const)
            await page.evaluate((id) => {
              const canvas = document.querySelector<HTMLCanvasElement>('.arena-surface canvas')!
              canvas.dataset.profileRival = String(id)
              window.duelTrace.target = id
              window.duelTrace.draws.length = 0
            }, id)
          let split = false,
            firstRemoved = 0
          while (Date.now() - started < budget) {
            if (!arena.entities.has(prey.id)) {
              if (!firstRemoved) firstRemoved = Date.now()
              if (Date.now() - firstRemoved > 750 + rtt) break
            }
            const xy = await a.evaluate((id) => window.duelTrace.cursor(id), prey.id)
            if (xy) await a.mouse.move(xy.x, xy.y)
            if ((name === 'split' || name === 'rush-ai') && xy && !split) {
              await a.keyboard.press('Space')
              split = true
            }
            await wait(42)
          }
          const consumeTick = ticks.find((t) => t.consumes)?.tick
          if (consumeTick !== undefined) {
            // TCP recovery can last longer than the nominal RTT. Wait for proof of receipt.
            await expect
              .poll(
                () =>
                  a.evaluate((tick) => {
                    const f = window.duelTrace.draws.at(-1)
                    return !!f && f.tick >= tick && f.rival === null
                  }, consumeTick),
                { timeout: 15000 },
              )
              .toBe(true)
            if (!ai) {
              await expect
                .poll(
                  () =>
                    b.evaluate(
                      ({ tick, id }) => {
                        const view = window.duelTrace.visible(id)
                        return view.tick >= tick && !view.present
                      },
                      { tick: consumeTick, id: prey.id },
                    ),
                  { timeout: 15000 },
                )
                .toBe(true)
            }
          }
          target = undefined
          owner = undefined
          await b.keyboard.up('ArrowRight')
          await b.keyboard.up('ArrowLeft')
          const captures: [DuelDraw[], DuelDraw[]] = await Promise.all([takeDraws(a), takeDraws(b)])
          const draws: DuelDraw[] = captures[0]
          const observer: DuelDraw[] = captures[1]
          const contacts = ticks.flatMap((row) => row.decisions)
          const resolved = contacts.filter((d) =>
            ['endpoint', 'swept', 'historical'].includes(d.outcome),
          )
          const kills = ours.cellsEaten - startingKills
          const recorded = new Map(ticks.map((t) => [t.tick, t]))
          const failures = draws.flatMap((draw) => {
            const tick = recorded.get(draw.tick),
              rival = draw.rival
            if (!tick || !rival || tick.target?.id !== rival.rendered.id) return []
            return draw.cells.flatMap((cell) => {
              const at = tick.attacker.findIndex((c) => c.id === cell.rendered.id)
              if (at < 0) return []
              const decision = tick.decisions.find((d) => d.attacker.id === cell.rendered.id)
              const current = decision?.current ?? tick.current[at]!
              const shown = distance(cell.rendered, rival.rendered)
              if (shown > cell.rendered.radius + rival.rendered.radius || !current.reason) return []
              return [
                {
                  t: draw.t,
                  tick: draw.tick,
                  cell: cell.rendered.id,
                  target: rival.rendered.id,
                  snapshotAgeMs: draw.t - tick.t,
                  drawnDistance: shown,
                  authorityDistance: current.distance,
                  reach: current.reach,
                  broadPhase: decision
                    ? { endpoint: decision.endpointCandidate, swept: decision.sweptCandidate }
                    : null,
                  current: current.reason,
                  history:
                    decision?.rewind?.reason ?? (decision?.rewind ? 'eligible' : 'not evaluated'),
                  outcome: decision?.outcome ?? 'outside candidates',
                },
              ]
            })
          })
          const frameMetrics = compare(draws, ticks)
          const consumeReceipts: ObservedConsume[] = await a.evaluate(
            (id) => window.duelTrace.consumes.filter((r) => r.victim === id),
            prey.id,
          )
          const graphics: Window['duelTrace']['graphics'] = await a.evaluate(
            () => window.duelTrace.graphics,
          )
          const predictions: PredictedConsume[] = await a.evaluate(
            (id) => window.duelTrace.predictions.splice(0).filter((p) => p.target === id),
            prey.id,
          )
          const rejected = predictions.filter((p) => p.outcome === 'rejected')
          const rewinds: Record<string, number> = {}
          for (const d of contacts)
            if (d.rewind) {
              const key = d.rewind.reason ?? 'eligible'
              rewinds[key] = (rewinds[key] ?? 0) + 1
            }
          // Positive: the host absorbed a rival whose current body no longer touched the attacker.
          const separationAtKill = resolved.map((d) =>
            Math.round(d.current.distance - d.attacker.radius - d.target.radius),
          )
          const result = {
            rtt,
            cap,
            name,
            kills,
            consumeReceipts,
            graphics,
            decisions: contacts.length,
            accepted: resolved.length,
            outcomes: resolved.map((d) => d.outcome),
            separationAtKill,
            rewinds,
            predicted: predictions.length,
            predictionConfirmed: predictions.filter((p) => p.outcome === 'confirmed').length,
            predictionRejected: rejected.length,
            popBackMs: rejected.map((p) => Math.round(p.settledAt! - p.at)),
            reason: [...new Set(contacts.map((d) => d.current.reason ?? d.outcome))],
            ...frameMetrics,
            drop: await link.stats(),
            ping:
              draws
                .map((f) => f.rtt)
                .filter((n): n is number => n !== null)
                .at(-1) ?? null,
            observerFrames: observer.length,
            consumes: ticks.reduce((s, t) => s + t.consumes, 0),
            deaths: ticks.reduce((s, t) => s + t.deaths, 0),
          }
          await writeFile(
            join(dir, [cap, rtt, name].join('-') + '.json'),
            JSON.stringify({ result, ticks, draws, observer, failures }),
          )
          console.log(JSON.stringify(result))
          try {
            verify()
          } catch (error) {
            // A variant under measurement may change outcomes the release assertions pin down.
            if (!process.env.DUEL_SOFT) throw error
            console.log(JSON.stringify({ rtt, cap, name, assertion: (error as Error).message }))
          }
          function verify() {
            assert.equal(kills, resolved.length, 'one definitive host decision per transfer')
            if (['stationary', 'moving', 'defense', 'split', 'contact-ai'].includes(name))
              assert.equal(kills, 1, name + ' must resolve once')
            if (name === 'contact-ai') {
              assert.equal(resolved[0]?.outcome, 'endpoint')
              assert.equal(resolved[0]?.tick, ticks[0]?.tick, 'First eligible host tick')
            }
            // The host favours the attacker's view: an escaping cell is absorbed only when the
            // attacker covered it on screen and it has not since outrun ordinary travel.
            if (name === 'escape')
              assert(
                resolved.every((d) => d.outcome === 'historical'),
                'an escaping opponent is taken only from the attacker view',
              )
            assert(
              resolved.every(
                (d) =>
                  d.current.reason !== 'target-defending' &&
                  d.current.reason !== 'target-protected',
              ),
            )
            assert(
              !contacts.some((d) => !d.current.reason && d.outcome !== 'endpoint'),
              'valid endpoint lost',
            )
            assert.equal(result.deaths, kills)
            assert.equal(
              consumeReceipts.length,
              kills,
              'One confirmed browser consume receipt per killed cell',
            )
            if (kills) {
              assert.equal(result.consumes, 1)
              assert(draws.at(-1)?.rival === null, 'absorbed entity remained on screen')
              const win = resolved[0]!,
                final = ticks.find((s) => s.tick === win.tick)!,
                winner = final.attacker.find((c) => c.id === win.attacker.id)!
              assert.equal(
                final.transferRadius,
                radiusForMass(win.attacker.mass + win.target.mass),
                'exact mass at the authoritative consume receipt',
              )
              assert(
                Math.abs(winner.mass - (win.attacker.mass + win.target.mass)) < 1,
                'mass granted once, within per-tick metabolism',
              )
            }
          }
        }
      } finally {
        owner = undefined
        target = undefined
        await Promise.all(contexts.map((c) => c.close()))
        await site.site.close()
        await link.close()
        await server.multiplayer.gracefullyShutdown(false)
      }
    }
} finally {
  await browser.close()
}
