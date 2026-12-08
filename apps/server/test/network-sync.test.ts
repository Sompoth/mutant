import { MassArena } from './mass-arena.js'
import { setTimeout as delay } from 'node:timers/promises'
import { matchMaker } from '@colyseus/core'
import { expect, it, vi } from 'vitest'
import { arenaConfig, networkConfig, simulationConfig } from '@mutant-io/game-config'
import { groupCenter, idleInput, ticksFor } from '@mutant-io/simulation'
import {
  ARENA_PROTOCOL,
  creditsHeldInput,
  decodeArenaFrame,
  encodeArenaFrame,
  FrameDelta,
  packControls,
  unpackControls,
} from '@mutant-io/shared'
import { ArenaReplica } from '../../client/src/network/replica.js'
import { SnapshotClock } from '../../client/src/network/snapshot-clock.js'
import { every } from '../src/room-timer.js'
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

it('preserves the host cooldown and every eligible ejection in an ordered 35-step recovery burst', async () => {
  const world = new MassArena(13, 0, 'off')
  const game = createGameServer({
    handleSignals: false,
    arena: {
      packCurrency: 'mass',
      createWorld: () => world,
      populationTarget: 0,
      protectionSeconds: 0,
    },
  })
  const guests: ArenaPeer[] = []
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const address = game.httpServer.address()
    if (!address || typeof address === 'string') throw Error('Missing test listener')
    const peer = await ArenaPeer.join('ws://127.0.0.1:' + address.port, 'Firing')
    guests.push(peer)
    await expect.poll(() => peer.frame).toBeTruthy()
    const player = world.players.get(peer.frame!.self.id)!
    world.setPlayerMass(player.id, 70)
    const initialDecay = world.massFlow.decayed
    const cooldown = ticksFor(arenaConfig.ejectCooldown)
    const edges = Array.from({ length: 7 }, (_, i) => 1 + i * cooldown)
    const last = edges.at(-1)!
    const controls = Array.from({ length: 7 * cooldown }, (_, i) => ({
      v: ARENA_PROTOCOL,
      seq: i + 1,
      ...idleInput,
      // One extra, too-early command directly after the last valid edge must be refused.
      ...(edges.includes(i + 1) || i + 1 === last + 1 ? { eject: true } : {}),
    }))
    // TCP can release many small valid batches together after a head-of-line stall.
    for (let i = 0; i < controls.length; i += networkConfig.inputBatchTicks)
      peer.room.send('controls', packControls(controls.slice(i, i + networkConfig.inputBatchTicks)))
    await expect.poll(() => peer.frame?.ack, { timeout: 5000 }).toBe(controls.length)
    const receipts = peer.events.filter((event) => event.kind === 'eject')
    expect(receipts.map((event) => event.inputSeq)).toEqual(edges)
    for (const [i, event] of receipts.entries())
      if (i) expect(event.ejectedAt! - receipts[i - 1]!.ejectedAt!).toBeGreaterThanOrEqual(cooldown)
    expect(world.pellets.size).toBe(edges.length)
    expect(
      groupCenter(player).mass +
        (world.massFlow.decayed - initialDecay) +
        edges.length * arenaConfig.ejectMass,
    ).toBeCloseTo(70, 8)

    world.setPlayerMass(player.id, arenaConfig.ejectMinRemaining + arenaConfig.ejectMass - 1)
    const dry = controls.length + 1
    peer.room.send('input', { v: ARENA_PROTOCOL, seq: dry, ...idleInput, eject: true })
    await expect.poll(() => peer.frame?.ack).toBe(dry)
    world.setPlayerMass(player.id, 70)
    const refilledAt = world.tick
    await expect.poll(() => world.tick).toBeGreaterThanOrEqual(refilledAt + cooldown)
    expect(peer.events.filter((event) => event.kind === 'eject')).toHaveLength(edges.length)
    expect(world.pellets.size).toBe(edges.length)
  } finally {
    await Promise.all(guests.map((guest) => guest.leave()))
    await game.multiplayer.gracefullyShutdown(false)
  }
})

