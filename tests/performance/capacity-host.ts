import { monitorEventLoopDelay } from 'node:perf_hooks'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Socket } from 'node:net'
import type { Arena } from '@mutant-io/simulation'
import type * as Server from '../../apps/server/src/server.js'
import type * as Room from '../../apps/server/src/arena-room.js'

// Run inside a dedicated child so browsers, SDK drivers, Vite and the test runner are excluded.
const source = resolve(process.env.PROFILE_HOST_ROOT ?? 'apps/server', 'src')
const { createGameServer } = (await import(
  pathToFileURL(resolve(source, 'server.ts')).href
)) as typeof Server
const { publicWorld } = (await import(
  pathToFileURL(resolve(source, 'arena-room.ts')).href
)) as typeof Room
const ticks: number[] = [],
  batches: number[] = []
const sockets = new Set<Socket>()
let closedIn = 0,
  closedOut = 0,
  measuring = false,
  latest: Arena | undefined
const game = createGameServer({
  handleSignals: false,
  arena: {
    createWorld: () => publicWorld(1701),
    onTick: (ms, world) => {
      latest = world
      if (measuring) ticks.push(ms)
    },
    onSnapshotBatch: (ms) => {
      if (measuring) batches.push(ms)
    },
  },
})
game.httpServer.on('connection', (s) => {
  sockets.add(s)
  s.once('close', () => {
    closedIn += s.bytesRead
    closedOut += s.bytesWritten
    sockets.delete(s)
  })
})
function bytes() {
  let rx = closedIn,
    tx = closedOut
  for (const s of sockets) {
    rx += s.bytesRead
    tx += s.bytesWritten
  }
  return { rx, tx }
}
const loop = monitorEventLoopDelay({ resolution: 1 })
let start = 0,
  cpu = process.cpuUsage(),
  first = bytes()
const round = (v: number) => +v.toFixed(2)
const p95 = (a: number[]) => round([...a].sort((a, b) => a - b)[Math.ceil(0.95 * a.length) - 1]!)
process.on('message', (message: string) => {
  if (message === 'start') {
    ticks.length = batches.length = 0
    first = bytes()
    cpu = process.cpuUsage()
    start = performance.now()
    loop.reset()
    loop.enable()
    measuring = true
    process.send!({ kind: 'started' })
  } else if (message === 'end') {
    measuring = false
    loop.disable()
    const end = bytes(),
      duration = (performance.now() - start) / 1000,
      usage = process.cpuUsage(cpu),
      mem = process.memoryUsage()
    if (!ticks.length || !batches.length || !latest) throw Error('No server samples')
    process.send!({
      kind: 'result',
      seconds: round(duration),
      cpuCorePercent: round((100 * (usage.user + usage.system)) / 1e6 / duration),
      rssMiB: round(mem.rss / 2 ** 20),
      heapMiB: round(mem.heapUsed / 2 ** 20),
      tickHz: round(ticks.length / duration),
      ticks: ticks.length,
      tickP95Ms: p95(ticks),
      tickMaxMs: round(Math.max(...ticks)),
      batchP95Ms: p95(batches),
      batchHz: round(batches.length / duration),
      overruns: ticks.filter((ms) => ms > 1000 / 30).length,
      eventLoopP95Ms: round(loop.percentile(95) / 1e6),
      eventLoopMaxMs: round(loop.max / 1e6),
      rxKBps: round((end.rx - first.rx) / 1000 / duration),
      txKBps: round((end.tx - first.tx) / 1000 / duration),
      entities: latest.entities.size,
      owners: latest.players.size,
    })
  } else if (message === 'close') {
    for (const s of sockets) s.destroy()
    void game.multiplayer.gracefullyShutdown(false).finally(() => process.disconnect())
  }
})
await game.multiplayer.listen(0, '127.0.0.1')
const addr = game.httpServer.address()
if (!addr || typeof addr === 'string') throw Error('Missing host listener')
process.send!({ kind: 'ready', port: addr.port })
