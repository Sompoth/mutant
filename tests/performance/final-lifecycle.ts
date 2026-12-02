import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { expect, type Page } from '@playwright/test'
import type { ArenaSnapshot, InputFrame } from '@mutant-io/shared'
import type { Cell, Arena, Player } from '@mutant-io/simulation'
import { InterestView } from '../../apps/server/src/room-snapshot.js'
interface ArenaReplica {
  authoritative: Map<number, Cell>
  interactions: { size: number }
  pending: number
  apply(frame: ArenaSnapshot, arrival?: number, reserved?: readonly InputFrame[]): boolean
}
interface ObservedSession {
  frame(ms: number, w: number, h: number): void
  network: { state: string } | null
  world: { arena: Arena }
  clock: { alpha: number }
  displayCells(): Iterable<Cell>
  positionOf(c: Cell, alpha: number): { x: number; y: number }
  visualBody(c: Cell): Cell
  replica: ArenaReplica
}

interface Receipt {
  sentAt: number
  t: number
  tick: number
  id: number
  ids: number[]
  masses: number[]
  mass: number
  x: number
  vx: number
  baseline: boolean
  dead: boolean
  food: number
  events: string[]
  removed: number[]
}
interface Draw {
  vx: number
  t: number
  tick: number
  x: number
  mass: number
  cells: number
  visible: number
  pending: number
  inputs: number
  state: string
  death: boolean
}
interface Trace {
  receipts: Receipt[]
  draws: Draw[]
  marks: Record<string, number>
  duplicateRows: number
  duplicateDrawIds: number
}
declare global {
  interface Window {
    finalTrace: Trace
  }
}
// Instrument only the test browser. Raw accepted snapshots and Pixi's post-cull callback use
// the same performance clock. The server and the other browser have independent clocks.
export async function installLifecycleProbe(page: Page) {
  await page.evaluate(async () => {
    const url =
      performance
        .getEntriesByType('resource')
        .map((e) => e.name)
        .find((s) => /\/src\/game\/session\.ts(\?|$)/.test(s)) ??
      new URL('/src/game/session.ts', location.href).href
    const { ArenaReplica: Replica } = (await import(
      new URL('../network/replica.ts', url).href
    )) as { ArenaReplica: { prototype: ArenaReplica } }
    const { GameSession: Session } = (await import(url)) as {
      GameSession: { prototype: ObservedSession }
    }
    const log: Trace = { receipts: [], draws: [], marks: {}, duplicateRows: 0, duplicateDrawIds: 0 }
    window.finalTrace = log
    const apply = Replica.prototype.apply
    Replica.prototype.apply = function (frame: ArenaSnapshot, ...args) {
      if (!apply.call(this, frame, ...args)) return false
      const cells = [...this.authoritative.values()]
      log.duplicateRows += frame.bodies.length - new Set(frame.bodies.map((b) => b.id)).size
      log.receipts.push({
        sentAt: frame.sentAt!,
        t: performance.now(),
        tick: frame.tick,
        id: frame.self.id,
        ids: cells.map((c) => c.id),
        masses: cells.map((c) => c.mass),
        mass: cells.reduce((v, c) => v + c.mass, 0),
        x: cells[0]?.x ?? 0,
        vx: cells[0]?.vx ?? 0,
        baseline: frame.baseline,
        dead: frame.self.diedAt !== null,
        food: frame.self.foodEaten,
        events: frame.events.filter((e) => e.owner === frame.self.id).map((e) => e.kind),
        removed: frame.removed,
      })
      if (log.receipts.length > 4000) log.receipts.splice(0, 500)
      return true
    }
    const original = Session.prototype.frame
    const current: { session?: ObservedSession } = {}
    let canvas: HTMLCanvasElement | null = null
    Session.prototype.frame = function (...args) {
      original.apply(this, args)
      if (!this.network) return
      current.session = this
      if (!canvas?.isConnected) {
        canvas = document.querySelector('canvas')
        canvas?.setAttribute('data-profile', '')
      }
    }
    window.addEventListener('arena-profile', (event) => {
      const active = current.session
      if (!active) return
      const cells = [...active.displayCells()]
      const ids = cells.map((c) => c.id)
      log.duplicateDrawIds += ids.length - new Set(ids).size
      const c = cells[0]
      log.draws.push({
        t: performance.now(),
        tick: active.world.arena.tick,
        state: active.network!.state,
        vx: c?.vx ?? 0,
        cells: cells.length,
        mass: cells.reduce((s, c) => s + active!.visualBody(c).mass, 0),
        x: c ? active.positionOf(c, active.clock.alpha).x : 0,
        visible: (event as CustomEvent<{ drawn: number }>).detail.drawn,
        pending: active.replica.interactions.size,
        inputs: active.replica.pending,
        death:
          document.querySelector('[role="dialog"][aria-label="Specimen absorbed"]') !== null ||
          [...document.querySelectorAll('[role="dialog"]')].some((d) =>
            d.textContent?.includes('Play again'),
          ),
      })
      if (log.draws.length > 6500) log.draws.splice(0, 500)
    })
    window.addEventListener(
      'click',
      (e) => {
        if ((e.target as Element).closest('button')?.textContent?.includes('Play again'))
          log.marks.respawn = performance.now()
      },
      true,
    )
    for (const key of ['keydown', 'keyup'] as const)
      window.addEventListener(
        key,
        (e) => {
          if (!e.repeat) log.marks[key + e.code] = performance.now()
        },
        true,
      )
  })
}

