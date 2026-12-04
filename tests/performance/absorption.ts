import assert from 'node:assert/strict'
import { arenaConfig, networkConfig, simulationConfig } from '@mutant-io/game-config'
import { ARENA_PROTOCOL, type ArenaSnapshot, type InputFrame } from '@mutant-io/shared'
import {
  Arena,
  absorptionVerdict,
  idleInput,
  moveCell,
  radiusForMass,
  rewindTicks,
  type PlayerInput,
  type Point,
} from '@mutant-io/simulation'
import { ArenaReplica } from '../../apps/client/src/network/replica.js'
import { InterestView } from '../../apps/server/src/room-snapshot.js'

const hz = simulationConfig.ticksPerSecond
const stepMs = 1000 / hz
const right: PlayerInput = { steering: { mode: 'direction', x: 1, y: 0 } }
const caps = [0, 50, 100, 150, 250, networkConfig.lagCompensationMs]

/** Two legal, parallel paths. Each authoritative separation exceeds absorption reach by gap units. */
function pursuit(gap: number, capMs: number) {
  const world = new Arena(1701, 0, 'off')
  world.lagCompensationTicks = rewindTicks(capMs)
  const hunter = world.addPlayer({ x: 3000, y: 3000 }, 160)
  const prey = world.addPlayer({ x: 3200, y: 3000 }, 40)
  const a = [...hunter.cells][0]!,
    b = [...prey.cells][0]!
  b.x = b.previousX = a.x + a.radius - arenaConfig.consumeDepth * b.radius + gap
  world.index.update(b)
  // Obtain the ordinary steady speed through the actual movement law.
  const steady = { ...a }
  for (let i = 0; i < hz; i++) moveCell(steady, right.steering, steady)
  a.vx = b.vx = steady.vx
  const escape: PlayerInput = {
    steering: { mode: 'direction', x: a.vx / arenaConfig.speedAtStartMass, y: 0 },
  }
  return { world, hunter, prey, a, b, escape }
}

/**
 * The host never has a current contact. A kill must match the hunter's screen: its current cell
 * covering the prey pose it viewed, inside the rewind window, while both cells still touch.
 */
function trial(gap: number, capMs: number, age: number) {
  const { world, hunter, prey, a, b, escape } = pursuit(gap, capMs)
  const cap = rewindTicks(capMs),
    viewed = new Map<number, Point>(),
    margin = 0.5
  for (let n = 0; n < 20; n++) {
    const view = world.tick >= age ? world.tick + 1 - age : undefined
    const reach = a.radius - b.radius * arenaConfig.consumeDepth,
      touch = a.radius + b.radius
    world.step(
      new Map([
        [hunter.id, { ...right, ...(view === undefined ? {} : { view }) }],
        [prey.id, escape],
      ]),
    )
    const old = view === undefined ? undefined : viewed.get(view)
    const screen = old ? Math.hypot(a.x - old.x, a.y - old.y) : Infinity
    const now = Math.hypot(a.x - b.x, a.y - b.y)
    const inWindow = view !== undefined && view >= world.tick - cap
    if (!world.entities.has(b.id)) {
      assert.ok(inWindow && screen <= reach + margin && now <= touch + margin, 'unseen kill')
      return hunter.opponentsDefeated
    }
    assert.ok(!(inWindow && screen < reach - margin && now < touch - margin), 'seen cover kept')
    assert.equal(absorptionVerdict(world, a, b).reason, 'distance')
    viewed.set(world.tick, { x: b.x, y: b.y })
  }
  return hunter.opponentsDefeated
}

