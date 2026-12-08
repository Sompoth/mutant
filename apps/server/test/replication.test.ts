import { MassArena } from './mass-arena.js'
import { expect, it } from 'vitest'
import { networkConfig } from '@mutant-io/game-config'
import { groupCenter, idleInput, type PlayerInput } from '@mutant-io/simulation'
import { ARENA_PROTOCOL, type ArenaSnapshot, type InputFrame } from '@mutant-io/shared'
import { ArenaReplica } from '../../client/src/network/replica.js'
import { InterestView } from '../src/room-snapshot.js'

it('sends stationary food once, evicts out-of-interest entities and filters event locations', () => {
  const arena = new MassArena(8, 0),
    self = arena.addPlayer({ x: 2500, y: 2500 })
  const nearby = arena.addFood({ x: 2700, y: 2500 }),
    far = arena.addFood({ x: 10000, y: 2500 })
  const view = new InterestView(),
    replica = new ArenaReplica()
  const initial = view.frame(arena, self, 0)
  expect(initial.bodies.map((b) => b.id)).toContain(nearby.id)
  expect(initial.bodies.map((b) => b.id)).not.toContain(far.id)
  replica.apply(structuredClone(initial))
  expect(view.frame(arena, self, 0).bodies.some((b) => b.id === nearby.id)).toBe(false)
  const c = [...self.cells][0]!
  c.x = 10000
  arena.index.update(c)
  view.collect(arena, self, [
    { kind: 'split', owner: 999, cellId: 444, x: 0, y: 0, fromX: 0, fromY: 0, radius: 10 },
  ])
  const moved = view.frame(arena, self, 0)
  expect(moved.events).toHaveLength(0)
  expect(moved.removed).toContain(nearby.id)
  replica.apply(structuredClone(moved))
  expect(replica.world.arena.entities.has(nearby.id)).toBe(false)
  expect(replica.world.arena.entities.has(far.id)).toBe(true)
})

it('keeps owner command receipts and maps split children under a full frame of spectator feedback', () => {
  const arena = new MassArena(34, 0)
  const owner = arena.addPlayer({ x: 2300, y: 2300 }, 180)
  const other = arena.addPlayer({ x: 2700, y: 2300 })
  arena.addFood([...other.cells][0]!)
  arena.step()
  const crowded = Array.from({ length: networkConfig.maxEventsPerFrame }, () => arena.events[0]!)
  const mine = new InterestView(),
    observer = new InterestView()
  mine.collect(arena, owner, crowded)
  arena.step(
    new Map([
      [
        owner.id,
        { ...idleInput, split: true, eject: true, evolve: 'predator', ability: true, tool: 'wave' },
      ],
    ]),
  )
  mine.collect(arena, owner, arena.events, 12)
  observer.collect(arena, other, arena.events, 33)
  const own = mine.frame(arena, owner, 12).events
  const publicCues = observer.frame(arena, other, 33).events
  const [parent, child] = [...owner.cells]
  expect(own).toHaveLength(networkConfig.maxEventsPerFrame)
  const receipts = own.filter((event) => event.inputSeq === 12)
  expect(receipts.map((e) => e.kind)).toEqual([
    'evolve',
    'ability-start',
    'split',
    'eject',
    'eject',
    'tool',
  ])
  expect(receipts.find((e) => e.kind === 'split')).toMatchObject({
    cellId: parent!.id,
    sourceId: child!.id,
  })
  expect(publicCues.find((e) => e.kind === 'split')).toMatchObject({
    cellId: parent!.id,
    sourceId: parent!.id,
  })
  expect(publicCues.every((e) => e.inputSeq === undefined)).toBe(true)
  expect(arena.events.every((e) => e.inputSeq === undefined)).toBe(true)
})