const round = (n: number) => +n.toFixed(2)
const result = (start: number, drawn: number, authority: number) => ({
  localMs: round(drawn - start),
  authorityMs: round(authority - start),
})
const getLog = (p: Page) => p.evaluate(() => window.finalTrace)
type HostMass = { tick: number; mass: number; cells: Map<number, number> }
export type MassHistory = Map<number, Map<number, HostMass>>
/** Sample the live owner at frame construction, including ready/reconnect baselines.
 * The room assigns sentAt synchronously before encoding. A batch deadline can skip a seat,
 * and fixtures may reposition or resize cells between deadlines within one simulation tick.
 */
export function traceSentMass(world: Arena, history: MassHistory) {
  const original = InterestView.prototype.frame
  InterestView.prototype.frame = function (arena, player, ack) {
    const frame = original.call(this, arena, player, ack)
    if (arena === world) {
      const cells = new Map<number, number>()
      let mass = 0
      for (const cell of player.cells) {
        cells.set(cell.id, cell.mass)
        mass += cell.mass
      }
      const sample = { tick: arena.tick, mass, cells }
      queueMicrotask(() => {
        assert(frame.sentAt !== undefined, 'host frame lacks its transmission timestamp')
        let sent = history.get(player.id)
        if (!sent) history.set(player.id, (sent = new Map()))
        sent.set(frame.sentAt, sample)
        if (sent.size > 8000) sent.delete(sent.keys().next().value!)
      })
    }
    return frame
  }
  return () => {
    InterestView.prototype.frame = original
  }
}
export async function verifyLifecycle(options: {
  a: Page
  b: Page
  world: Arena
  owner: Player
  other: Player
  victim: number
  rtt: number
  place: (cell: Cell, x: number, y: number) => void
  disconnect: () => void
  history: MassHistory
  mergeMark: number
  foodId: number
  pelletId: number
  foodTouch: number
  pelletTouch: number
  foodGrowth: number
  pelletGrowth: number
  hazardTouch: number
  hazardShown: number
  ejectPress: number
  ejectShown: number
  abilityPress: number
  abilityShown: number
}) {
  const { a, b, world, owner, other, victim, rtt, place } = options
  const settle = () => wait(850 + rtt * 2)
  const attacker = await getLog(a),
    defender = await getLog(b)
  const [senderOrigin, defenderOrigin] = await Promise.all(
    [a, b].map((p) => p.evaluate(() => performance.timeOrigin)),
  )
  const press = attacker.marks.keydownSpace!
  const splitHost = attacker.receipts.find((f) => f.t >= press && f.ids.length > 1)!
  const splitDraw = attacker.draws.find((f) => f.t >= press && f.cells > 1)!
  const consume = attacker.receipts.find((f) => f.t >= press && f.events.includes('consume'))!
  const reward = attacker.draws.find(
    (f) => f.t >= consume.t && f.cells > 1 && Math.abs(f.mass - consume.mass) < 0.1,
  )!
  const killed = defender.receipts.find((f) => f.dead && f.ids.length === 0)!
  await expect
    .poll(async () => (await getLog(b)).draws.some((f) => f.t >= killed.t && f.death))
    .toBe(true)
  const deathDraw = (await getLog(b)).draws.find((f) => f.t >= killed.t && f.death)!
  const merged = attacker.receipts.find(
    (f) => f.t >= options.mergeMark && f.events.includes('merge'),
  )!
  const mergeDraw = attacker.draws.find((f) => f.t >= merged.t && f.cells === 1)!
  const foodHost = attacker.receipts.find((f) => f.removed.includes(options.foodId))!
  const pelletHost = attacker.receipts.find((f) => f.removed.includes(options.pelletId))!
  assert.equal(attacker.receipts.flatMap((f) => f.events).filter((e) => e === 'consume').length, 1)
  await b.getByRole('button', { name: 'Play again' }).click()
  await expect(b.getByLabel('Owned cells')).toHaveText('1', { timeout: 10000 })
  await settle()
  const life = await getLog(b)
  const rebirth = life.receipts.find(
    (f) => f.t >= life.marks.respawn! && !f.dead && f.ids.length === 1,
  )!
  const alive = life.draws.find((f) => f.t >= rebirth.t && !f.death && f.cells === 1)!
  assert.equal(rebirth.id, other.id)
  assert(!rebirth.ids.includes(victim) && !world.entities.has(victim))
  const room = await b.getByLabel('Room ID').textContent()
  const cut = await b.evaluate(() => performance.now())
  options.disconnect()
  await expect
    .poll(async () => (await getLog(b)).receipts.some((f) => f.t > cut && f.baseline), {
      timeout: 20000,
    })
    .toBe(true)
  await settle()
  const resumed = await getLog(b)
  const reconnect = resumed.receipts.find((f) => f.t > cut && f.baseline)!
  const reconnectDraw = resumed.draws.find(
    (f) => f.t >= reconnect.t && f.state === 'live' && f.cells === 1,
  )!
  assert.deepEqual(reconnect.ids, rebirth.ids)
  assert.equal(reconnect.id, other.id)
  await expect(b.getByLabel('Room ID')).toHaveText(room!)
  await expect(a.getByLabel('Connected players')).toHaveText('2')
  // Two ordinary keyboard inputs approach the same pellet of food from opposite sides.
  for (const c of owner.cells) {
    c.mergeAt = 0
    place(c, 3000, 3000)
  }
  await expect(a.getByLabel('Owned cells')).toHaveText('1', { timeout: 8000 })
  world.setPlayerMass(owner.id, 80)
  world.setPlayerMass(other.id, 80)
  place([...owner.cells][0]!, 2800, 3000)
  place([...other.cells][0]!, 3200, 3000)
  const shared = world.addFood({ x: 3000, y: 3000 })
  const before = [owner.foodEaten, other.foodEaten]
  await settle()
  await Promise.all([a, b].map((p) => p.getByLabel('Online arena controls').focus()))
  await Promise.all([a.keyboard.down('ArrowRight'), b.keyboard.down('ArrowLeft')])
  await expect.poll(() => world.entities.has(shared.id), { timeout: 10000 }).toBe(false)
  await Promise.all([a.keyboard.up('ArrowRight'), b.keyboard.up('ArrowLeft')])
  await settle()
  await expect
    .poll(
      async () =>
        Promise.all(
          [a, b].map((p) =>
            p.evaluate(() => {
              const f = window.finalTrace.draws.at(-1)
              return f ? [f.inputs, f.pending] : null
            }),
          ),
        ),
      { timeout: 10000 },
    )
    .toEqual([
      [0, 0],
      [0, 0],
    ])
  const logs = await Promise.all([a, b].map(getLog))
  const wins = [owner.foodEaten - before[0]!, other.foodEaten - before[1]!]
  assert.deepEqual([...wins].sort(), [0, 1])
  const concurrent = logs.map((log, i) => {
    const host = log.receipts.find((f) => f.removed.includes(shared.id))!
    const steering = log.marks['keydown' + (i ? 'ArrowLeft' : 'ArrowRight')]!
    const first = log.draws.find((f) => f.t >= steering && Math.abs(f.x - (i ? 3200 : 2800)) > 0.1)!
    const hostMove = log.receipts.find((f) => f.t >= steering && Math.abs(f.vx) > 1)!
    const release = log.marks['keyup' + (i ? 'ArrowLeft' : 'ArrowRight')]!
    const priorDraw = log.draws.filter((f) => f.t < release).at(-1)!
    const priorHost = log.receipts.filter((f) => f.t < release).at(-1)!
    assert(
      Math.abs(priorDraw.vx) > 10 && Math.abs(priorHost.vx) > 10,
      'contest release while moving',
    )
    const brakeDraw = log.draws.find(
      (f) => f.t >= release && Math.abs(f.vx) < 0.85 * Math.abs(priorDraw.vx),
    )!
    const brakeHost = log.receipts.find(
      (f) => f.t >= release && Math.abs(f.vx) < 0.85 * Math.abs(priorHost.vx),
    )!
    const lastMoving = log.receipts.filter((f) => Math.abs(f.vx) > 1 && f.t >= steering).at(-1)!
    const stopped = log.receipts.find(
      (f) => f.t >= Math.max(release, lastMoving.t) && Math.abs(f.vx) < 0.01,
    )!
    const drawnRest = log.draws.find(
      (f, index, all) =>
        f.t >= release &&
        Math.abs(f.x - stopped.x) < 0.5 &&
        all[index + 2] &&
        Math.abs(all[index + 2]!.x - stopped.x) < 0.5,
    )!
    const latest = log.receipts.at(-1)!,
      last = log.draws.at(-1)!
    const idleMassError = Math.abs(latest.mass - last.mass),
      idlePositionError = Math.abs(latest.x - last.x)
    assert(idleMassError < 0.001 && idlePositionError < 0.75, 'owner failed to converge at rest')
    assert.equal(log.duplicateRows + log.duplicateDrawIds, 0)
    assert(host.t > steering && host.food === before[i]! + wins[i]!)
    let pairs = 0,
      maxMassError = 0,
      maxCellMassError = 0
    for (const f of log.receipts) {
      const sent = options.history.get(f.id)?.get(f.sentAt)
      assert(
        sent && sent.tick === f.tick,
        'missing exact host transmission at tick ' + f.tick + ' for owner ' + f.id,
      )
      pairs++
      assert.equal(f.ids.length, sent.cells.size, 'owned cell count at tick ' + f.tick)
      for (const [index, id] of f.ids.entries()) {
        const expected = sent.cells.get(id)
        assert(expected !== undefined, 'missing authoritative cell ' + id + ' at tick ' + f.tick)
        const delta = Math.abs(f.masses[index]! - expected)
        assert(delta < 0.002, 'cell ' + id + ' mass error ' + delta + ' at tick ' + f.tick)
        maxCellMassError = Math.max(maxCellMassError, delta)
      }
      const error = Math.abs(f.mass - sent.mass)
      assert(
        error < 0.002,
        'mass mismatch at tick ' +
          f.tick +
          ', owner ' +
          f.id +
          ', host ' +
          sent.mass +
          ', received ' +
          f.mass +
          ', cell IDs ' +
          f.ids.join(','),
      )
      maxMassError = Math.max(maxMassError, error)
    }
    assert(pairs > 100, 'too few matched authoritative snapshots: ' + pairs)
    return {
      movement: result(steering, first.t, hostMove.t),
      brake: result(release, brakeDraw.t, brakeHost.t),
      rest: result(release, drawnRest.t, stopped.t),
      contestConfirmationMs: round(host.t - steering),
      won: wins[i],
      pairs,
      maxMassError,
      maxCellMassError,
      idleMassError,
      idlePositionError,
      duplicateRows: log.duplicateRows,
      duplicateDrawIds: log.duplicateDrawIds,
      endPending: last.pending,
      endInputs: last.inputs,
    }
  })
  function action(kind: string, start: number, shown: number) {
    const accepted = attacker.receipts.find(
      (f) => (kind === 'fracture' || f.t >= start) && f.events.includes(kind),
    )
    const draw = attacker.draws.find((f) => f.t >= shown)
    assert(accepted && draw, 'missing draw/receipt for ' + kind)
    return result(start, draw.t, accepted.t)
  }
  return {
    hazard: action('fracture', options.hazardTouch, options.hazardShown),
    eject: action('eject', options.ejectPress, options.ejectShown),
    ability: action('ability-start', options.abilityPress, options.abilityShown),
    death: result(press + senderOrigin! - defenderOrigin!, deathDraw.t, killed.t),
    split: result(press, splitDraw.t, splitHost.t),
    consume: result(press, reward.t, consume.t),
    deathReceiptToDrawMs: round(deathDraw.t - killed.t),
    merge: result(options.mergeMark, mergeDraw.t, merged.t),
    respawn: result(life.marks.respawn!, alive.t, rebirth.t),
    reconnect: result(cut, reconnectDraw.t, reconnect.t),
    foodGrowth: result(options.foodTouch, options.foodGrowth, foodHost.t),
    pelletGrowth: result(options.pelletTouch, options.pelletGrowth, pelletHost.t),
    concurrent,
  }
}