const scenarios = ['stationary', 'moving', 'split', 'contested', 'escape', 'defense'] as const
function fairTrial(kind: (typeof scenarios)[number], ms: number, seed: number) {
  const world = new Arena(seed, 0, 'off')
  world.lagCompensationTicks = rewindTicks(ms)
  const angle = (2 * Math.PI * seed) / 24,
    x = Math.cos(angle),
    y = Math.sin(angle)
  const center = { x: 4700 + seed * 7, y: 4700 - seed * 3 }
  const mass = kind === 'split' ? 180 : kind === 'contested' ? 100 : 160
  const h = world.addPlayer(center, mass)
  const p = world.addPlayer({ x: center.x + 500, y: center.y + 500 }, kind === 'split' ? 50 : 40)
  const a = [...h.cells][0]!,
    b = [...p.cells][0]!
  const contest =
    kind === 'contested'
      ? world.addPlayer({ x: center.x - 500, y: center.y - 500 }, mass)
      : undefined
  // Warm the exact same history before introducing the encounter at all five cap settings.
  for (let n = 0; n < 8; n++) world.step()
  const reach = a.radius - b.radius * arenaConfig.consumeDepth
  const gap =
    kind === 'moving'
      ? reach + 8
      : kind === 'escape'
        ? reach + 5
        : kind === 'split'
          ? radiusForMass(90) + 8
          : reach - 2
  const side = kind === 'split' ? radiusForMass(90) - b.radius * arenaConfig.consumeDepth - 0.2 : 0
  b.x = center.x + x * gap - y * side
  b.y = center.y + y * gap + x * side
  world.index.update(b)
  if (contest) {
    const rival = [...contest.cells][0]!
    rival.x = center.x + x * gap * 2
    rival.y = center.y + y * gap * 2
    world.index.update(rival)
  }
  if (kind === 'defense') {
    if (seed % 4 === 0) p.protectedUntil = world.tick + 20
    else {
      p.species = seed % 4 === 1 ? 'titan' : seed % 4 === 2 ? 'spiky' : 'phantom'
      p.abilityUntil = world.tick + 20
    }
  }
  const before = h.opponentsDefeated
  let receipts = 0
  for (let n = 0; n < 6; n++) {
    const steer = { mode: 'direction' as const, x, y }
    const age = 1 + (seed % 8)
    const attack: PlayerInput = {
      steering: kind === 'moving' || kind === 'split' ? steer : idleInput.steering,
      ...(kind === 'split' && !n ? { split: true } : {}),
      ...(seed % 2 === 0 ? { view: world.tick + 1 - age } : {}),
    }
    const evade: PlayerInput =
      kind === 'moving'
        ? { steering: { mode: 'direction', x: -x, y: -y } }
        : kind === 'escape'
          ? { steering: steer }
          : idleInput
    const inputs = new Map([
      [h.id, attack],
      [p.id, evade],
    ])
    if (contest)
      inputs.set(contest.id, { ...idleInput, ...(seed % 2 ? { view: world.tick + 1 - age } : {}) })
    world.step(inputs)
    receipts += world.events.filter((e) => e.kind === 'consume' && e.sourceId === b.id).length
  }
  const winner = h.opponentsDefeated - before
  assert.equal(receipts, winner, kind + ' duplicate or wrong winner')
  assert.equal(contest?.opponentsDefeated ?? 0, 0)
  return winner
}

for (const ms of caps) {
  let pursuitKills = 0
  for (const gap of [2, 8, 14, 20, 26, 32, 38, 44])
    for (const age of [1, 2, 3, 4, 5, 6, 7, 8]) pursuitKills += trial(gap, ms, age)
  if (!ms) assert.equal(pursuitKills, 0, 'a parallel pursuit gained a kill without rewind')
  const wins = Object.fromEntries(
    scenarios.map((kind) => {
      let kills = 0
      for (let seed = 0; seed < 24; seed++) kills += fairTrial(kind, ms, seed)
      assert.equal(kills, kind === 'escape' || kind === 'defense' ? 0 : 24, kind)
      return [kind, kills]
    }),
  )
  console.log(
    JSON.stringify({
      capMs: ms,
      ticks: rewindTicks(ms),
      pursuitKills,
      pursuits: 64,
      trialsPerScenario: 24,
      wins,
    }),
  )
}

