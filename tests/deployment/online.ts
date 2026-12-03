import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { idleInput } from '@mutant-io/simulation'
import { ArenaPeer } from '../../apps/server/test/peer.js'

// Run from an independent machine. No test commands or direct backend port are used.
const origin = new URL(process.env.PLAYTEST_BASE_URL || 'https://localhost:18443')
assert.equal(origin.protocol, 'https:')
const endpoint = origin.origin.replace(/^https:/, 'wss:') + '/arena-net'
for (const [path, status] of [
  ['/health', 200],
  ['/ready', 200],
  ['/ops/metrics', 404],
  ['/arena-net/ops/metrics', 404],
] as const)
  assert.equal((await fetch(new URL(path, origin))).status, status, path)
async function guest() {
  const headers = {
    'Content-Type': 'application/json',
    'X-Mutant-Request': '1',
    Origin: origin.origin,
  }
  const account = new URL('/arena-net/account/', origin)
  const opened = await fetch(new URL('session', account), { method: 'POST', headers, body: '{}' })
  assert.equal(opened.status, 200)
  const issued = opened.headers.get('set-cookie') ?? ''
  assert.match(issued, /; Secure/i)
  assert.match(issued, /; HttpOnly/i)
  const cookie = issued.split(';')[0]!
  const post = (path: string) =>
    fetch(new URL(path, account), { method: 'POST', headers: { ...headers, cookie }, body: '{}' })
  const denied = await post('development-crystals')
  assert.equal(denied.status, 404)
  const ticket = await post('ticket')
  assert.equal(ticket.status, 200)
  return { cookie, ticket: ((await ticket.json()) as { ticket: string }).ticket }
}
async function waitFor(check: () => boolean, label: string | (() => string), ms = 12000) {
  const deadline = Date.now() + ms
  while (!check() && Date.now() < deadline) await delay(80)
  if (!check()) assert.fail(typeof label === 'string' ? label : label())
}
const one = await guest(),
  two = await guest()
assert.notEqual(one.cookie, two.cookie)
const peers: ArenaPeer[] = []
try {
  const a = await ArenaPeer.join(endpoint, 'Field check', undefined, one.ticket)
  peers.push(a)
  const b = await ArenaPeer.join(endpoint, 'Second field check', a.room.roomId, two.ticket)
  peers.push(b)
  await waitFor(
    () => Boolean(a.frame && b.frame && b.standings.connected === 2),
    'two online seats',
  )
  assert.notEqual(a.frame!.self.id, b.frame!.self.id)
  assert.ok(!a.frame!.eventTools && !a.frame!.botDiagnostics)
  const first = a.frame!.tick,
    frames = b.frames,
    started = performance.now()
  const before = a.frame!.self
  assert.equal(before.diedAt, null, 'A living guest must cast')
  assert.ok(before.toolCharges.dust > 0, 'The guest must have a Dust charge')
  const seq = a.input({ ...idleInput, tool: 'dust' })
  await waitFor(() => a.frame!.ack >= seq, 'server acknowledged input')
  await waitFor(
    () =>
      a.events.some((e) => e.tool === 'dust' && e.owner === before.id && e.inputSeq === seq) &&
      a.frame!.self.toolCharges.dust === before.toolCharges.dust - 1,
    () =>
      'Missing Dust receipt or debit ' +
      JSON.stringify({
        seq,
        ack: a.frame!.ack,
        tick: a.frame!.tick,
        diedAt: a.frame!.self.diedAt,
        stockBefore: before.toolCharges.dust,
        stockAfter: a.frame!.self.toolCharges.dust,
        ownEvents: a.events.filter((e) => e.owner === before.id).map((e) => [e.kind, e.inputSeq]),
        notices: a.notices.slice(-3),
      }),
  )
  const dustStockAfterCast = a.frame!.self.toolCharges.dust
  const token = a.room.reconnectionToken,
    owner = a.frame!.self.id
  await a.interrupt()
  await waitFor(() => b.standings.connected === 1, 'reserved seat')
  const restored = await ArenaPeer.reconnect(endpoint, token)
  peers.push(restored)
  await waitFor(
    () => restored.frame?.self.id === owner && b.standings.connected === 2,
    'restored owner',
  )
  await delay(5000)
  const seconds = (performance.now() - started) / 1000
  console.info(
    JSON.stringify({
      origin: origin.origin,
      guests: 2,
      secureCookies: true,
      crossGuestIdentity: 'separate',
      reconnected: true,
      confirmedTool: 'dust',
      confirmedInput: seq,
      dustStockBefore: before.toolCharges.dust,
      dustStockAfterCast,
      developmentGrants: 'disabled',
      publicMetrics: 'blocked',
      seconds: +seconds.toFixed(2),
      tickHz: +((b.frame!.tick - first) / seconds).toFixed(2),
      framesHz: +((b.frames - frames) / seconds).toFixed(2),
    }),
  )
} finally {
  await Promise.all(peers.map((peer) => peer.leave()))
}