it('retires late commands without actions against ticks the host already simulated', () => {
  const mouse = (seq: number, x: number, y = 100) => ({
    v: ARENA_PROTOCOL,
    seq,
    steering: { mode: 'target' as const, x, y },
  })
  const held = mouse(7, 100).steering,
    head = mouse(8, 106),
    next = mouse(9, 112)
  expect(creditsHeldInput(held, head, next)).toBe(true)
  // Reversals, jumps and stops no longer keep a tick of their own: a newer command follows.
  expect(creditsHeldInput(held, head, mouse(9, 101))).toBe(true)
  expect(creditsHeldInput(held, head, mouse(9, 900))).toBe(true)
  expect(creditsHeldInput(held, head, { ...next, steering: { mode: 'idle' } })).toBe(true)
  expect(creditsHeldInput(held, head, { ...next, eject: true })).toBe(true)
  // A changed newest command runs, unless the held tick already ran that exact steering.
  expect(creditsHeldInput(held, head, undefined)).toBe(false)
  expect(creditsHeldInput(head.steering, head, undefined)).toBe(true)
  // Actions keep their own tick.
  expect(creditsHeldInput(held, { ...head, split: true }, next)).toBe(false)
  expect(creditsHeldInput(held, head, mouse(10, 112))).toBe(false)
})
it('sends nested owner stock changes once and reconstructs the owner on a fresh stream', () => {
  const arena = new MassArena(2, 0),
    owner = arena.addPlayer({ x: 600, y: 600 }, 200)
  const view = new InterestView(),
    writer = new FrameDelta()
  const wire = () =>
    structuredClone(encodeArenaFrame(view.frame(arena, owner, 0), undefined, writer))
  const baseline = decodeArenaFrame(wire())
  expect(wire().ownerChanges).toBeUndefined()
  arena.step(new Map([[owner.id, { ...idleInput, buyAbility: 'predator' as const }]]))
  const delta = wire()
  expect(delta.self).toBeUndefined()
  const updated = decodeArenaFrame(delta, baseline)
  expect(updated.self.charges.predator).toBe(3)
  expect(baseline.self.charges.predator).toBeUndefined()
  expect(wire().ownerChanges).toBeUndefined()
  expect(() => decodeArenaFrame(delta)).toThrow(/baseline/)
  view.baseline = true
  expect(decodeArenaFrame(wire()).self).toEqual(updated.self)
})

it('previews splits without changing authoritative mass or topology and discards rejected births', () => {
  const arena = new MassArena(2, 0),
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
    // Beyond the jitter the playout floor already absorbs.
    irregular.receive(k, stamp, 350 + stamp + (k % 2) * 70, k === 0)
    for (const clock of [steady, distant, irregular]) clock.advance(step)
  }
  expect(steady.delayMs).toBeCloseTo(distant.delayMs, 8)
  expect(steady.delayMs).toBe(networkConfig.interpolationMinMs)
  expect(irregular.delayMs).toBeGreaterThan(distant.delayMs + 15)
  for (let k = 0; k < 40; k++) irregular.advance(step)
  expect(irregular.displayTick).toBeCloseTo(60 + networkConfig.extrapolationMs / step)
  expect(irregular.underruns).toBe(1)
})

it('rejects an older baseline within a stream while allowing a genuine reconnect', () => {
  const arena = new MassArena(2, 0),
    owner = arena.addPlayer({ x: 600, y: 600 })
  const baseline = new InterestView().frame(arena, owner, 0),
    replica = new ArenaReplica()
  expect(replica.apply(structuredClone({ ...baseline, sentAt: 50 }))).toBe(true)
  expect(replica.apply(structuredClone({ ...baseline, sentAt: 42 }))).toBe(false)
  replica.resetStream()
  expect(replica.apply(structuredClone({ ...baseline, sentAt: 42 }))).toBe(true)
})

