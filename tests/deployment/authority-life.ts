import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { Client } from 'colyseus.js'
import { arenaConfig, speciesRules } from '@mutant-io/game-config'
import { ARENA_PROTOCOL, PRIVATE_ARENA, defaultPrivateSettings } from '@mutant-io/shared'
import { idleInput, type Cell, type Point } from '@mutant-io/simulation'
import { ArenaPeer } from '../../apps/server/test/peer.js'

const origin = new URL(process.env.PLAYTEST_BASE_URL ?? 'https://localhost:18443')
assert.equal(origin.protocol, 'https:')
const endpoint = origin.origin.replace(/^https:/, 'wss:') + '/arena-net'
const password = randomBytes(18).toString('hex')
async function admission(path: string, body: unknown) {
  const response = await fetch(new URL('/arena-net/lobby/' + path, origin), {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: origin.origin },
    body: JSON.stringify(body),
  })
  assert.equal(response.status, 200)
  return ((await response.json()) as { ticket: string }).ticket
}
function owned(peer: ArenaPeer) {
  return [...peer.bodies.values()]
    .filter((e): e is Cell => e.kind === 'cell' && e.owner === peer.frame?.self.id)
    .sort((a, b) => b.mass - a.mass)
}
function go(peer: ArenaPeer, target: Point) {
  peer.input({ steering: { mode: 'target', x: target.x, y: target.y } })
}
async function until(label: string, check: () => boolean, seconds = 15, steer?: () => void) {
  const deadline = performance.now() + seconds * 1000
  while (!check() && performance.now() < deadline) {
    steer?.()
    await wait(150)
  }
  assert(check(), label)
}
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const peers: ArenaPeer[] = []
const phases: string[] = []
try {
  const ticket = await admission('rooms', {
    ...defaultPrivateSettings,
    name: 'Authority verification',
    password,
    capacity: 2,
    bots: false,
    frequency: 'off',
  })
  const a = new ArenaPeer(
    await new Client(endpoint).create(PRIVATE_ARENA, {
      v: ARENA_PROTOCOL,
      ticket,
      nickname: 'Field host',
    }),
  )
  peers.push(a)
  await until('private room baseline', () => !!(a.frame && a.privateInfo))
  const b = new ArenaPeer(
    await new Client(endpoint).joinById(a.room.roomId, {
      v: ARENA_PROTOCOL,
      ticket: await admission('invite/' + a.privateInfo!.code, { password }),
      nickname: 'Field guest',
    }),
  )
  peers.push(b)
  await until(
    'two independently visible owners',
    () =>
      !!b.frame && owned(a).length === 1 && owned(b).length === 1 && a.standings.connected === 2,
  )
  const start = performance.now(),
    owner = a.frame!.self.id,
    victim = b.frame!.self.id
  const oldCell = owned(b)[0]!.id
  const forage = () => {
    const c = owned(a)[0]!
    const items = [...a.bodies.values()]
    const obstacles = items.filter(
      (i) => i.kind === 'hazard' || (i.kind === 'cell' && i.owner !== owner),
    )
    const food = items
      .filter(
        (i) =>
          i.kind === 'food' && obstacles.every((h) => distance(h, i) > h.radius + c.radius + 50),
      )
      .sort((x, y) => distance(c, x) - distance(c, y))[0]
    if (food) go(a, food)
  }
  const toolSeq = peers.map((p) => p.input({ ...idleInput, tool: 'dust' }))
  await until('ordinary simultaneous tools confirmed to both seats', () =>
    peers.every((p) =>
      [owner, victim].every(
        (id) =>
          p.events.filter((e) => e.kind === 'tool' && e.tool === 'dust' && e.owner === id)
            .length === 1,
      ),
    ),
  )
  peers.forEach((p, i) =>
    assert(
      p.events.some(
        (e) => e.kind === 'tool' && e.owner === p.frame!.self.id && e.inputSeq === toolSeq[i],
      ),
    ),
  )
  phases.push('simultaneous dust')
  const c = owned(a)[0]!,
    other = owned(b)[0]!
  const aimX = c.x + (c.x > other.x ? 500 : -500)
  const seq = a.input({
    ...idleInput,
    eject: true,
    ejectTarget: { x: Math.min(arenaConfig.size, Math.max(0, aimX)), y: c.y },
  })
  await until(
    'host assigns a pellet ID',
    () => !!a.events.find((e) => e.kind === 'eject' && e.inputSeq === seq)?.sourceId,
  )
  const pellet = a.events.find((e) => e.kind === 'eject' && e.inputSeq === seq)!.sourceId!
  await until(
    'owner ate the exact ejected pellet',
    () => a.events.some((e) => e.kind === 'feed' && e.owner === owner && e.sourceId === pellet),
    25,
    () => {
      const body = a.bodies.get(pellet)
      if (body) go(a, body)
    },
  )
  phases.push('eject and consume same pellet')
  await until(
    'earned attack mass',
    () =>
      owned(a)[0]!.mass >= Math.max(68, (owned(b)[0]?.mass ?? 0) * arenaConfig.consumeRatio + 6) ||
      b.frame!.self.diedAt !== null,
    100,
    forage,
  )
  const beforeAttack = owned(a)[0]!.mass
  await until(
    'last opponent cell absorbed',
    () => b.frame!.self.diedAt !== null && a.frame!.self.opponentsDefeated === 1,
    60,
    () => {
      const target = owned(b)[0]
      if (target) go(a, target)
    },
  )
  a.input(idleInput)
  const consume = (p: ArenaPeer) =>
    p.events.filter(
      (e) =>
        e.kind === 'consume' &&
        e.owner === owner &&
        e.sourceId === oldCell &&
        e.victimOwner === victim,
    )
  await until('exactly one matching consume at both seats', () =>
    peers.every((p) => consume(p).length === 1),
  )
  assert.equal(a.frame!.self.cellsEaten, 1)
  assert.equal(b.events.filter((e) => e.kind === 'death' && e.cellId === oldCell).length, 1)
  phases.push('server-authoritative absorption and death')
  b.respawn()
  await until(
    'same owner, new living cell',
    () =>
      b.frame!.self.diedAt === null &&
      b.frame!.self.id === victim &&
      owned(b).length === 1 &&
      owned(b)[0]!.id !== oldCell,
  )
  assert(!b.bodies.has(oldCell))
  phases.push('online respawn')
  const rule = speciesRules.predator
  await until(
    'earned evolution through ordinary food',
    () => a.frame!.self.peakMass >= rule.unlockMass,
    190,
    forage,
  )
  a.input({ ...idleInput, evolve: 'predator' })
  await until('paid for evolution', () => a.frame!.self.charges.predator === rule.ability.charges)
  a.input({ ...idleInput, ability: true })
  await until(
    'ability receipt and charge debit',
    () =>
      a.frame!.self.charges.predator === rule.ability.charges - 1 &&
      a.events.some((e) => e.kind === 'ability-start' && e.owner === owner),
  )
  phases.push('earned predator and activated dash')
  await wait(1200)
  assert.equal(owned(a).length, 1)
  const split = a.input({ ...idleInput, split: true })
  await until(
    'natural split',
    () => owned(a).length === 2 && a.events.some((e) => e.kind === 'split' && e.inputSeq === split),
  )
  await until(
    'natural merge after cooldown',
    () => owned(a).length === 1 && a.events.some((e) => e.kind === 'merge' && e.owner === owner),
    35,
    () => {
      const own = owned(a)
      if (own.length === 2)
        go(a, { x: (own[0]!.x + own[1]!.x) / 2, y: (own[0]!.y + own[1]!.y) / 2 })
    },
  )
  phases.push('manual split and merge')
  const home = owned(a)[0]!
  const patrol = [
    { x: home.x < arenaConfig.size / 2 ? home.x + 1800 : home.x - 1800, y: home.y },
    { x: home.x, y: home.y < arenaConfig.size / 2 ? home.y + 1800 : home.y - 1800 },
    { x: arenaConfig.size / 2, y: arenaConfig.size / 2 },
  ]
  let leg = 0
  await until(
    'natural hazard fracture',
    () => owned(a).length > 1 && a.events.some((e) => e.kind === 'fracture' && e.owner === owner),
    100,
    () => {
      const own = owned(a)[0]!
      const hazard = [...a.bodies.values()]
        .filter((e) => e.kind === 'hazard')
        .sort((x, y) => distance(own, x) - distance(own, y))[0]
      if (!hazard && distance(own, patrol[leg]!) < 100) leg = (leg + 1) % patrol.length
      go(a, hazard ?? patrol[leg]!)
    },
  )
  phases.push('hazard fracture')
  console.log(
    JSON.stringify({
      seconds: +((performance.now() - start) / 1000).toFixed(2),
      phases,
      beforeAttackMass: +beforeAttack.toFixed(2),
      food: a.frame!.self.foodEaten,
      kills: a.frame!.self.opponentsDefeated,
      fracturedCells: owned(a).length,
      returnedOwner: b.frame!.self.id === victim,
      newCell: owned(b)[0]!.id !== oldCell,
    }),
  )
} catch (error) {
  console.error('Completed public authority phases', phases)
  throw error
} finally {
  await Promise.allSettled(peers.map((p) => p.leave()))
}
