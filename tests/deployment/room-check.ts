import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from 'colyseus.js'
import { speciesRules } from '@mutant-io/game-config'
import {
  ARENA_PROTOCOL,
  PRIVATE_ARENA,
  defaultPrivateSettings,
  lobbyLimits,
  type ArenaWireFrame,
} from '@mutant-io/shared'
import { ArenaPeer } from '../../apps/server/test/peer.js'

const origin = new URL(process.env.PLAYTEST_BASE_URL || 'https://localhost:18443')
assert.equal(origin.protocol, 'https:')
const endpoint = origin.origin.replace(/^https:/, 'wss:') + '/arena-net'
const watchEvents = process.argv.includes('--events')
const guests = watchEvents ? 2 : Number(process.argv[2] ?? 10)
const secondsArg = process.argv.find((arg) => arg.startsWith('--seconds='))?.slice(10)
const duration = Number(secondsArg ?? (process.argv.includes('--minute') ? 60 : 15))
assert(Number.isInteger(duration) && duration >= 5 && duration <= 120)
const joinInterval = Number(
  process.argv
    .find((arg) => arg.startsWith('--join-interval-ms='))
    ?.slice('--join-interval-ms='.length) ?? 0,
)
assert(Number.isInteger(joinInterval) && joinInterval >= 0 && joinInterval <= 15000)
const sampleMs = duration * 1000
assert.ok([1, 2, 10, 25].includes(guests))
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
    capacity: Math.max(lobbyLimits.minCapacity, guests),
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
  let lastAdmission = performance.now()
  for (let i = 1; i < guests; i++) {
    await delay(Math.max(0, lastAdmission + joinInterval - performance.now()))
    lastAdmission = performance.now()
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
  assert.ok(
    peers.every((p) => p.frame && p.standings.connected === guests),
    'Full room baseline missing: ' +
      JSON.stringify(
        peers.map((p) => ({
          open: p.room.connection.isOpen,
          frames: p.frames,
          connected: p.standings.connected,
        })),
      ),
  )
  const closeReasons = new Map<string, number>()
  for (const peer of peers)
    peer.room.onLeave((code, reason) => {
      const label = String(code) + (reason === 'Slow connection' ? ' slow connection' : '')
      closeReasons.set(label, (closeReasons.get(label) ?? 0) + 1)
    })
  const driverLoop = monitorEventLoopDelay({ resolution: 10 })
  driverLoop.enable()
  const cpuStart = process.cpuUsage()
  const startedAt = Date.now()
  const initialFrames = peers.map((peer) => peer.frames)
  const start = performance.now(),
    frameStart = peers.reduce((sum, p) => sum + p.frames, 0),
    tick = host.frame!.tick
  let turn = 0
  let maximumQueue: number | null = null
  let maximumSkipped: number | null = null
  let largestTickSpread = 0
  const serverIntervals: number[] = [],
    arrivalIntervals: number[] = []
  let previousSent: number | undefined, previousArrival: number | undefined
  const stopTiming = host.room.onMessage('frame', (frame: ArenaWireFrame) => {
    if (frame.sentAt === undefined) return
    const arrival = performance.now()
    if (
      previousSent !== undefined &&
      previousArrival !== undefined &&
      serverIntervals.length < 4096
    ) {
      serverIntervals.push(frame.sentAt - previousSent)
      arrivalIntervals.push(arrival - previousArrival)
    }
    previousSent = frame.sentAt
    previousArrival = arrival
  })
  const deadline = start + (watchEvents ? 540000 : sampleMs)
  while (performance.now() < deadline) {
    turn++
    const seatTicks = peers.map((p) => p.frame!.tick)
    largestTickSpread = Math.max(largestTickSpread, Math.max(...seatTicks) - Math.min(...seatTicks))
    for (const [i, peer] of peers.entries()) {
      if (!peer.room.connection.isOpen) continue
      const frame = peer.frame!
      if (frame.timing) {
        maximumSkipped = Math.max(maximumSkipped ?? 0, frame.timing.skipped)
        if (frame.timing.queuedBytes !== undefined)
          maximumQueue = Math.max(maximumQueue ?? 0, frame.timing.queuedBytes)
      }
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
  driverLoop.disable()
  const driverCpu = process.cpuUsage(cpuStart)
  stopTiming()
  function intervals(values: number[]) {
    if (!values.length) return null
    values.sort((a, b) => a - b)
    return {
      samples: values.length,
      medianMs: +values[Math.ceil(values.length * 0.5) - 1]!.toFixed(1),
      p95Ms: +values[Math.ceil(values.length * 0.95) - 1]!.toFixed(1),
      maxMs: +values.at(-1)!.toFixed(1),
    }
  }
  const disconnects = peers.filter((p) => !p.room.connection.isOpen).length
  console.info(
    JSON.stringify({
      guests,
      startedAt: new Date(startedAt).toISOString(),
      endedAt: new Date().toISOString(),
      minimumSeatHz: +Math.min(
        ...peers.map((p, i) => (p.frames - initialFrames[i]!) / seconds),
      ).toFixed(2),
      maximumSeatHz: +Math.max(
        ...peers.map((p, i) => (p.frames - initialFrames[i]!) / seconds),
      ).toFixed(2),
      seconds: +seconds.toFixed(2),
      tickHz: +((host.frame!.tick - tick) / seconds).toFixed(2),
      snapshotsPerGuestHz: +(
        (peers.reduce((sum, p) => sum + p.frames, 0) - frameStart) /
        guests /
        seconds
      ).toFixed(2),
      disconnects,
      observedCloseCodes: Object.fromEntries(closeReasons),
      driverLoopP95Ms: +(driverLoop.percentile(95) / 1e6).toFixed(2),
      driverLoopMaxMs: +(driverLoop.max / 1e6).toFixed(2),
      driverCpuPercentOneCore: +((driverCpu.user + driverCpu.system) / 10000 / seconds).toFixed(2),
      sampledMaxServerQueueBytes: maximumQueue,
      sampledMaxLifetimeSkippedPerSeat: maximumSkipped,
      maxDeliveredTickSpread: largestTickSpread,
      firstSeatServerSendIntervals: intervals(serverIntervals),
      firstSeatWanArrivalIntervals: intervals(arrivalIntervals),
      ...(watchEvents
        ? { confirmedAbility, events: Object.fromEntries([...phases].map(([k, v]) => [k, [...v]])) }
        : {}),
    }),
  )
  assert.equal(disconnects, 0, 'Disconnected guests during the measured window')
  assert.ok(
    peers.every((p) => p.standings.connected === guests),
    'Host published full room occupancy',
  )
  if (watchEvents) {
    assert.ok(confirmedAbility)
    for (const kind of ['golden-rain', 'black-hole'])
      assert.ok(phases.get(kind)?.has('active'), kind)
  }
} finally {
  await Promise.all(peers.map((p) => p.leave()))
}
