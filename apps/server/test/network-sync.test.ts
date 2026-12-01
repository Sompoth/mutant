import { setTimeout as delay } from 'node:timers/promises'
import { matchMaker } from '@colyseus/core'
import { expect, it } from 'vitest'
import { networkConfig, simulationConfig } from '@mutant-io/game-config'
import { Arena, groupCenter, idleInput } from '@mutant-io/simulation'
import {
  ARENA_PROTOCOL,
  decodeArenaFrame,
  encodeArenaFrame,
  OwnerDelta,
  packControls,
  unpackControls,
} from '@mutant-io/shared'
import { ArenaReplica } from '../../client/src/network/replica.js'
import { SnapshotClock } from '../../client/src/network/snapshot-clock.js'
import { InterestView } from '../src/room-snapshot.js'
import { createGameServer } from '../src/server.js'
import { ArenaPeer } from './peer.js'

it('preserves independent action edges when compressing and validating consecutive controls', () => {
  const first = { v: ARENA_PROTOCOL, seq: 7, ...idleInput, split: true }
  const held = { v: ARENA_PROTOCOL, seq: 8, ...idleInput }
  const buy = { ...held, seq: 9, buyAbility: 'predator' as const }
  const batch = packControls([first, held, buy])
  expect(batch.steps[1]).toBeNull()
  expect(unpackControls(batch)).toEqual([first, held, buy])
  for (const bad of [
    { first: 7, steps: [null] },
    { first: 7, steps: [{ ...idleInput, mass: 900 }] },
    { first: 7, steps: [{ ...idleInput, seq: 90 }] },
    { first: 7, steps: [{ ...idleInput, buyAbility: 'unknown' }] },
    { first: 7, steps: [idleInput, null, null, null] },
  ])
    expect(unpackControls(bad)).toBeUndefined()
})

it('sends nested owner stock changes once and reconstructs the owner on a fresh stream', () => {
  const arena = new Arena(2, 0),
    owner = arena.addPlayer({ x: 600, y: 600 }, 200)
  const view = new InterestView(),
    writer = new OwnerDelta()
  const wire = () =>
    structuredClone(encodeArenaFrame(view.frame(arena, owner, 0), undefined, writer))
  const baseline = decodeArenaFrame(wire())
  expect(wire().ownerChanges).toBeUndefined()
  arena.step(new Map([[owner.id, { ...idleInput, buyAbility: 'predator' as const }]]))
  const delta = wire()
  expect(delta.self).toBeUndefined()
  const updated = decodeArenaFrame(delta, baseline.self)
  expect(updated.self.charges.predator).toBe(3)
  expect(baseline.self.charges.predator).toBeUndefined()
  expect(wire().ownerChanges).toBeUndefined()
  expect(() => decodeArenaFrame(delta)).toThrow(/baseline/)
  view.baseline = true
  expect(decodeArenaFrame(wire()).self).toEqual(updated.self)
})

it('previews splits without changing authoritative mass or topology and discards rejected births', () => {
  const arena = new Arena(2, 0),
    owner = arena.addPlayer({ x: 600, y: 600 }, 100)
  const view = new InterestView(),
    replica = new ArenaReplica()
  const read = (ack: number) => structuredClone(view.frame(arena, owner, ack))
  replica.apply(read(0))
  const command = { v: ARENA_PROTOCOL, seq: 1, ...idleInput, split: true }
  replica.predict(command)
  expect(replica.previewCells()).toHaveLength(1)
  expect([...replica.displayCells()]).toHaveLength(2)
  expect(replica.world.player.cells.size).toBe(1)
  expect(groupCenter(replica.world.player).mass).toBe(100)
  expect(replica.world.arena.entities.has(replica.previewCells()[0]!.id)).toBe(false)
  arena.step()
  replica.apply(read(1))
  expect(replica.previewCells()).toHaveLength(0)
  expect([...replica.displayCells()]).toHaveLength(1)
  const accepted = { ...command, seq: 2 }
  replica.predict(accepted)
  arena.step(new Map([[owner.id, accepted]]))
  view.collect(arena, owner, arena.events)
  replica.apply(read(2))
  expect(replica.world.player.cells.size).toBe(2)
  expect(replica.previewCells()).toHaveLength(0)
  expect(replica.pending).toBe(0)
})

