import os from 'node:os'
import { performance, monitorEventLoopDelay } from 'node:perf_hooks'
import type { Socket } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { createGameServer } from '../../apps/server/src/server.js'
import { testDatabase } from '../../apps/server/test/database.js'
import { requestedWorldEvent } from './event-option.js'
import { ArenaPeer } from '../../apps/server/test/peer.js'
import {
  botConfig,
  networkConfig,
  simulationConfig,
  worldEventConfig,
} from '@mutant-io/game-config'
import { FixedStepClock, groupCenter, type Arena } from '@mutant-io/simulation'

const seconds = Number(process.argv.find((a) => a.startsWith('--seconds='))?.split('=')[1] ?? 15)
if (!Number.isInteger(seconds) || seconds < 3 || seconds > 600)
  throw new Error('Use --seconds=3 through --seconds=600.')
const requestedEvent = requestedWorldEvent(process.argv)
const round = (value: number) => Number(value.toFixed(2))
const mib = (bytes: number) => round(bytes / 1048576)
const samples: number[] = []
let measuring = false,
  latest: Arena | undefined
const database = process.argv.includes('--cosmetics') ? await testDatabase() : undefined
const server = createGameServer({
  ...(database ? { progression: database.service } : {}),
  handleSignals: false,
  arena: {
    onTick: (ms, world) => {
      latest = world
      if (measuring) samples.push(ms)
    },
  },
})
const sockets = new Set<Socket>()
let closedIn = 0,
  closedOut = 0
