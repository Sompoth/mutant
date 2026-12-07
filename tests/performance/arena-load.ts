import os from 'node:os'
import { performance, monitorEventLoopDelay } from 'node:perf_hooks'
import type { Socket } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { publicWorld } from '../../apps/server/src/arena-room.js'
import { createGameServer } from '../../apps/server/src/server.js'
import { testDatabase } from '../../apps/server/test/database.js'
import { requestedWorldEvent } from './event-option.js'
import { ArenaPeer } from '../../apps/server/test/peer.js'
import {
  botConfig,
  counterToolIds,
  speciesChoices,
  networkConfig,
  simulationConfig,
  worldEventConfig,
} from '@mutant-io/game-config'
import { FixedStepClock, groupCenter, type Arena } from '@mutant-io/simulation'

const seconds = Number(process.argv.find((a) => a.startsWith('--seconds='))?.split('=')[1] ?? 15)
if (!Number.isInteger(seconds) || seconds < 3 || seconds > 600)
  throw new Error('Use --seconds=3 through --seconds=600.')
const counts = (process.argv.find((a) => a.startsWith('--counts='))?.slice(9) ?? '10,25,50')
  .split(',')
  .map(Number)
if (counts.some((n) => !Number.isInteger(n) || n < 2 || n > 100))
  throw Error('Use 2–100 guests per room.')
const mixed = process.argv.includes('--mixed')
const churn = process.argv.includes('--churn')
const actions: Record<string, number> = {}
const requestedEvent = requestedWorldEvent(process.argv)
const round = (value: number) => Number(value.toFixed(2))
const mib = (bytes: number) => round(bytes / 1048576)
const samples: number[] = [],
  snapshots: number[] = []
let measuring = false,
  latest: Arena | undefined
const socialTraffic = process.argv.includes('--social')
const database =
  socialTraffic || process.argv.includes('--cosmetics') ? await testDatabase() : undefined