it('replays unacknowledged movement through ordered delay and jitter, and settles at the server stop position', () => {
  const arena = new MassArena(17, 0),
    self = arena.addPlayer({ x: 800, y: 1000 })
  const remote = arena.addPlayer({ x: 900, y: 1500 }),
    remoteCell = [...remote.cells][0]!
  const view = new InterestView(),
    replica = new ArenaReplica()
  replica.apply(structuredClone(view.frame(arena, self, 0)))
  const delivery: { due: number; frame: ArenaSnapshot }[] = []
  let peak = 0,
    previousX = 0,
    seenInterpolation = false
  for (let tick = 1; tick <= 90; tick++) {
    const go: PlayerInput = { steering: { mode: 'direction', x: 1, y: 0 } }
    const frame: InputFrame = { v: ARENA_PROTOCOL, seq: tick, ...(tick <= 28 ? go : idleInput) }
    expect(replica.predict(frame)).toBe(true)
    arena.step(
      new Map([
        [self.id, frame],
        [remote.id, go],
      ]),
    )
    if (tick % 3 !== 0) {
      const lag = [1, 4, 2, 3][tick % 4]!
      delivery.push({
        due: Math.max(tick + lag, delivery.at(-1)?.due ?? 0),
        frame: structuredClone(view.frame(arena, self, tick)),
      })
    }
    while (delivery.length && delivery[0]!.due <= tick) replica.apply(delivery.shift()!.frame)
    replica.stepPredictionTime()
    replica.clock.advance(1000 / 30)
    replica.present(1000 / 30)
    const predicted = groupCenter(replica.world.player)
    expect(predicted.x).toBeCloseTo(groupCenter(self).x, 6)
    expect(predicted.x).toBeGreaterThanOrEqual(previousX - 1e-8)
    previousX = predicted.x
    peak = Math.max(peak, replica.pending)
    const copy = replica.world.arena.entities.get(remoteCell.id)!
    const render = replica.position(copy, 1)
    // A stalled stream may extrapolate only the configured duration at the last observed speed.
    expect(render.x).toBeLessThanOrEqual(
      copy.x + (Math.abs(remoteCell.vx) * networkConfig.extrapolationMs) / 1000 + 0.05,
    )
    if (render.x < copy.x) seenInterpolation = true
  }
  expect(peak).toBeGreaterThan(1)
  expect(seenInterpolation).toBe(true)
  const snapshot = structuredClone(view.frame(arena, self, 90))
  replica.apply(snapshot)
  expect(replica.pending).toBe(0)
  expect(replica.apply({ ...snapshot, tick: 2 })).toBe(false)
  // During an interruption prediction memory stays bounded and authoritative outcomes never run locally.
  for (let i = 0; i < networkConfig.maxPredictionHistory; i++)
    expect(
      replica.predict({ v: ARENA_PROTOCOL, seq: 91 + i, ...idleInput, split: true, eject: true }),
    ).toBe(true)
  expect(replica.predict({ v: ARENA_PROTOCOL, seq: 1000, ...idleInput })).toBe(false)
  expect(replica.world.player.cells.size).toBe(1)
  expect(groupCenter(replica.world.player).mass).toBe(groupCenter(self).mass)
  arena.setPlayerMass(self.id, 80)
  view.baseline = true
  replica.apply(structuredClone(view.frame(arena, self, 1000)))
  expect(replica.pending).toBe(0)
  expect(groupCenter(replica.world.player).mass).toBe(80)
})

it('draws prey at its viewed pose but predicts no kill once it has outrun contact on the host', () => {
  const arena = new MassArena(24, 0, 'off')
  const ours = arena.addPlayer({ x: 3000, y: 5000 }, 160),
    rival = arena.addPlayer({ x: 3130, y: 5000 }, 40)
  const lead = [...ours.cells][0]!,
    prey = [...rival.cells][0]!
  lead.vx = 170
  prey.vx = 225
  const interest = new InterestView(),
    replica = new ArenaReplica()
  replica.apply(structuredClone(interest.frame(arena, ours, 0)), 0)
  arena.tick = 10
  prey.x = 3210
  arena.index.update(prey)
  replica.apply(structuredClone(interest.frame(arena, ours, 0)), 333)
  const remote = replica.world.arena.entities.get(prey.id)!
  // These are legitimate pending absolute mouse samples, including a delayed input batch.
  let crossedBufferedPose = false
  for (let seq = 1; seq <= 32; seq++) {
    replica.predict({
      v: ARENA_PROTOCOL,
      seq,
      steering: { mode: 'target', x: 3400 + seq, y: 5000 },
    })
    const local = [...replica.world.player.cells][0]!
    const draw = replica.position(local, 1)
    if (Math.abs(draw.x - 3130) > 15) continue
    crossedBufferedPose = true
    // The host rewinds to this interpolated pose, so the screen must not move it.
    const shown = replica.position(remote, 1)
    expect(shown.x).toBeLessThan(3210)
  }
  expect(crossedBufferedPose).toBe(true)
  // The faster prey no longer touches the hunter at the host, which refuses any rewind.
  expect(replica.takePredicted().some((e) => e.kind === 'consume')).toBe(false)
  expect(replica.interactions.claimed(prey.id)).toBe(false)
  expect(lead.x).toBe(3000)
  expect(prey.x).toBe(3210)
  expect(ours.cellsEaten).toBe(0)
})

