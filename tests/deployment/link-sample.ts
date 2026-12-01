import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { ArenaPeer } from '../../apps/server/test/peer.js'

const origin = new URL(process.env.PLAYTEST_BASE_URL ?? 'https://localhost:18443')
assert.equal(origin.protocol, 'https:')
const peer = await ArenaPeer.join(
  origin.origin.replace('https:', 'wss:') + '/arena-net',
  'Network QA',
)
try {
  const rtts: number[] = [],
    arrivals: number[] = []
  const sent = new Map<number, number>()
  peer.room.onMessage('pong', (n: number) => {
    const time = sent.get(n)
    if (time !== undefined) {
      rtts.push(performance.now() - time)
      sent.delete(n)
    }
  })
  peer.room.onMessage('frame', () => arrivals.push(performance.now()))
  for (let i = 1; i <= 12; i++) {
    sent.set(i, performance.now())
    peer.room.send('ping', i)
    await wait(900)
  }
  await wait(1200)
  assert(rtts.length >= 10 && arrivals.length > 10)
  const stats = (values: number[]) => {
    const n = [...values].sort((a, b) => a - b),
      at = (q: number) => +n[Math.min(n.length - 1, Math.floor(q * n.length))]!.toFixed(1)
    return { samples: n.length, min: at(0), median: at(0.5), p95: at(0.95), max: at(1) }
  }
  console.info(
    JSON.stringify({
      origin: origin.origin,
      wsRttMs: stats(rtts),
      arrivalGapMs: stats(arrivals.slice(1).map((t, i) => t - arrivals[i]!)),
    }),
  )
} finally {
  await peer.leave()
}
