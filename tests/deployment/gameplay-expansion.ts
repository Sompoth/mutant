import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { Client } from 'colyseus.js'
import {
  arenaConfig,
  bountyRules,
  fieldRewards,
  speciesRules,
  worldEventRules,
  type Species,
  type WorldEventKind,
} from '@mutant-io/game-config'
import {
  ARENA_PROTOCOL,
  PRIVATE_ARENA,
  defaultPrivateSettings,
  isInputFrame,
  type ArenaWireFrame,
  type GuestProfile,
} from '@mutant-io/shared'
import {
  idleInput,
  type ArenaEvent,
  type Cell,
  type Point,
  type PlayerInput,
} from '@mutant-io/simulation'
import { ArenaPeer } from '../../apps/server/test/peer.js'

const origin = new URL(process.env.PLAYTEST_BASE_URL ?? 'https://localhost:18443')
assert.equal(origin.protocol, 'https:')
const endpoint = origin.origin.replace(/^https:/, 'wss:') + '/arena-net'
const password = randomBytes(18).toString('hex')
const peers: ArenaPeer[] = []
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const center = { x: arenaConfig.size / 2, y: arenaConfig.size / 2 }
const target = (p: Point) => ({ mode: 'target' as const, x: p.x, y: p.y })
function send(p: ArenaPeer, input: PlayerInput) {
  assert(isInputFrame({ v: ARENA_PROTOCOL, seq: 1, ...input }), 'invalid guest test input')
  return p.input(input)
}
const go = (p: ArenaPeer, goal: Point) => send(p, { steering: target(goal) })
const kinds = ['treasure-zone', 'world-boss', 'portals', 'king-arena'] as const
const stage = (name: string, values: Record<string, unknown>) =>
  console.info(JSON.stringify({ stage: name, ...values }))