it('replays a predicted wall impact with the same steering and knockback as the host', () => {
  const arena = new MassArena(7, 0),
    self = arena.addPlayer({ x: 0, y: 1000 })
  const cell = [...self.cells][0]!
  cell.x += 8
  cell.vx = -90
  cell.impulseX = -150
  cell.impulseY = 75
  arena.index.update(cell)
  const view = new InterestView(),
    replica = new ArenaReplica()
  replica.apply(structuredClone(view.frame(arena, self, 0)))
  const first = { ...idleInput, v: ARENA_PROTOCOL, seq: 1 }
  replica.predict(first)
  arena.step(new Map([[self.id, first]]))
  const older = structuredClone(view.frame(arena, self, 1))
  const second = { ...idleInput, v: ARENA_PROTOCOL, seq: 2 }
  replica.predict(second)
  arena.step(new Map([[self.id, second]]))
  replica.apply(older)
  const copy = [...replica.world.player.cells][0]!
  expect(copy.x).toBeCloseTo(cell.x)
  expect(copy.y).toBeCloseTo(cell.y)
  expect(copy.impulseX).toBeCloseTo(cell.impulseX)
  expect(copy.impulseX).toBeGreaterThan(0)
  expect(copy.impulseY).toBeGreaterThan(0)
})

it('accepts server collision corrections without predicting a winner or keeping a ghost cell', () => {
  const arena = new MassArena(7, 0),
    self = arena.addPlayer({ x: 6000, y: 6000 })
  const rival = arena.addPlayer({ x: 6100, y: 6000 }, 100),
    view = new InterestView(),
    replica = new ArenaReplica()
  replica.apply(structuredClone(view.frame(arena, self, 0)))
  const cell = [...self.cells][0]!,
    killer = [...rival.cells][0]!
  const input: InputFrame = {
    v: ARENA_PROTOCOL,
    seq: 1,
    steering: { mode: 'direction', x: 1, y: 0 },
  }
  replica.predict(input)
  expect(replica.world.player.cells.size).toBe(1)
  killer.x = cell.x + 8
  arena.index.update(killer)
  arena.step(new Map([[self.id, input]]))
  replica.apply(structuredClone(view.frame(arena, self, 1)))
  expect(replica.world.arena.entities.has(cell.id)).toBe(false)
  expect(replica.world.player.diedAt).toBe(arena.tick)
  expect(replica.world.arena.entities.get(killer.id)?.mass).toBe(140)
})

it('sends only positions for known moving food and sends a full body on re-entry', () => {
  const a = new MassArena(8, 0),
    center = { x: 5000, y: 5000 }
  const owner = a.addPlayer({ x: 4500, y: 5000 }),
    food = a.addFood({ x: 5300, y: 5000 })
  const view = new InterestView(),
    replica = new ArenaReplica()
  a.worldEvents.trigger(a, 'black-hole', center)
  while (a.tick < a.worldEvents.state.until - 1) a.step()
  replica.apply(structuredClone(view.frame(a, owner, 0)))
  a.step()
  const moving = view.frame(a, owner, 0)
  expect(moving.bodies.some((b) => b.id === food.id)).toBe(false)
  expect(moving.movedFood).toEqual([[food.id, food.x, food.y]])
  replica.apply(structuredClone(moving))
  expect(replica.world.arena.entities.get(food.id)).toMatchObject({
    x: food.x,
    y: food.y,
    mass: food.mass,
  })
  const cell = [...owner.cells][0]!
  cell.x = 1000
  a.index.update(cell)
  a.step()
  const outside = view.frame(a, owner, 0)
  expect(outside.removed).toContain(food.id)
  expect(outside.movedFood).toBeUndefined()
  replica.apply(structuredClone(outside))
  cell.x = 4500
  a.index.update(cell)
  a.step()
  const reentry = view.frame(a, owner, 0)
  replica.apply(structuredClone(reentry))
  expect(reentry.bodies).toContain(food)
  a.step()
  a.worldEvents.cancel(a)
  a.step()
  const tail = view.frame(a, owner, 0)
  replica.apply(structuredClone(tail))
  expect(tail.movedFood).toEqual([[food.id, food.x, food.y]])
  expect(replica.world.arena.entities.get(food.id)).toMatchObject({ x: food.x })
  a.step()
  expect(view.frame(a, owner, 0).movedFood).toBeUndefined()
})

