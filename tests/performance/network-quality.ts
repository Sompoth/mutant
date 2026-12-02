import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { Arena, idleInput, type PlayerInput } from '@mutant-io/simulation'
import {
  ARENA_PROTOCOL,
  decodeArenaFrame,
  type ArenaWireFrame,
  type ArenaSnapshot,
} from '@mutant-io/shared'
import { ArenaReplica } from '../../apps/client/src/network/replica.js'
import { ArenaPeer } from '../../apps/server/test/peer.js'
import { createGameServer } from '../../apps/server/src/server.js'

/** Reliable ordered application delivery on top of real local SDK sockets, with independent jitter per direction. */
class DelayedLink {
  private last = 0
  private timers = new Set<ReturnType<typeof setTimeout>>()
  constructor(
    private rtt: number,
    private seed: number,
  ) {}
  deliver(apply: () => void) {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0
    const now = performance.now()
    this.last = Math.max(this.last, now + (this.rtt / 2) * (0.8 + (0.4 * this.seed) / 2 ** 32))
    const timer = setTimeout(
      () => {
        this.timers.delete(timer)
        apply()
      },
      Math.ceil(this.last - now),
    )
    this.timers.add(timer)
  }
  clear() {
    for (const id of this.timers) clearTimeout(id)
    this.timers.clear()
  }
}
async function until(condition: () => boolean, label: string) {
  const end = performance.now() + 5000
  while (!condition()) {
    if (performance.now() >= end) throw Error(label)
    await delay(10)
  }
}
const round = (n: number) => +n.toFixed(2)
async function sample(rtt: number) {
  const world = new Arena(1701, 0, 'off')
  const server = createGameServer({
    handleSignals: false,
    arena: { populationTarget: 0, protectionSeconds: 0, createWorld: () => world },
  })
  const uplink = new DelayedLink(rtt, 91),
    downlink = new DelayedLink(rtt, 182)
  const replica = new ArenaReplica(),
    peers: ArenaPeer[] = []
  try {
    await server.multiplayer.listen(0, '127.0.0.1')
    const addr = server.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('Listener missing')
    const endpoint = 'ws://127.0.0.1:' + addr.port
    const owner = await ArenaPeer.join(endpoint, 'Mover')
    peers.push(owner)
    const rival = await ArenaPeer.join(endpoint, 'Phantom', owner.room.roomId)
    peers.push(rival)
    await until(() => Boolean(owner.frame && rival.frame), 'Missing admissions')
    const player = world.players.get(owner.frame!.self.id)!,
      remote = world.players.get(rival.frame!.self.id)!
    const body = [...player.cells][0]!,
      other = [...remote.cells][0]!
    body.x = 3000
    body.y = 3000
    world.index.update(body)
    other.x = 3320
    other.y = 3200
    world.setPlayerMass(remote.id, 510)
    await until(() => owner.bodies.get(body.id)?.x === body.x, 'Missing initial positions')
    replica.apply({ ...owner.frame!, baseline: true, bodies: [...owner.bodies.values()] })
    const jumps: number[] = [],
      corrections: number[] = []
    let actionAt = 0,
      confirmed = 0,
      stale = 0,
      snapshots = 0
    const received = (f: ArenaSnapshot) =>
      downlink.deliver(() => {
        const a = replica.world.arena.entities.get(body.id)
        const previous = a ? replica.position(a, 1) : undefined
        const raw = a ? { x: a.x, y: a.y } : undefined
        replica.apply(f)
        const b = replica.world.arena.entities.get(body.id)
        if (b && previous && raw) {
          corrections.push(Math.hypot(b.x - raw.x, b.y - raw.y))
          const fresh = replica.position(b, 1)
          jumps.push(Math.hypot(fresh.x - previous.x, fresh.y - previous.y))
        }
        if (f.removed.includes(other.id) && replica.world.arena.entities.has(other.id)) stale++
        if (f.events.some((e) => e.tool === 'wave' && e.owner === player.id) && !confirmed)
          confirmed = performance.now()
        snapshots++
      })
    const off = owner.room.onMessage('frame', (wire: ArenaWireFrame) =>
      received(decodeArenaFrame(wire, owner.frame)),
    )
    const start = performance.now()
    let maxMove = 0,
      atRelease = 0
    for (let i = 0; i < 100; i++) {
      const command: PlayerInput = {
        steering: i < 35 ? { mode: 'direction', x: 1, y: 0 } : idleInput.steering,
        ...(i === 18 ? { tool: 'wave' } : {}),
      }
      if (i === 18) actionAt = performance.now()
      const seq = replica.nextSeq
      assert(replica.predict({ ...command, v: ARENA_PROTOCOL, seq }))
      uplink.deliver(() => owner.input(command))
      if (i === 35) atRelease = body.x
      if (i === 45)
        uplink.deliver(() => rival.input({ ...idleInput, evolve: 'phantom', ability: true }))
      const local = replica.world.arena.entities.get(body.id)!
      const before = replica.position(local, 1)
      replica.stepPredictionTime()
      replica.clock.advance(1000 / 30)
      replica.present(1000 / 30)
      const after = replica.position(local, 1)
      maxMove = Math.max(maxMove, Math.hypot(after.x - before.x, after.y - before.y))
      await delay(Math.max(0, start + ((i + 1) * 1000) / 30 - performance.now()))
    }
    await until(
      () => confirmed > 0 && replica.pending === 0,
      'Missing tool receipt or input acknowledgement',
    )
    assert(!replica.world.arena.entities.has(other.id), 'Unexpected hidden Phantom in replica')
    const x = replica.position(replica.world.arena.entities.get(body.id)!, 1).x
    const stopError = Math.abs(body.x - x)
    assert(stopError < 2 && stale === 0)
    // Move the fixture outside interest while hidden; disconnection gets a clean authoritative baseline.
    other.x = 8500
    other.y = 8500
    world.index.update(other)
    const token = owner.room.reconnectionToken
    off()
    uplink.clear()
    downlink.clear()
    await owner.interrupt()
    await delay(250 + rtt)
    const restored = await ArenaPeer.reconnect(endpoint, token)
    peers.push(restored)
    await until(() => !!restored.frame, 'Reconnect timed out')
    assert.equal(restored.frame!.self.id, player.id)
    assert(!restored.bodies.has(other.id))
    replica.apply({ ...restored.frame!, baseline: true, bodies: [...restored.bodies.values()] })
    assert.equal(replica.pending, 0)
    jumps.sort((a, b) => a - b)
    corrections.sort((a, b) => a - b)
    console.log(
      JSON.stringify({
        rttMs: rtt,
        jitterPerDirection: '±20%',
        snapshots,
        toolReceiptMs: round(confirmed - actionAt),
        releaseToRestUnits: round(body.x - atRelease),
        finalStopErrorUnits: round(stopError),
        frameCorrectionP95Units: round(jumps[Math.floor(jumps.length * 0.95)] ?? 0),
        rawCorrectionP95Units: round(corrections[Math.floor(corrections.length * 0.95)] ?? 0),
        maxRawCorrectionUnits: round(corrections.at(-1) ?? 0),
        maxFrameCorrectionUnits: round(jumps.at(-1) ?? 0),
        maxOneFrameSmoothingUnits: round(maxMove),
        staleAfterRemoval: stale,
        reconnected: true,
      }),
    )
  } finally {
    uplink.clear()
    downlink.clear()
    await Promise.all(peers.map((p) => p.leave()))
    await server.multiplayer.gracefullyShutdown(false)
  }
}
for (const rtt of [30, 80, 150, 250]) await sample(rtt)