const server = createGameServer({
  ...(database ? { progression: database.service } : {}),
  handleSignals: false,
  arena: {
    createWorld: () => publicWorld(1701),
    onSnapshotBatch: (ms) => {
      if (measuring) snapshots.push(ms)
    },
    capacity: Math.max(networkConfig.capacity, ...counts),
    onTick: (ms, world) => {
      latest = world
      if (measuring) {
        samples.push(ms)
        for (const e of world.events) {
          const key = e.tool ?? e.kind
          actions[key] = (actions[key] ?? 0) + 1
        }
      }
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
  const credentials: string[] = []
  let polls: Promise<void> | undefined,
    reading = false,
    success = 0,
    failures = 0
  const socialTimes: number[] = []
  const poll = async () => {
    for (const raw of credentials) {
      if (!reading) return
      const start = performance.now()
      try {
        const result = await fetch(endpoint.replace('ws:', 'http:') + '/social/state', {
          headers: { Cookie: 'mutant_guest=' + raw },
        })
        if (!result.ok) throw new Error('Social read failed.')
        await result.arrayBuffer()
        success++
        socialTimes.push(performance.now() - start)
      } catch {
        failures++
      }
      await delay(Math.ceil(4000 / credentials.length))
    }
    if (reading) await poll()
  }
  let drive: ReturnType<typeof setInterval> | undefined
  const loop = monitorEventLoopDelay({ resolution: 10 })
  try {
    const join = async (name: string, credential?: string) => {
      if (!mixed) return ArenaPeer.join(endpoint, name, peers[0]?.room.roomId, credential)
      if (peers[0]) return peers[0].invite(endpoint, name, credential)
      const host = await ArenaPeer.privateWithBots(
        endpoint,
        name,
        Math.min(networkConfig.capacity, Math.max(count, botConfig.targetPopulation)),
        credential,
      )
      const deadline = performance.now() + 10000
      while (!host.frame && performance.now() < deadline) await delay(20)
      if (!host.frame) {
        await host.leave()
        throw Error('Private arena did not send its admission snapshot')
      }
      return host
    }
    for (let i = 0; i < count; i++) {
      let ticket: string | undefined
      if (database) {
        const secret = await database.repo.session(),
          account = await database.repo.authenticate(secret)
        if (socialTraffic) {
          credentials.push(secret)
          await server.social!.profiles.me(account)
          await server.social!.profiles.edit(account, {
            username: 'load' + count + '_' + i,
            label: 'Field Pilot ' + i,
            avatar: 'phage',
            visibility: 'public',
            show_presence: true,
            accept_requests: true,
          })
          if (i % 2 === 1) {
            await server.social!.friends.action(account, 'request', 'load' + count + '_' + (i - 1))
            await server.social!.friends.action(
              await database.repo.authenticate(credentials[i - 1]),
              'accept',
              'load' + count + '_' + i,
            )
          }
        }
        await database.repo.equip(account, 'field-scout', false)
        ticket = await database.repo.ticket(account, secret)
      }
      peers.push(await join('Load ' + (i + 1), ticket))
    }
    const timeout = performance.now() + 5000
    while (peers.some((p) => !p.frame || p.standings.connected !== count)) {
      if (performance.now() > timeout) throw new Error('Guests did not enter one room')
      await delay(25)
    }
    // Seed a subset above the unlock thresholds; purchasing and all subsequent actions use the SDK.
    for (const [i, p] of peers.entries())
      if (i % 3 === 0) latest?.setPlayerMass(p.frame!.self.id, 580)
    let cycle = 0,
      sent = 0,
      lastPulse = performance.now()
    const inputClock = new FixedStepClock()
    const driveInputs = () => {
      cycle++
      for (const [i, peer] of peers.entries()) {
        if (!peer.room.connection.isOpen || !peer.frame) continue
        if (peer.frame.self.diedAt != null) {
          if ((cycle + i) % 30 === 0) peer.respawn()
          continue
        }
        // Different headings spread the initial cluster; periodically split, eject and brake.
        const theta = i * 2.39996 + Math.sin(cycle / 80 + i) * 0.65
        const steering =
          (cycle + i) % 140 < 12
            ? { mode: 'idle' as const }
            : { mode: 'direction' as const, x: Math.cos(theta), y: Math.sin(theta) }
        const tool = counterToolIds[(i + Math.floor(cycle / 65)) % counterToolIds.length]!
        peer.input({
          ...((cycle + i) % 65 === 2
            ? { tool, ...(peer.frame.self.toolCharges[tool] === 0 ? { buyTool: tool } : {}) }
            : {}),
          ...(i % 3 === 0 && (cycle + i) % 120 === 8
            ? { evolve: speciesChoices[i % 4]!, ability: true }
            : {}),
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
        (Math.max(0, (mixed ? botConfig.targetPopulation : 0) - count) *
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
    for (const key of Object.keys(actions)) delete actions[key]
    snapshots.length = 0
    samples.length = 0
    loop.enable()
    measuring = true
    if (socialTraffic) {
      reading = true
      polls = poll()
    }
    let retiredFrames = 0,
      reconnects = 0,
      replacements = 0
    const checkpoints: { seconds: number; heapMiB: number; entities: number; owners: number }[] = []
    if (churn) {
      const end = start + seconds * 1000
      while (performance.now() < end) {
        await delay(Math.min(15000, end - performance.now()))
        const index = 1 + ((reconnects + replacements) % (count - 1))
        const peer = peers[index]!,
          room = peers[0]!.room.roomId
        if (performance.now() + 1000 < end) {
          if ((reconnects + replacements) % 2 === 0) {
            const token = peer.room.reconnectionToken
            await peer.interrupt()
            await delay(150)
            peers[index] = await ArenaPeer.reconnect(endpoint, token)
            reconnects++
          } else {
            await peer.leave()
            peers[index] = mixed
              ? await peers[0]!.invite(endpoint, 'Replacement')
              : await ArenaPeer.join(endpoint, 'Replacement', room)
            replacements++
          }
          retiredFrames += peer.frames
        }
        global.gc?.()
        checkpoints.push({
          seconds: round((performance.now() - start) / 1000),
          heapMiB: mib(process.memoryUsage().heapUsed),
          entities: latest!.entities.size,
          owners: latest!.players.size,
        })
      }
    } else await delay(seconds * 1000)
    measuring = false
    reading = false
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
    const frames = retiredFrames + peers.reduce((n, p) => n + p.frames, 0) - initialFrames
    samples.sort((a, b) => a - b)
    snapshots.sort((a, b) => a - b)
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
        ...(socialTraffic
          ? {
              socialReads: success,
              socialFailures: failures,
              socialReadP95Ms: round(
                socialTimes.sort((a, b) => a - b)[Math.floor(socialTimes.length * 0.95)] ?? 0,
              ),
            }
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
        snapshotBatchP95Ms: round(snapshots[Math.floor(snapshots.length * 0.95)] ?? 0),
        tickP99Ms: round(samples[Math.floor(samples.length * 0.99)]!),
        overruns: samples.filter((v) => v > 1000 / simulationConfig.ticksPerSecond).length,
        actions,
        reconnects,
        replacements,
        connectionFailures: 0,
        ...(churn ? { postGc: Boolean(global.gc), checkpoints } : {}),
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
    reading = false
    await polls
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
      seed: 1701,
      tickHz: simulationConfig.ticksPerSecond,
      snapshotHz: networkConfig.snapshotHz,
    }),
  )
  for (const count of counts) await measure(count, 'ws://127.0.0.1:' + addr.port)
} finally {
  await server.multiplayer.gracefullyShutdown(false)
  await database?.close()
}
