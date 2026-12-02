// Run inside the edge network namespace. Report counts and byte totals, without peer addresses.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
const target = Number(process.argv[2]),
  seconds = Number(process.argv[3])
assert(Number.isInteger(target) && target > 0 && target <= 50)
assert(Number.isInteger(seconds) && seconds >= 1 && seconds <= 90)
async function snapshot() {
  const [v4, v6, snmp] = await Promise.all(
    ['/proc/net/tcp', '/proc/net/tcp6', '/proc/net/snmp'].map((path) => readFile(path, 'utf8')),
  )
  const queues = []
  for (const line of (v4 + '\n' + v6).split('\n')) {
    const fields = line.trim().split(/\s+/)
    if (fields[1]?.endsWith(':01BB') && fields[3] === '01')
      queues.push(parseInt(fields[4].split(':')[0], 16))
  }
  const counters = snmp
    .split('\n')
    .filter((s) => s.startsWith('Tcp:'))
    .map((s) => s.trim().split(/\s+/))
  const index = counters[0].indexOf('RetransSegs')
  assert(index > 0)
  return {
    open: queues.length,
    queued: queues.reduce((a, b) => a + b, 0),
    largest: Math.max(0, ...queues),
    retrans: Number(counters[1][index]),
  }
}
let first = await snapshot()
const deadline = performance.now() + 215000
while (first.open < target && performance.now() < deadline) {
  await wait(500)
  first = await snapshot()
}
assert(first.open >= target, 'Target established public TLS connections')
const began = performance.now(),
  rows = [first]
while (performance.now() < began + seconds * 1000) {
  await wait(250)
  rows.push(await snapshot())
}
const queues = rows.map((r) => r.queued).sort((a, b) => a - b),
  open = rows.map((r) => r.open),
  last = rows.at(-1)
console.log(
  JSON.stringify({
    seconds: +((performance.now() - began) / 1000).toFixed(2),
    samples: rows.length,
    establishedRange: [Math.min(...open), Math.max(...open)],
    queuedAtStartBytes: first.queued,
    p95AggregateQueuedBytes: queues[Math.ceil(0.95 * queues.length) - 1],
    maxAggregateQueuedBytes: queues.at(-1),
    maxOneConnectionQueuedBytes: Math.max(...rows.map((r) => r.largest)),
    tcpRetransmissions: last.retrans - first.retrans,
  }),
)