it('suppresses settled remote geometry, preserves visible owners and re-announces on re-entry', () => {
  const arena = new MassArena(4, 0),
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

it.each(['hard', 'sustained'] as const)(
  'defers one slow seat and recovers its baseline after %s backpressure',
  async (mode) => {
    const world = new MassArena(9, 0)
    const game = createGameServer({
      handleSignals: false,
      arena: {
        packCurrency: 'mass',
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
      const token = slow.room.reconnectionToken
      buffered =
        mode === 'hard'
          ? networkConfig.socketHardLimitBytes + 1
          : networkConfig.socketHighWaterBytes + 1
      expect(await closed).toBe(4001)
      expect(fast.room.connection.isOpen).toBe(true)
      const recovered = await ArenaPeer.reconnect(endpoint, token)
      guests.push(recovered)
      await expect.poll(() => recovered.frame?.self.id).toBe(slow.frame!.self.id)
      expect(recovered.bodies.has(food.id)).toBe(true)
    } finally {
      await Promise.all(guests.map((guest) => guest.leave()))
      await game.multiplayer.gracefullyShutdown(false)
    }
  },
)

it('sends only changed snapshot state and round-trips full-precision body variants', () => {
  const world = new MassArena(800, 0)
  const player = world.addPlayer({ x: 2200.125, y: 2100.25 }, 180)
  const cell = [...player.cells][0]!
  const view = new InterestView(),
    delta = new FrameDelta()
  const packet = () =>
    structuredClone(encodeArenaFrame(view.frame(world, player, 0), undefined, delta))
  const first = decodeArenaFrame(packet())
  const quiet = packet()
  expect(quiet).toEqual({ v: ARENA_PROTOCOL, tick: world.tick, ack: 0 })
  expect(decodeArenaFrame(quiet, first).worldEvent).toEqual(world.worldEvents.state)
  world.worldEvents.trigger(world, 'black-hole', { x: 3200, y: 2100 })
  const change = packet()
  expect(change.worldEvent?.kind).toBe('black-hole')
  expect(packet().worldEvent).toBeUndefined()
  const current = decodeArenaFrame(change, first)
  const reset = { ...quiet, baseline: true }
  expect(() => decodeArenaFrame(reset, current)).toThrow(/baseline/)
  const f = world.addFood({ x: 2345.125, y: 2222.5 })
  const h = world.addHazard({ x: 2134.25, y: 2289.75 })
  expect(decodeArenaFrame(packet(), current).bodies.some((b) => b.id === h.id)).toBe(true)
  expect(decodeArenaFrame(packet(), current).bodies.some((b) => b.id === h.id)).toBe(false)
  h.mass += 4
  expect(decodeArenaFrame(packet(), current).bodies.find((b) => b.id === h.id)?.mass).toBe(h.mass)
  world.step(new Map([[player.id, { ...idleInput, eject: true }]]))
  const pellet = [...world.pellets][0]!
  const snapshot = {
    ...view.frame(world, player, 1),
    bodies: [
      cell,
      f,
      { ...f, movedAt: 11 },
      { ...f, eventId: 9 },
      { ...f, eventId: 9, movedAt: 13 },
      h,
      { ...h, previousX: h.x - 3, vy: 3.75 },
      pellet,
      { ...pellet, pullSpeed: 0 },
      { ...pellet, pullSpeed: 12.34 },
    ],
  }
  expect(decodeArenaFrame(structuredClone(encodeArenaFrame(snapshot)))).toEqual(snapshot)
})

it('keeps unchanged standings off the gameplay stream and sends the next ranking to both guests', async () => {
  const world = new MassArena(46, 0, 'off')
  const game = createGameServer({
    handleSignals: false,
    arena: { packCurrency: 'mass', createWorld: () => world, populationTarget: 0 },
  })
  const guests: ArenaPeer[] = []
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const addr = game.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('Missing test listener')
    const endpoint = 'ws://127.0.0.1:' + addr.port
    guests.push(await ArenaPeer.join(endpoint, 'First'))
    guests.push(await ArenaPeer.join(endpoint, 'Second', guests[0]!.room.roomId))
    await expect.poll(() => guests.every((g) => g.standings.connected === 2)).toBe(true)
    for (const p of world.players.values()) world.setPlayerMass(p.id, arenaConfig.metabolicFloor)
    await expect
      .poll(() =>
        guests.every((g) => g.standings.rows.every((r) => r.mass === arenaConfig.metabolicFloor)),
      )
      .toBe(true)
    const rankMessages = [0, 0],
      start = guests.map((g) => g.frames)
    for (const [i, g] of guests.entries())
      g.room.onMessage('standings', () => {
        rankMessages[i] = rankMessages[i]! + 1
      })
    await delay(networkConfig.standingsMs * 2 + 100)
    expect(rankMessages).toEqual([0, 0])
    expect(guests.every((g, i) => g.frames - start[i]! >= 12)).toBe(true)
    const owner = guests[0]!.frame!.self.id
    world.setPlayerMass(owner, 160)
    await expect
      .poll(() =>
        guests.every((g) => g.standings.rows[0]?.id === owner && g.standings.rows[0].mass > 150),
      )
      .toBe(true)
    expect(rankMessages.every((n) => n >= 1)).toBe(true)
  } finally {
    await Promise.all(guests.map((g) => g.leave()))
    await game.multiplayer.gracefullyShutdown(false)
  }
})

it('paces simulation and snapshots on independent deadlines and skips obsolete deliveries after a stall', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  let jump = 0
  const now = vi.spyOn(performance, 'now').mockImplementation(() => Date.now() + jump)
  const ticks = vi.fn(),
    frames = vi.fn()
  const endTicks = every(1000 / 30, ticks),
    endFrames = every(50, frames)
  try {
    vi.advanceTimersByTime(1002)
    expect(ticks).toHaveBeenCalledTimes(30)
    expect(frames).toHaveBeenCalledTimes(20)
    jump = 3000
    vi.advanceTimersByTime(50)
    expect(frames).toHaveBeenCalledTimes(21)
    expect(frames.mock.lastCall![0]).toBeGreaterThan(3000)
    endFrames()
    vi.advanceTimersByTime(200)
    expect(frames).toHaveBeenCalledTimes(21)
    expect(ticks.mock.calls.length).toBeGreaterThan(35)
  } finally {
    endTicks()
    endFrames()
    now.mockRestore()
    vi.useRealTimers()
  }
})

it('hints only at an actual rendered tick when the independent playout timer advances', () => {
  const arena = new MassArena(21, 0),
    owner = arena.addPlayer({ x: 1600, y: 1600 })
  const replica = new ArenaReplica(),
    view = new InterestView()
  for (let i = 0; i < 12; i++) arena.step()
  replica.apply(view.frame(arena, owner, 0), 100)
  expect(replica.presentedTick).toBeUndefined()
  replica.present(0)
  const last = replica.presentedTick!
  replica.clock.advanceTo(300)
  expect(replica.clock.displayTick).toBeGreaterThan(last + 1)
  expect(replica.presentedTick).toBe(last)
  replica.present(16)
  expect(replica.presentedTick).toBe(Math.round(replica.clock.displayTick))
  replica.resetStream()
  expect(replica.presentedTick).toBeUndefined()
})

it('credits held motion after the host acknowledges an edge before its local prediction slot', () => {
  const arena = new MassArena(62, 0),
    owner = arena.addPlayer({ x: 1400, y: 1400 }, 100)
  const view = new InterestView(),
    replica = new ArenaReplica()
  replica.apply(view.frame(arena, owner, 0), 0)
  const steering = { mode: 'direction' as const, x: 0, y: 1 }
  const edge = { v: ARENA_PROTOCOL, seq: 1, steering, tool: 'dust' as const }
  arena.step(new Map([[owner.id, edge]]))
  replica.apply(view.frame(arena, owner, 1), 40, [edge])
  expect(replica.nextSeq).toBe(2)
  replica.predict({ v: ARENA_PROTOCOL, seq: 2, steering })
  arena.step(new Map([[owner.id, { steering }]]))
  replica.apply({ ...view.frame(arena, owner, 1), heldTicks: 1 }, 80)
  expect(replica.localTick).toBe(arena.tick)
  expect([...replica.displayCells()][0]!.y).toBeCloseTo([...owner.cells][0]!.y, 8)
})

it('sends owner objective progress only on change and explicitly clears it after the event', () => {
  const arena = new MassArena(5, 0),
    owner = arena.addPlayer({ x: 500, y: 500 }),
    base = new InterestView().frame(arena, owner, 0),
    writer = new FrameDelta()
  const first = decodeArenaFrame(encodeArenaFrame(base, undefined, writer))
  const stats = {
    goldCollected: 0,
    massGained: 0,
    exposureTicks: 0,
    massDrained: 0,
    points: 2,
    qualified: false,
  }
  const update = { ...base, baseline: false, participation: stats }
  const received = decodeArenaFrame(encodeArenaFrame(update, undefined, writer), first)
  const quiet = encodeArenaFrame({ ...update, participation: { ...stats } }, undefined, writer)
  expect(quiet.participation).toBeUndefined()
  expect(decodeArenaFrame(quiet, received).participation).toEqual(stats)
  const end = encodeArenaFrame({ ...update, participation: null }, undefined, writer)
  expect(end.participation).toBeNull()
  expect(decodeArenaFrame(end, received).participation).toBeNull()
})

it('stamps consecutive commands with consecutive views so a control batch keeps its rewind hint', () => {
  const replica = new ArenaReplica()
  const views: number[] = []
  // A render stall repeats the shown tick, then a catch-up skips one. Both are common.
  for (const shown of [100, 100, 103]) {
    replica.presentedTick = shown
    views.push(replica.viewForCommand()!)
  }
  expect(views).toEqual([100, 101, 102])
  const frames = views.map((view, i) => ({
    v: ARENA_PROTOCOL,
    seq: i + 1,
    view,
    ...idleInput,
  }))
  const unpacked = unpackControls(packControls(frames))!
  expect(unpacked.map((f) => f.view)).toEqual(views)
  // A larger jump in playout starts a new sequence at the shown tick.
  replica.presentedTick = 140
  expect(replica.viewForCommand()).toBe(140)
})
