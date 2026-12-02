import assert from 'node:assert/strict'
import { arenaConfig, simulationConfig } from '@mutant-io/game-config'
import { ARENA_PROTOCOL, type ArenaSnapshot, type InputFrame } from '@mutant-io/shared'
import {
  Arena,
  absorptionVerdict,
  idleInput,
  moveCell,
  radiusForMass,
  rewindTicks,
  type PlayerInput,
} from '@mutant-io/simulation'
import { ArenaReplica } from '../../apps/client/src/network/replica.js'
import { InterestView } from '../../apps/server/src/room-snapshot.js'

const hz = simulationConfig.ticksPerSecond
const stepMs = 1000 / hz
const right: PlayerInput = { steering: { mode: 'direction', x: 1, y: 0 } }
const caps = [0, 50, 100, 150, 250]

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

function trial(gap: number, capMs: number, age: number) {
  const { world, hunter, prey, a, b, escape } = pursuit(gap, capMs)
  for (let n = 0; n < 20; n++) {
    world.step(
      new Map([
        [hunter.id, { ...right, ...(world.tick >= age ? { view: world.tick + 1 - age } : {}) }],
        [prey.id, escape],
      ]),
    )
    if (!world.entities.has(b.id)) break
    assert.equal(absorptionVerdict(world, a, b).reason, 'distance')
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
  assert.equal(pursuitKills, 0, 'a parallel pursuit gained a kill')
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

/** Sample actual replica draw positions, with sequenced inputs and snapshots delayed independently. */
for (const oneWayTicks of [0, 2, 5, 7, 13]) {
  const { world, hunter, prey, a, b, escape } = pursuit(12, 0)
  const view = new InterestView(),
    replica = new ArenaReplica()
  const queue: { due: number; frame: ArenaSnapshot }[] = []
  const inputs: { due: number; command: InputFrame }[] = []
  let held: PlayerInput = right,
    ack = 0
  replica.apply(structuredClone(view.frame(world, hunter, 0)), 0)
  let falseCover = 0,
    frames = 0,
    minDrawn = Infinity,
    minHost = Infinity,
    maxHost = 0
  const firstMeasured = Math.max(12, oneWayTicks + 8)
  for (let n = 1; n < firstMeasured + 15; n++) {
    const command = { ...right, seq: n, v: ARENA_PROTOCOL }
    replica.predict(command)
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
      const own = [...replica.displayCells()][0]!,
        rival = replica.world.arena.entities.get(b.id)!
      const p = replica.position(own, alpha),
        q = replica.position(rival, alpha)
      const shown = Math.hypot(q.x - p.x, q.y - p.y)
      const host = absorptionVerdict(world, a, b)
      if (n < firstMeasured) continue
      frames++
      minHost = Math.min(minHost, host.distance)
      maxHost = Math.max(maxHost, host.distance)
      minDrawn = Math.min(minDrawn, shown)
      if (shown <= host.reach && host.reason === 'distance') falseCover++
    }
  }
  assert.equal(hunter.opponentsDefeated, 0)
  assert.equal(falseCover, 0, 'drawn overlap exceeded host reach')
  const round = (n: number) => +n.toFixed(2)
  console.log(
    JSON.stringify({
      rttMs: round(oneWayTicks * stepMs * 2),
      frames,
      falseCover,
      minDrawn: round(minDrawn),
      reach: round(a.radius - b.radius * arenaConfig.consumeDepth),
      hostDistance: [round(minHost), round(maxHost)],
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