const started = performance.now()
function observeSocket(peer: ArenaPeer) {
  const index = peers.indexOf(peer)
  peer.room.onLeave((code, reason) => {
    if (open)
      stage('socket-close', {
        seat: index,
        code,
        slow: reason === 'Slow connection',
        elapsedSeconds: Math.round((performance.now() - started) / 1000),
      })
  })
}
let open = true
function cell(p: ArenaPeer) {
  const cells = [...p.bodies.values()].filter(
    (e): e is Cell => e.kind === 'cell' && e.owner === p.frame?.self.id,
  )
  return cells.sort((a, b) => b.mass - a.mass)[0]
}
function forage(p: ArenaPeer, toward?: Point) {
  const c = cell(p)
  if (!c) return
  const items = [...p.bodies.values()]
  const obstacles = items.filter(
    (e) => e.kind === 'hazard' || (e.kind === 'cell' && e.owner !== c.owner),
  )
  const food = items.filter(
    (e) => e.kind === 'food' && obstacles.every((h) => distance(h, e) > h.radius + c.radius + 42),
  )
  const score = (e: Point) => distance(e, c) + (toward ? distance(e, toward) * 0.35 : 0)
  food.sort((a, b) => score(a) - score(b))
  go(p, food[0] ?? toward ?? center)
}
async function until(label: string, test: () => boolean, seconds = 15, act?: () => void) {
  const end = performance.now() + 1000 * seconds
  while (open && !test() && performance.now() < end) {
    assert(
      peers.every((p) => p.room.connection.isOpen),
      'guest disconnected during ' + label,
    )
    act?.()
    await wait(150)
  }
  assert(open && test(), label)
}
async function admission(path: string, body: unknown) {
  const r = await fetch(new URL('/arena-net/lobby/' + path, origin), {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: origin.origin },
    body: JSON.stringify(body),
  })
  assert.equal(r.status, 200, 'private admission')
  return ((await r.json()) as { ticket: string }).ticket
}
async function mutations(actor: ArenaPeer, counter: ArenaPeer) {
  const equipped: Species[] = []
  const own = (fn: (e: ArenaEvent) => boolean) =>
    actor.events.filter((e) => e.owner === actor.frame!.self.id && fn(e))
  async function equip(species: Species) {
    const rule = speciesRules[species]
    await until(
      'earn ' + species,
      () => actor.frame!.self.peakMass >= rule.unlockMass,
      270,
      () => forage(actor),
    )
    const seq = send(actor, { ...idleInput, evolve: species })
    await until(
      'equip ' + species,
      () =>
        actor.frame?.self.species === species &&
        !!own((e) => e.kind === 'evolve' && e.inputSeq === seq).length,
    )
    equipped.push(species)
  }
  async function align() {
    send(actor, idleInput)
    await wait(650)
    const c = cell(actor)!,
      other = cell(counter)!
    const offset = c.radius + other.radius + 100
    const length = distance(c, other) || 1
    const spot = {
      x: c.x + ((other.x - c.x) / length) * offset,
      y: c.y + ((other.y - c.y) / length) * offset,
    }
    await until(
      'approach within counter range',
      () => distance(cell(counter)!, spot) < 20,
      90,
      () => go(counter, spot),
    )
    send(counter, idleInput)
    await wait(600)
    assert(distance(cell(actor)!, cell(counter)!) < offset + 35)
  }
  async function ready() {
    await until(
      'host ability cooldown',
      () => actor.frame!.self.abilityReadyAt <= actor.frame!.tick,
      40,
    )
  }
  await equip('predator')
  await equip('lancer')
  await align()
  await ready()
  const rush = send(actor, { ...idleInput, ability: true })
  await wait(145)
  const wave = send(counter, { ...idleInput, tool: 'wave' })
  await until(
    'authoritative wave cancellation',
    () => own((e) => e.kind === 'ability-end' && e.cancelledBy === 'wave').length === 1,
  )
  await until(
    'matching counter and cast receipts',
    () =>
      own((e) => e.kind === 'ability-start' && e.inputSeq === rush).length === 1 &&
      counter.events.some(
        (e) => e.inputSeq === wave && e.tool === 'wave' && e.disrupted === 'dash',
      ),
  )
  assert.equal(actor.frame!.self.charges.lancer, speciesRules.lancer.ability.charges - 1)
  stage('lance-interrupted', {
    peak: actor.frame!.self.peakMass,
    food: actor.frame!.self.foodEaten,
    charges: actor.frame!.self.charges.lancer,
  })

  await equip('predator')
  await equip('wisp')
  await align()
  await ready()
  const tissue = cell(actor)!.id
  assert(counter.bodies.has(tissue), 'visible specialist before casting')
  const veil = send(actor, { ...idleInput, ability: true })
  await until(
    'remote concealment',
    () =>
      !counter.bodies.has(tissue) &&
      own((e) => e.kind === 'ability-start' && e.inputSeq === veil).length === 1,
  )
  const eject = send(actor, { ...idleInput, eject: true, ejectTarget: center })
  await until(
    'aggression ends phase',
    () =>
      own((e) => e.kind === 'eject' && e.inputSeq === eject).length === 1 &&
      own((e) => e.cancelledBy === 'aggression').length === 1 &&
      counter.bodies.has(tissue),
  )
  stage('veil-ended-on-eject', { charges: actor.frame!.self.charges.wisp })

  await equip('titan')
  await equip('bastion')
  await align()
  await ready()
  const shell = send(actor, { ...idleInput, ability: true })
  await until(
    'shell begins',
    () => own((e) => e.kind === 'ability-start' && e.inputSeq === shell).length === 1,
  )
  const bolt = send(counter, { steering: target(cell(actor)!), tool: 'disruptor' })
  await wait(130)
  send(counter, idleInput)
  await until(
    'shell disrupted',
    () =>
      own((e) => e.cancelledBy === 'disruptor').length === 1 &&
      counter.events.some((e) => e.inputSeq === bolt && e.disrupted === 'shield'),
  )
  send(counter, idleInput)
  stage('shell-disrupted', {
    equipped,
    peak: actor.frame!.self.peakMass,
    charges: actor.frame!.self.charges.bastion,
  })
}
async function objectives(runner: ArenaPeer) {
  const bossOnly = process.argv.includes('--boss-only')
  const required = bossOnly ? (['world-boss'] as const) : kinds
  const seen = new Map<WorldEventKind, Set<string>>(),
    qualified = new Map<WorldEventKind, number>()
  const trips = new Set<number>()
  let duplicateTrips = 0,
    contract = false,
    lastId = -1
  const stop = runner.room.onMessage('frame', (wire: ArenaWireFrame) => {
    for (const e of wire.events ?? [])
      if (e.kind === 'transit' && e.owner === runner.frame?.self.id && e.occurredAt !== undefined) {
        if (trips.has(e.occurredAt)) duplicateTrips++
        trips.add(e.occurredAt)
      }
  })
  const began = performance.now()
  try {
    await until(
      'naturally scheduled objectives and host participation',
      () =>
        (contract || bossOnly) &&
        required.every((k) => qualified.has(k) && seen.get(k)?.has('completed')),
      1200,
      () => {
        const f = runner.frame!,
          e = f.worldEvent,
          c = cell(runner)
        if (!c) {
          if (f.self.diedAt !== null) runner.respawn()
          return
        }
        const mark = runner.standings.bounty
        if (
          !contract &&
          mark &&
          peers.every(
            (p) =>
              p.standings.bounty?.owner === mark.owner && p.standings.bounty?.until === mark.until,
          )
        ) {
          for (const coord of [mark.x, mark.y])
            assert(
              Math.abs(
                coord * bountyRules.gridDivisions -
                  0.5 -
                  Math.round(coord * bountyRules.gridDivisions - 0.5),
              ) < 1e-6,
            )
          contract = true
          stage('bounty-on-all-seats', {
            guests: peers.length,
            sectorGrid: bountyRules.gridDivisions,
            survivalFood: mark.survivalFood,
          })
        }
        if (
          e.kind &&
          peers.every(
            (p) => p.frame?.worldEvent.id === e.id && p.frame.worldEvent.phase === e.phase,
          )
        ) {
          const phases = seen.get(e.kind) ?? new Set<string>()
          if (!phases.has(e.phase) && e.phase !== 'cooldown')
            stage('world-event', {
              kind: e.kind,
              phase: e.phase,
              elapsedSeconds: Math.round((performance.now() - began) / 1000),
            })
          phases.add(e.phase)
          seen.set(e.kind, phases)
        }
        if (e.phase === 'completed' && required.some((k) => k === e.kind)) {
          assert(
            f.participation?.qualified || (e.kind && qualified.has(e.kind)),
            'guest missed the completed objective ' + e.kind,
          )
        }
        if (e.kind && f.participation?.qualified && !qualified.has(e.kind)) {
          qualified.set(e.kind, f.participation.points ?? 0)
          stage('qualified', { kind: e.kind, points: f.participation.points ?? 0 })
        }
        if (
          !e.kind ||
          !e.center ||
          !kinds.some((k) => k === e.kind) ||
          e.phase === 'completed' ||
          e.phase === 'cooldown' ||
          e.phase === 'scheduled'
        ) {
          if (
            c.mass <
            (process.argv.includes('--objectives-only') ? bountyRules.minimumMass + 25 : 205)
          )
            forage(runner, center)
          else if (distance(c, center) > 380) go(runner, center)
          else send(runner, idleInput)
          return
        }
        if (e.kind === 'treasure-zone') {
          const caches = [...runner.bodies.values()].filter(
            (b) => b.kind === 'food' && b.eventId === e.id,
          )
          caches.sort((a, b) => distance(a, c) - distance(b, c))
          go(runner, caches[0] ?? e.center)
        } else if (e.kind === 'world-boss') {
          const hold = { x: e.center.x + Math.max(c.radius + 95, 205), y: e.center.y }
          send(runner, {
            steering: target(hold),
            ...(e.phase !== 'announced' && distance(c, e.center) < 375
              ? { eject: true, ejectTarget: e.center }
              : {}),
          })
        } else if (e.kind === 'portals' && e.exit) {
          if (f.participation?.qualified) send(runner, idleInput)
          else go(runner, distance(e.center, c) < distance(e.exit, c) ? e.center : e.exit)
        } else if (e.kind === 'king-arena') {
          go(runner, e.center)
          if (lastId !== e.id)
            for (const p of peers) {
              const by = cell(p)
              if (
                p !== runner &&
                by &&
                distance(by, e.center) < worldEventRules[e.kind].radius + 100
              )
                go(p, { x: e.center.x + (e.center.x < center.x ? 750 : -750), y: e.center.y })
            }
          lastId = e.id
        }
      },
    )
    assert.equal(duplicateTrips, 0)
    if (!bossOnly) assert.equal(trips.size, 1, 'one physical portal entry')
    stage('objectives-complete', {
      seconds: Math.round((performance.now() - began) / 1000),
      qualified: Object.fromEntries(qualified),
      phases: Object.fromEntries([...seen].map(([k, p]) => [k, [...p]])),
      portalReceipts: trips.size,
    })
  } finally {
    stop()
  }
}
async function publicSurvival() {
  const headers = {
    'Content-Type': 'application/json',
    'X-Mutant-Request': '1',
    Origin: origin.origin,
  }
  const credentials: string[] = []
  async function profile(cookie: string): Promise<GuestProfile> {
    const res = await fetch(new URL('/arena-net/account/profile', origin), { headers: { cookie } })
    assert.equal(res.status, 200)
    return (await res.json()) as GuestProfile
  }
  for (let index = 0; index < bountyRules.minimumHumans; index++) {
    const res = await fetch(new URL('/arena-net/account/session', origin), {
      method: 'POST',
      headers,
      body: '{}',
    })
    assert.equal(res.status, 200)
    const cookie = res.headers.get('set-cookie')!.split(';')[0]!
    assert(!credentials.includes(cookie))
    credentials.push(cookie)
    const initial = await profile(cookie)
    assert.equal(initial.stats.lives, 0)
    const admission = await fetch(new URL('/arena-net/account/ticket', origin), {
      method: 'POST',
      headers: { ...headers, cookie },
      body: '{}',
    })
    assert.equal(admission.status, 200)
    const { ticket } = (await admission.json()) as { ticket: string }
    peers.push(
      await ArenaPeer.join(endpoint, 'Field survey ' + (index + 1), peers[0]?.room.roomId, ticket),
    )
  }
  await until('tracked guest lives', () => peers.every((p) => p.frame && p.progress === 'tracking'))
  peers.forEach(observeSocket)
  const lastRevive = new Map<ArenaPeer, number>()
  const announced = new Set<string>()
  const began = performance.now()
  await until(
    'survival contract completed',
    () => peers.some((p) => p.notices.includes('Bounty survived')),
    540,
    () => {
      const now = performance.now()
      const mark = peers[0]!.standings.bounty
      if (
        mark &&
        !announced.has(mark.owner + '/' + mark.until) &&
        peers.every(
          (p) =>
            p.standings.bounty?.owner === mark.owner && p.standings.bounty?.until === mark.until,
        )
      ) {
        announced.add(mark.owner + '/' + mark.until)
        stage('public-contract', {
          afterSeconds: Math.round((now - began) / 1000),
          witnesses: peers.length,
        })
      }
      for (const peer of peers) {
        const self = cell(peer)
        if (!self) {
          if (now - (lastRevive.get(peer) ?? 0) > 1800 && peer.frame!.self.diedAt !== null) {
            peer.respawn()
            lastRevive.set(peer, now)
          }
          continue
        }
        const threats = [...peer.bodies.values()].filter(
          (v): v is Cell =>
            v.kind === 'cell' &&
            v.owner !== self.owner &&
            v.mass > self.mass * 1.12 &&
            distance(v, self) < v.radius + self.radius + 320,
        )
        threats.sort((a, b) => distance(a, self) - a.radius - distance(b, self) + b.radius)
        const near = threats[0]
        if (near) {
          const d = Math.max(1, distance(near, self))
          go(peer, {
            x: Math.max(
              150,
              Math.min(arenaConfig.size - 150, self.x + ((self.x - near.x) * 550) / d),
            ),
            y: Math.max(
              150,
              Math.min(arenaConfig.size - 150, self.y + ((self.y - near.y) * 550) / d),
            ),
          })
        } else forage(peer)
      }
    },
  )
  const winners = peers.filter((p) => p.notices.includes('Bounty survived'))
  assert.equal(winners.length, 1)
  const winner = winners[0]!,
    grants = winner.notices.filter((n) => n === 'Bounty survived').length
  assert.equal(grants, 1)
  const credential = credentials[peers.indexOf(winner)]!,
    before = await profile(credential)
  const hostFood = winner.frame!.self.foodEaten
  open = false
  await winner.leave()
  const end = performance.now() + 20000
  let after = await profile(credential)
  while (after.stats.lives <= before.stats.lives && performance.now() < end) {
    await wait(300)
    after = await profile(credential)
  }
  assert.equal(after.stats.lives, before.stats.lives + 1)
  assert(
    after.coins - before.coins >= fieldRewards['bounty-survive'].coins &&
      after.xp - before.xp >= fieldRewards['bounty-survive'].xp,
  )
  stage('public-survival-settled', {
    seconds: Math.round((performance.now() - began) / 1000),
    liveNotices: grants,
    finalizedLives: after.stats.lives - before.stats.lives,
    hostFood,
    coinDelta: after.coins - before.coins,
    xpDelta: after.xp - before.xp,
    activeContractsObserved: announced.size,
  })
}
async function privateChecks() {
  const ticket = await admission('rooms', {
    ...defaultPrivateSettings,
    name: 'Mutation field verification',
    capacity: 3,
    bots: false,
    frequency: 'frequent',
    password,
  })
  const a = new ArenaPeer(
    await new Client(endpoint).create(PRIVATE_ARENA, {
      v: ARENA_PROTOCOL,
      ticket,
      nickname: 'Mutation QA',
    }),
  )
  peers.push(a)
  await until('room admission', () => !!a.privateInfo)
  for (const nickname of ['Objective QA', 'Counter QA']) {
    const grant = await admission('invite/' + a.privateInfo!.code, { password })
    peers.push(
      new ArenaPeer(
        await new Client(endpoint).joinById(a.room.roomId, {
          v: ARENA_PROTOCOL,
          ticket: grant,
          nickname,
        }),
      ),
    )
  }
  await until('three live guests', () =>
    peers.every((p) => !!cell(p) && p.standings.connected === 3),
  )
  assert.equal(new Set(peers.map((p) => p.frame!.self.id)).size, 3)
  assert(peers.every((p) => !p.frame!.eventTools))
  peers.forEach(observeSocket)
  stage('private-seats-ready', { guests: peers.length })
  const tasks: Promise<void>[] = []
  const watch = (name: string, task: Promise<void>) =>
    task.catch((error: unknown) => {
      stage(name + '-failure', { error: String(error) })
      throw error
    })
  if (!process.argv.includes('--objectives-only') && !process.argv.includes('--boss-only'))
    tasks.push(watch('mutations', mutations(a, peers[2]!)))
  if (!process.argv.includes('--mutations-only'))
    tasks.push(watch('objectives', objectives(peers[1]!)))
  const checks = await Promise.allSettled(tasks)
  for (const check of checks) if (check.status === 'rejected') throw check.reason
}
try {
  if (process.argv.includes('--public-survival')) await publicSurvival()
  else await privateChecks()
} finally {
  open = false
  await Promise.allSettled(peers.map((p) => p.leave()))
}