it('keeps remote playout independent of constant transit time, adapts to jitter and caps extrapolation', () => {
  const steady = new SnapshotClock(),
    distant = new SnapshotClock(),
    irregular = new SnapshotClock()
  const step = 1000 / simulationConfig.ticksPerSecond
  for (let k = 0; k <= 60; k++) {
    const stamp = k * step
    steady.receive(k, stamp, 20 + stamp, k === 0)
    distant.receive(k, stamp, 350 + stamp, k === 0)
    irregular.receive(k, stamp, 350 + stamp + (k % 2) * 25, k === 0)
    for (const clock of [steady, distant, irregular]) clock.advance(step)
  }
  expect(steady.delayMs).toBeCloseTo(distant.delayMs, 8)
  expect(irregular.delayMs).toBeGreaterThan(distant.delayMs + 15)
  for (let k = 0; k < 40; k++) irregular.advance(step)
  expect(irregular.displayTick).toBeCloseTo(60 + networkConfig.extrapolationMs / step)
  expect(irregular.underruns).toBe(1)
})

it('rejects an older baseline within a stream while allowing a genuine reconnect', () => {
  const arena = new Arena(2, 0),
    owner = arena.addPlayer({ x: 600, y: 600 })
  const baseline = new InterestView().frame(arena, owner, 0),
    replica = new ArenaReplica()
  expect(replica.apply(structuredClone({ ...baseline, sentAt: 50 }))).toBe(true)
  expect(replica.apply(structuredClone({ ...baseline, sentAt: 42 }))).toBe(false)
  replica.resetStream()
  expect(replica.apply(structuredClone({ ...baseline, sentAt: 42 }))).toBe(true)
})

it('suppresses settled remote geometry, preserves visible owners and re-announces on re-entry', () => {
  const arena = new Arena(4, 0),
    self = arena.addPlayer({ x: 1200, y: 1200 })
  const other = arena.addPlayer({ x: 1400, y: 1200 }),
    cell = [...other.cells][0]!
  const view = new InterestView()
  expect(view.frame(arena, self, 0).bodies.map((body) => body.id)).toContain(cell.id)
  expect(view.frame(arena, self, 0).bodies.map((body) => body.id)).not.toContain(cell.id)
  expect(view.visibleOwners.has(other.id)).toBe(true)
  for (const x of [9000, 1400]) {
    cell.x = x
    arena.index.update(cell)
    const frame = view.frame(arena, self, 0)
    if (x === 9000) expect(frame.removed).toContain(cell.id)
    else expect(frame.bodies.map((body) => body.id)).toContain(cell.id)
  }
})

it('defers one slow seat without losing its next delta and closes at the hard queue limit', async () => {
  const world = new Arena(9, 0)
  const game = createGameServer({
    handleSignals: false,
    arena: {
      createWorld: () => world,
      populationTarget: 0,
      graceSeconds: 1,
    },
  })
  const guests: ArenaPeer[] = []
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const address = game.httpServer.address()
    if (!address || typeof address === 'string') throw Error('Missing test listener')
    const endpoint = 'ws://127.0.0.1:' + address.port
    const slow = await ArenaPeer.join(endpoint, 'Slow')
    guests.push(slow)
    const fast = await ArenaPeer.join(endpoint, 'Observer', slow.room.roomId)
    guests.push(fast)
    await expect.poll(() => slow.frame && fast.frame).toBeTruthy()
    const socket = matchMaker
      .getLocalRoomById(slow.room.roomId)
      .clients.find((c) => c.sessionId === slow.room.sessionId)!.ref
    let buffered = networkConfig.socketHighWaterBytes + 1
    Object.defineProperty(socket, 'bufferedAmount', { configurable: true, get: () => buffered })
    await delay(110)
    const initial = slow.frames
    for (const [i, player] of [...world.players.values()].entries()) {
      const [cell] = player.cells
      cell!.x = 5000 + i * 300
      cell!.y = 5000
      world.index.update(cell!)
    }
    const food = world.addFood({ x: 5100, y: 5140 })
    await expect.poll(() => fast.bodies.has(food.id), { timeout: 4000 }).toBe(true)
    expect(slow.frames).toBe(initial)
    expect(slow.bodies.has(food.id)).toBe(false)
    buffered = 0
    await expect.poll(() => slow.bodies.has(food.id)).toBe(true)
    const closed = new Promise<number>((resolve) => slow.room.onLeave.once(resolve))
    buffered = networkConfig.socketHardLimitBytes + 1
    expect(await closed).toBe(4001)
    expect(fast.room.connection.isOpen).toBe(true)
  } finally {
    await Promise.all(guests.map((guest) => guest.leave()))
    await game.multiplayer.gracefullyShutdown(false)
  }
})
