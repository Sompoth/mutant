// Send this file on stdin to "docker exec -i mutant-io-server-1 node --input-type=module -".
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, readdir } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'

const guests = Number(process.argv[2] ?? 0)
const seconds = Number(process.argv[3] ?? 0)
assert(Number.isInteger(guests) && guests >= 0 && guests <= 50)
assert(Number.isInteger(seconds) && seconds >= 0 && seconds <= 120)
const round = (n) => +n.toFixed(2)
async function metrics() {
  const response = await fetch('http://127.0.0.1:2567/ops/metrics', {
    signal: AbortSignal.timeout(4000),
  })
  assert.equal(response.status, 200)
  const {
    rooms,
    connectedHumans,
    livingBots,
    rssBytes,
    counts,
    simulation,
    snapshot,
    uptimeSeconds,
    eventLoop,
  } = await response.json()
  return {
    rooms,
    connectedHumans,
    livingBots,
    rssMiB: round(rssBytes / 2 ** 20),
    counts,
    simulation,
    snapshot,
    uptimeSeconds,
    eventLoop: eventLoop ?? null,
  }
}
if (!seconds) {
  console.log(JSON.stringify(await metrics()))
} else {
  const ticksPerSecond = Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).trim())
  assert(ticksPerSecond > 0)
  let pid
  for (const entry of await readdir('/proc')) {
    if (!/^\d+$/.test(entry)) continue
    const cmd = await readFile('/proc/' + entry + '/cmdline', 'utf8').catch(() => '')
    const [executable, ...args] = cmd.split('\0')
    if (executable.split('/').at(-1) === 'node' && args.includes('apps/server/dist/index.js')) {
      pid = entry
      break
    }
  }
  assert(pid, 'Game process missing')
  async function counters() {
    const [stat, net] = await Promise.all([
      readFile('/proc/' + pid + '/stat', 'utf8'),
      readFile('/proc/net/dev', 'utf8'),
    ])
    const fields = stat
      .slice(stat.lastIndexOf(')') + 2)
      .trim()
      .split(/\s+/)
    let rx = 0,
      tx = 0
    for (const row of net.trim().split('\n')) {
      const [device, values] = row.trim().split(':')
      if (!values || device === 'lo') continue
      const n = values.trim().split(/\s+/).map(Number)
      rx += n[0]
      tx += n[8]
    }
    return { cpu: Number(fields[11]) + Number(fields[12]), rx, tx }
  }
  // Two 25-seat rooms enter through the ordinary rate-limited lobby.
  const deadline = performance.now() + 210000
  let initial = await metrics()
  while (initial.connectedHumans !== guests && performance.now() < deadline) {
    await wait(500)
    initial = await metrics()
  }
  assert.equal(initial.connectedHumans, guests, 'Target occupancy was not observed')
  const start = performance.now(),
    first = await counters()
  let last = initial,
    min = initial.connectedHumans,
    max = initial.connectedHumans,
    peakRss = initial.rssMiB
  const times = [],
    loopWindows = []
  while (performance.now() < start + seconds * 1000) {
    await wait(Math.min(1000, Math.max(0, start + seconds * 1000 - performance.now())))
    const began = performance.now()
    const health = await fetch('http://127.0.0.1:2567/health', {
      signal: AbortSignal.timeout(4000),
    })
    assert.equal(health.status, 200)
    await health.arrayBuffer()
    times.push(performance.now() - began)
    last = await metrics()
    if (last.eventLoop?.samples) loopWindows.push(last.eventLoop.p95Ms)
    min = Math.min(min, last.connectedHumans)
    max = Math.max(max, last.connectedHumans)
    peakRss = Math.max(peakRss, last.rssMiB)
  }
  const end = await counters(),
    duration = (performance.now() - start) / 1000
  times.sort((a, b) => a - b)
  console.log(
    JSON.stringify({
      guests,
      seconds: round(duration),
      humanRange: [min, max],
      rooms: last.rooms,
      ai: last.livingBots,
      gameCpuPercentOneCore: round(((end.cpu - first.cpu) / ticksPerSecond / duration) * 100),
      gameRssMiB: last.rssMiB,
      sampledPeakRssMiB: peakRss,
      containerRxKBps: round((end.rx - first.rx) / duration / 1000),
      containerTxKBps: round((end.tx - first.tx) / duration / 1000),
      aggregateTickHz: round((last.simulation.count - initial.simulation.count) / duration),
      aggregateSnapshotHz: round((last.snapshot.count - initial.snapshot.count) / duration),
      rollingTickP95Ms: last.simulation.p95Ms,
      rollingBatchP95Ms: last.snapshot.p95Ms,
      maxObservedServerLoopP95Ms: loopWindows.length ? Math.max(...loopWindows) : null,
      loopbackHealthP95Ms: round(times[Math.ceil(times.length * 0.95) - 1]),
      rejectedJoins: last.counts.rejectedJoins - initial.counts.rejectedJoins,
      httpErrors: last.counts.httpErrors - initial.counts.httpErrors,
    }),
  )
  assert(min === guests && max === guests, 'Occupancy changed during measured window')
}