server.httpServer.on('connection', (socket) => {
  sockets.add(socket)
  socket.once('close', () => {
    closedIn += socket.bytesRead
    closedOut += socket.bytesWritten
    sockets.delete(socket)
  })
})
function bytes() {
  let rx = closedIn,
    tx = closedOut
  for (const socket of sockets) {
    rx += socket.bytesRead
    tx += socket.bytesWritten
  }
  return { rx, tx }
}
async function measure(count: number, endpoint: string) {
  const peers: ArenaPeer[] = []
  let drive: ReturnType<typeof setInterval> | undefined
  const loop = monitorEventLoopDelay({ resolution: 10 })
  try {
    for (let i = 0; i < count; i++) {
      let ticket: string | undefined
      if (database) {
        const secret = await database.repo.session(),
          account = await database.repo.authenticate(secret)
        await database.repo.equip(account, 'field-scout', false)
        ticket = await database.repo.ticket(account, secret)
      }
      peers.push(await ArenaPeer.join(endpoint, 'Load ' + (i + 1), peers[0]?.room.roomId, ticket))
    }
    const timeout = performance.now() + 5000
    while (peers.some((p) => !p.frame || p.standings.connected !== count)) {
      if (performance.now() > timeout) throw new Error('Guests did not enter one room')
      await delay(25)
    }
    let cycle = 0,
      sent = 0,
      lastPulse = performance.now()
    const inputClock = new FixedStepClock()
    const driveInputs = () => {
      cycle++
      for (const [i, peer] of peers.entries()) {
        if (peer.frame?.self.diedAt != null) {
          if ((cycle + i) % 30 === 0) peer.respawn()
          continue
        }
        // Different headings spread the initial cluster; periodically split, eject and brake.
        const theta = i * 2.39996 + Math.sin(cycle / 80 + i) * 0.65
        const steering =
          (cycle + i) % 140 < 12
            ? { mode: 'idle' as const }
            : { mode: 'direction' as const, x: Math.cos(theta), y: Math.sin(theta) }
        peer.input({
          steering,
          split: (cycle + i * 5) % 240 === 40,
          eject: (cycle + i * 3) % 80 === 10,
        })
        sent++
      }
    }
    drive = setInterval(() => {
      const now = performance.now()
      inputClock.advance(now - lastPulse, driveInputs)
      lastPulse = now
    }, 1000 / simulationConfig.ticksPerSecond)
    await delay(
      2000 +
        (Math.max(0, botConfig.targetPopulation - count) *
          botConfig.populationIntervalTicks *
          1000) /
          simulationConfig.ticksPerSecond,
    )
    if (requestedEvent) {
      const world = latest,
        owner = world?.players.get(peers[0]!.frame!.self.id)
      if (!world || !owner || !world.worldEvents.trigger(world, requestedEvent, groupCenter(owner)))
        throw Error('Could not schedule the workload event')
      const timeout = performance.now() + (worldEventConfig.announcement + 10) * 1000
      while (world.worldEvents.state.phase === 'announced') {
        if (performance.now() > timeout) throw Error('Workload event did not activate')
        await delay(50)
      }
      if (world.worldEvents.state.phase !== 'active')
        throw Error('Expected an active workload event')
    }
    const botSeatsAtStart = (latest?.players.size ?? count) - count
    const initialFrames = peers.reduce((n, p) => n + p.frames, 0),
      first = bytes(),
      initialSent = sent
    const start = performance.now(),
      initialRss = process.memoryUsage().rss
    const cpu = process.cpuUsage()
    samples.length = 0
    loop.enable()
    measuring = true
    await delay(seconds * 1000)
    measuring = false
    loop.disable()
    const elapsed = (performance.now() - start) / 1000,
      last = bytes(),
      consumed = process.cpuUsage(cpu)
    const world = latest
    const humans = new Set(peers.map((p) => p.frame!.self.id))
    if (
      !world ||
      !samples.length ||
      humans.size !== count ||
      [...humans].some((id) => !world.players.has(id)) ||
      peers.some((p) => p.standings.connected !== count) ||
      peers.some((p) => !p.room.connection.isOpen)
    )
      throw new Error('Incomplete room sample')
    const frames = peers.reduce((n, p) => n + p.frames, 0) - initialFrames
    samples.sort((a, b) => a - b)
    const entities = {
      food: world.foodCount,
      hazards: world.hazards.size,
      pellets: world.pellets.size,
      humanCells: [...world.players.values()].reduce(
        (n, p) => n + (humans.has(p.id) ? p.cells.size : 0),
        0,
      ),
      aiCells: [...world.players.values()].reduce(
        (n, p) => n + (humans.has(p.id) ? 0 : p.cells.size),
        0,
      ),
    }
    console.log(
      JSON.stringify({
        ...(requestedEvent
          ? { event: requestedEvent, eventPhaseAtEnd: world.worldEvents.state.phase }
          : {}),
        equippedGuests: database ? count : 0,
        humanGuests: count,
        botSeatsAtStart,
        botSeatsAtEnd: world.players.size - count,
        livingBotsAtEnd: [...world.players.values()].filter(
          (p) => !humans.has(p.id) && p.cells.size,
        ).length,
        seconds: round(elapsed),
        entities,
        ticks: samples.length,
        tickHz: round(samples.length / elapsed),
        tickP50Ms: round(samples[Math.floor(samples.length * 0.5)]!),
        tickP95Ms: round(samples[Math.floor(samples.length * 0.95)]!),
        tickMaxMs: round(samples.at(-1)!),
        framesPerClientHz: round(frames / elapsed / count),
        inputsPerSecond: round((sent - initialSent) / elapsed),
        rxKiBs: round((last.rx - first.rx) / 1024 / elapsed),
        txKiBs: round((last.tx - first.tx) / 1024 / elapsed),
        rssStartMiB: mib(initialRss),
        rssEndMiB: mib(process.memoryUsage().rss),
        heapUsedMiB: mib(process.memoryUsage().heapUsed),
        eventLoopP95Ms: round(loop.percentile(95) / 1e6),
        cpuCores: round((consumed.user + consumed.system) / (elapsed * 1e6)),
      }),
    )
  } finally {
    measuring = false
    loop.disable()
    clearInterval(drive)
    await Promise.all(peers.map((p) => p.leave()))
  }
}
try {
  await server.multiplayer.listen(0, '127.0.0.1')
  const addr = server.httpServer.address()
  if (!addr || typeof addr === 'string') throw new Error('Missing listener')
  console.log(
    JSON.stringify({
      node: process.version,
      platform: os.platform() + ' ' + os.release(),
      cpu: os.cpus()[0]?.model,
      logicalCpus: os.cpus().length,
      ramGiB: round(os.totalmem() / 2 ** 30),
      transport: 'loopback, real SDK clients and server in one process',
      tickHz: simulationConfig.ticksPerSecond,
      snapshotHz: networkConfig.snapshotHz,
    }),
  )
  for (const count of [10, 25, 50]) await measure(count, 'ws://127.0.0.1:' + addr.port)
} finally {
  await server.multiplayer.gracefullyShutdown(false)
  await database?.close()
}