/**
 * Sample actual replica predictions with sequenced inputs and snapshots delayed independently.
 * Each command carries the presented tick, as the session sends it. The client must never show
 * an absorption the host refuses, and the host must never absorb one the client did not show.
 */
for (const oneWayTicks of [0, 2, 5, 7, 13]) {
  const { world, hunter, prey, a, b, escape } = pursuit(12, networkConfig.lagCompensationMs)
  const view = new InterestView(),
    replica = new ArenaReplica()
  const queue: { due: number; frame: ArenaSnapshot }[] = []
  const inputs: { due: number; command: InputFrame }[] = []
  let held: PlayerInput = right,
    ack = 0
  // A live room publishes only stepped, recorded ticks.
  world.step(
    new Map([
      [hunter.id, right],
      [prey.id, escape],
    ]),
  )
  replica.apply(structuredClone(view.frame(world, hunter, 0)), 0)
  const reach = a.radius - b.radius * arenaConfig.consumeDepth
  let predictedAt = -1,
    killedAt = -1,
    minDrawn = Infinity
  const last = 90
  for (let n = 1; n <= last; n++) {
    const seen = replica.presentedTick
    const command: InputFrame = {
      ...right,
      seq: n,
      v: ARENA_PROTOCOL,
      ...(seen === undefined ? {} : { view: seen }),
    }
    replica.predict(command)
    if (predictedAt < 0 && replica.takePredicted().some((e) => e.kind === 'consume'))
      predictedAt = n
    inputs.push({ due: n + oneWayTicks, command })
    while (inputs[0] && inputs[0].due <= n) {
      const { command: received } = inputs.shift()!
      held = received
      ack = received.seq
    }
    world.step(
      new Map([
        [hunter.id, held],
        [prey.id, escape],
      ]),
    )
    if (killedAt < 0 && !world.entities.has(b.id)) killedAt = n
    view.collect(world, hunter, world.events)
    if (n % 3 !== 1)
      queue.push({
        due: n + oneWayTicks,
        frame: structuredClone(view.frame(world, hunter, ack)),
      })
    while (queue[0] && queue[0].due <= n) replica.apply(queue.shift()!.frame, n * stepMs)
    replica.stepPredictionTime()
    for (const alpha of [0.5, 1]) {
      replica.clock.advance(stepMs / 2)
      replica.present(stepMs / 2, right.steering, alpha)
      const rival = replica.world.arena.entities.get(b.id)
      if (!rival || replica.interactions.claimed(b.id)) continue
      const p = replica.position([...replica.displayCells()][0]!, alpha),
        q = replica.position(rival, alpha)
      minDrawn = Math.min(minDrawn, Math.hypot(q.x - p.x, q.y - p.y))
    }
  }
  const { rejected, confirmed } = replica.interactions.stats
  assert.equal(rejected, 0, 'shown absorption refused by the host')
  assert.equal(predictedAt >= 0, killedAt >= 0, 'host absorption not shown first')
  if (killedAt >= 0) assert.ok(predictedAt <= killedAt, 'host absorbed before the screen')
  assert.ok(hunter.opponentsDefeated <= 1)
  const round = (n: number) => +n.toFixed(2)
  console.log(
    JSON.stringify({
      rttMs: round(oneWayTicks * stepMs * 2),
      windowMs: networkConfig.lagCompensationMs,
      shownAtTick: predictedAt,
      hostAtTick: killedAt,
      confirmed,
      rejected,
      minDrawn: round(minDrawn),
      reach: round(reach),
    }),
  )
}

if (process.argv.includes('--trace')) {
  const { world, hunter, prey, a, b, escape } = pursuit(12, 250)
  world.onRivalDecision = (decision) => {
    if (decision.tick === 8 && decision.attacker.id === a.id && decision.target.id === b.id)
      console.log(JSON.stringify(decision, null, 2))
  }
  for (let tick = 1; tick <= 8; tick++)
    world.step(
      new Map([
        [hunter.id, { ...right, ...(tick === 8 ? { view: 1 } : {}) }],
        [prey.id, escape],
      ]),
    )
}