it('removes phased cells and queued receipts, admits one anonymous near cue and restarts interpolation on reveal', () => {
  const a = new MassArena(9, 0),
    owner = a.addPlayer({ x: 2000, y: 2000 }, 510),
    near = a.addPlayer({ x: 2180, y: 2000 }, 300),
    far = a.addPlayer({ x: 2600, y: 2000 }, 300)
  const view = new InterestView(),
    distant = new InterestView(),
    mine = new InterestView(),
    replica = new ArenaReplica()
  const cell = [...owner.cells][0]!
  a.step(new Map([[owner.id, { ...idleInput, evolve: 'phantom' }]]))
  replica.apply(structuredClone(view.frame(a, near, 0)))
  expect(replica.world.arena.players.get(owner.id)?.species).toBe('phantom')
  view.collect(a, near, a.events)
  a.step(new Map([[owner.id, { ...idleInput, ability: true }]]))
  for (const [v, p] of [
    [view, near],
    [distant, far],
    [mine, owner],
  ] as const)
    v.collect(a, p, a.events)
  const hidden = view.frame(a, near, 0),
    outside = distant.frame(a, far, 0),
    self = mine.frame(a, owner, 0)
  expect(hidden.distortion).toBe(true)
  expect(outside.distortion).toBe(false)
  for (const packet of [hidden, outside, new InterestView().frame(a, near, 0)]) {
    expect(packet.bodies.some((e) => e.kind === 'cell' && e.owner === owner.id)).toBe(false)
    expect(packet.forms.some((e) => e.id === owner.id)).toBe(false)
    expect(packet.events.some((e) => e.owner === owner.id)).toBe(false)
    expect(packet.guards).not.toContain(owner.id)
  }
  expect(hidden.removed).toContain(cell.id)
  expect(self.bodies.some((e) => e.id === cell.id)).toBe(true)
  expect(self.self.abilityUntil).toBeGreaterThan(self.tick)
  replica.apply(structuredClone(hidden))
  expect(replica.world.arena.players.has(owner.id)).toBe(false)
  a.step(new Map([[owner.id, { steering: { mode: 'direction', x: 1, y: 0 }, eject: true }]]))
  const revealed = view.frame(a, near, 0),
    publicCell = revealed.bodies.find((e) => e.id === cell.id)!
  expect(
    publicCell.kind === 'cell' &&
      publicCell.previousX === publicCell.x &&
      publicCell.birthX === publicCell.x,
  ).toBe(true)
  expect(revealed.distortion).toBe(false)
  replica.apply(structuredClone(revealed))
  expect(replica.world.arena.players.get(owner.id)?.species).toBe('phantom')
})

it('delivers the last-cell contact at its actual location before the next interest snapshot', () => {
  const arena = new MassArena(22, 0, 'off'),
    view = new InterestView()
  const victim = arena.addPlayer({ x: 9000, y: 9000 }, 40),
    hunter = arena.addPlayer({ x: 2200, y: 2100 }, 180)
  view.frame(arena, victim, 0)
  const target = [...victim.cells][0]!
  target.x = target.previousX = 2200
  target.y = target.previousY = 2100
  arena.index.update(target)
  arena.step()
  expect(victim.diedAt).toBe(arena.tick)
  view.collect(arena, victim, arena.events)
  const result = view.frame(arena, victim, 0)
  expect(result.events.filter((e) => e.kind === 'consume')).toHaveLength(1)
  expect(result.events.some((e) => e.kind === 'death' && e.owner === victim.id)).toBe(true)
  expect(result.bodies.some((b) => b.kind === 'cell' && b.owner === hunter.id)).toBe(true)
})
