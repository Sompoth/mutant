import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from 'colyseus.js'
import { speciesRules } from '@mutant-io/game-config'
import { ARENA_PROTOCOL, PRIVATE_ARENA, defaultPrivateSettings } from '@mutant-io/shared'
import { ArenaPeer } from '../../apps/server/test/peer.js'

const origin = new URL(process.env.PLAYTEST_BASE_URL || 'https://localhost:18443')
assert.equal(origin.protocol, 'https:')
const endpoint = origin.origin.replace(/^https:/, 'wss:') + '/arena-net'
const watchEvents = process.argv.includes('--events')
const guests = watchEvents ? 2 : Number(process.argv[2] ?? 10)
const sampleMs = process.argv.includes('--minute') ? 60000 : 15000
assert.ok([2, 10, 25].includes(guests))
const password = randomBytes(12).toString('hex')
async function post(path: string, body: unknown) {
  const response = await fetch(origin.origin + '/arena-net/lobby/' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: origin.origin },
    body: JSON.stringify(body),
  })
  assert.equal(response.status, 200, 'QA private room admission')
  return (await response.json()) as { ticket: string }
}
const peers: ArenaPeer[] = []
const phases = new Map<string, Set<string>>()
let confirmedAbility = false
try {
  const creation = await post('rooms', {
    ...defaultPrivateSettings,
    name: 'Release check',
    capacity: guests,
    bots: true,
    frequency: watchEvents ? 'frequent' : 'off',
    password,
  })
  const host = new ArenaPeer(
    await new Client(endpoint).create(PRIVATE_ARENA, {
      v: ARENA_PROTOCOL,
      ticket: creation.ticket,
      nickname: 'Field check',
    }),
  )
  peers.push(host)
  const limit = Date.now() + 10000
  while (!host.privateInfo && Date.now() < limit) await delay(40)
  assert.ok(host.privateInfo)
  for (let i = 1; i < guests; i++) {
    const grant = await post('invite/' + host.privateInfo.code, { password })
    peers.push(
      new ArenaPeer(
        await new Client(endpoint).joinById(host.room.roomId, {
          v: ARENA_PROTOCOL,
          ticket: grant.ticket,
          nickname: 'QA ' + i,
        }),
      ),
    )
  }
  const joined = Date.now() + 12000
  while (peers.some((p) => !p.frame || p.standings.connected !== guests) && Date.now() < joined)
    await delay(50)
  assert.ok(peers.every((p) => p.frame && p.standings.connected === guests))
  const start = performance.now(),
    frameStart = peers.reduce((sum, p) => sum + p.frames, 0),
    tick = host.frame!.tick
  let turn = 0
  const deadline = start + (watchEvents ? 540000 : sampleMs)
  while (performance.now() < deadline) {
    turn++
    for (const [i, peer] of peers.entries()) {
      const frame = peer.frame!
      if (frame.self.diedAt !== null) {
        if (turn % 5 === 0) peer.respawn()
        continue
      }
      let steering: { mode: 'direction' | 'target'; x: number; y: number } = {
        mode: 'direction',
        x: Math.cos(i + turn / 150),
        y: Math.sin(i + turn / 150),
      }
      if (watchEvents) {
        const cell = [...peer.bodies.values()].find(
          (b) => b.kind === 'cell' && b.owner === frame.self.id,
        )
        if (cell) {
          let bestDistance = Infinity
          for (const body of peer.bodies.values()) {
            if (body.kind !== 'food') continue
            const distance = Math.hypot(body.x - cell.x, body.y - cell.y)
            if (distance < bestDistance) {
              bestDistance = distance
              steering = { mode: 'target', x: body.x, y: body.y }
            }
          }
        }
      }
      peer.input({
        steering,
        ...(turn % 60 === 0 && !watchEvents ? { eject: true } : {}),
        ...(watchEvents &&
        !frame.self.species &&
        frame.self.peakMass >= speciesRules.predator.unlockMass &&
        turn % 3 === 0
          ? { evolve: 'predator' as const }
          : {}),
        ...(watchEvents && frame.self.species && !confirmedAbility && turn % 3 === 0
          ? { ability: true }
          : {}),
      })
      if (peer.events.some((e) => e.owner === frame.self.id && e.kind === 'ability-start'))
        confirmedAbility = true
    }
    const event = host.frame!.worldEvent
    if (
      watchEvents &&
      event?.kind &&
      peers.every(
        (p) => p.frame?.worldEvent?.id === event.id && p.frame.worldEvent.phase === event.phase,
      )
    ) {
      const phasesSeen = phases.get(event.kind) ?? new Set<string>()
      phasesSeen.add(event.phase)
      phases.set(event.kind, phasesSeen)
    }
    if (
      watchEvents &&
      ['golden-rain', 'black-hole'].every((k) => phases.get(k)?.has('active')) &&
      confirmedAbility
    )
      break
    await delay(watchEvents ? 120 : 33)
  }
  const seconds = (performance.now() - start) / 1000
  assert.ok(peers.every((p) => p.room.connection.isOpen && p.standings.connected === guests))
  console.info(
    JSON.stringify({
      guests,
      seconds: +seconds.toFixed(2),
      tickHz: +((host.frame!.tick - tick) / seconds).toFixed(2),
      snapshotsPerGuestHz: +(
        (peers.reduce((sum, p) => sum + p.frames, 0) - frameStart) /
        guests /
        seconds
      ).toFixed(2),
      disconnects: 0,
      ...(watchEvents
        ? { confirmedAbility, events: Object.fromEntries([...phases].map(([k, v]) => [k, [...v]])) }
        : {}),
    }),
  )
  if (watchEvents) {
    assert.ok(confirmedAbility)
    for (const kind of ['golden-rain', 'black-hole'])
      assert.ok(phases.get(kind)?.has('active'), kind)
  }
} finally {
  await Promise.all(peers.map((p) => p.leave()))
}
