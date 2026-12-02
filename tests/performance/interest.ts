import { createRequire } from 'node:module'
import { encodeArenaFrame, FrameDelta, type BodyRowCache } from '@mutant-io/shared'
import { performance } from 'node:perf_hooks'
import { publicWorld } from '../../apps/server/src/arena-room.js'
import { InterestView } from '../../apps/server/src/room-snapshot.js'

// Use the server's installed serializer for a paired wire-size comparison on identical bodies.
const serverRequire = createRequire(new URL('../../apps/server/package.json', import.meta.url))
const { getMessageBytes, Protocol } = serverRequire('@colyseus/core') as {
  getMessageBytes: { raw(code: number, type: string, value: unknown): Buffer }
  Protocol: { ROOM_DATA: number }
}

const arena = publicWorld(1701),
  seats = Array.from({ length: 50 }, (_, i) => ({
    player: arena.addPlayer({ x: 4800 + (i % 10) * 200, y: 5000 + Math.floor(i / 10) * 200 }, 160),
    view: new InterestView(),
    ownerDelta: new FrameDelta(),
  }))
let checksum = 0
function batch() {
  for (const seat of seats) {
    const frame = seat.view.frame(arena, seat.player, 0)
    checksum += frame.bodies.length + frame.removed.length
  }
}
let baselineBytes = 0,
  maxVisibleBodies = 0
for (const seat of seats) {
  const snapshot = seat.view.frame(arena, seat.player, 0)
  maxVisibleBodies = Math.max(maxVisibleBodies, snapshot.bodies.length)
  baselineBytes += getMessageBytes.raw(
    Protocol.ROOM_DATA,
    'frame',
    encodeArenaFrame(snapshot, undefined, seat.ownerDelta),
  ).length
}
for (let i = 0; i < 50; i++) batch()
const samples: number[] = []
for (let i = 0; i < 250; i++) {
  const start = performance.now()
  batch()
  samples.push(performance.now() - start)
}
samples.sort((a, b) => a - b)
const quietBytes = seats.reduce(
  (bytes, seat) =>
    bytes +
    getMessageBytes.raw(
      Protocol.ROOM_DATA,
      'frame',
      encodeArenaFrame(seat.view.frame(arena, seat.player, 0), undefined, seat.ownerDelta),
    ).length,
  0,
)
const directions = new Map(
  seats.map(({ player }, i) => [
    player.id,
    { steering: { mode: 'direction' as const, x: Math.cos(i), y: Math.sin(i) } },
  ]),
)
arena.step(directions)
let objectBytes = 0,
  tupleBytes = 0
const sharedRows: BodyRowCache = new WeakMap()
for (const { player, view, ownerDelta } of seats) {
  const snapshot = view.frame(arena, player, 0)
  objectBytes += getMessageBytes.raw(Protocol.ROOM_DATA, 'frame', snapshot).length
  tupleBytes += getMessageBytes.raw(
    Protocol.ROOM_DATA,
    'frame',
    encodeArenaFrame(snapshot, sharedRows, ownerDelta),
  ).length
}
console.log(
  JSON.stringify({
    subscribers: seats.length,
    batches: samples.length,
    entities: arena.entities.size,
    p50BatchMs: +samples[125]!.toFixed(3),
    p95BatchMs: +samples[237]!.toFixed(3),
    checksum,
    maxVisibleBodies,
    meanBaselineBytes: baselineBytes / seats.length,
    meanQuietBytes: quietBytes / seats.length,
    objectBytes,
    tupleBytes,
    bytesSavedPercent: +(100 * (1 - tupleBytes / objectBytes)).toFixed(1),
  }),
)
