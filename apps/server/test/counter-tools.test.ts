import { MassArena } from './mass-arena.js'
import { expect, it, vi } from 'vitest'
import { idleInput } from '@mutant-io/simulation'
import {
  arenaConfig,
  counterTools,
  counterToolStartingUses,
  networkConfig,
} from '@mutant-io/game-config'
import { decodeArenaFrame, encodeArenaFrame, isInputFrame, ARENA_PROTOCOL } from '@mutant-io/shared'
import { InterestView } from '../src/room-snapshot.js'
import { ArenaPeer } from './peer.js'
import { createGameServer } from '../src/server.js'
import { browserOriginAllowed, configuredOrigin } from '../src/request-origin.js'

it('charges one refill per sequence and restores only the buyer’s inventory on reconnect', async () => {
  const world = new MassArena(94, 0, 'off')
  const game = createGameServer({
    handleSignals: false,
    arena: {
      packCurrency: 'mass',
      createWorld: () => world,
      populationTarget: 0,
      protectionSeconds: 0,
    },
  })
  const peers: ArenaPeer[] = []
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const address = game.httpServer.address()
    if (!address || typeof address === 'string') throw Error('Missing listener')
    const endpoint = 'ws://127.0.0.1:' + address.port
    const buyer = await ArenaPeer.join(endpoint, 'Buyer')
    peers.push(buyer)
    const observer = await ArenaPeer.join(endpoint, 'Observer', buyer.room.roomId)
    peers.push(observer)
    await vi.waitFor(() => expect(buyer.frame && observer.frame).toBeTruthy())
    const id = buyer.frame!.self.id
    const rival = [...world.players.get(observer.frame!.self.id)!.cells][0]!
    const own = [...world.players.get(id)!.cells][0]!
    rival.x = own.x + (own.x > arenaConfig.size / 2 ? -200 : 200)
    rival.y = own.y
    world.index.update(rival)
    world.setPlayerMass(id, 160)
    buyer.input({ ...idleInput, evolve: 'predator' })
    await vi.waitFor(() => expect(observer.frame!.forms.some((form) => form.id === id)).toBe(true))
    const refill = { ...idleInput, buyTool: 'disruptor' } as const
    const seq = buyer.input(refill)
    buyer.room.send('input', { v: ARENA_PROTOCOL, seq, ...refill })
    const { cost, uses } = counterTools.disruptor.pack
    await vi.waitFor(() => {
      expect(buyer.frame!.self.toolCharges.disruptor).toBe(counterToolStartingUses + uses)
      expect(observer.bodies.has(own.id)).toBe(true)
    })
    expect(world.massFlow.toolSpent).toBe(cost)
    expect(observer.frame!.self.toolCharges.disruptor).toBe(counterToolStartingUses)
    expect(observer.frame!.forms.find((form) => form.id === id)).not.toHaveProperty('toolCharges')
    expect(observer.bodies.get(own.id)).not.toHaveProperty('toolCharges')
    buyer.input({ ...idleInput, tool: 'disruptor' })
    await vi.waitFor(() => expect(buyer.frame!.self.toolCharges.disruptor).toBe(uses))
    const ready = buyer.frame!.self.toolReadyAt.disruptor
    const token = buyer.room.reconnectionToken
    await vi.waitFor(() => expect(observer.standings.connected).toBe(2), { timeout: 2500 })
    await buyer.interrupt()
    await vi.waitFor(() => expect(observer.standings.connected).toBe(1), { timeout: 2500 })
    const returned = await ArenaPeer.reconnect(endpoint, token)
    peers.push(returned)
    await vi.waitFor(() => {
      expect(returned.frame?.self.id).toBe(id)
      expect(returned.frame?.self.toolCharges.disruptor).toBe(uses)
      expect(returned.frame?.self.toolReadyAt.disruptor).toBe(ready)
    })
    returned.input(refill)
    await vi.waitFor(() => expect(returned.frame!.self.toolCharges.disruptor).toBe(uses * 2))
    expect(world.massFlow.toolSpent).toBe(2 * cost)
  } finally {
    await Promise.all(peers.map((peer) => peer.leave()))
    await game.multiplayer.gracefullyShutdown(false)
  }
})

it('sends revealed cells to an independent subscriber only inside the reveal window', async () => {
  const world = new MassArena(98, 0)
  const game = createGameServer({
    handleSignals: false,
    arena: {
      packCurrency: 'mass',
      createWorld: () => world,
      populationTarget: 0,
      protectionSeconds: 0,
    },
  })
  const peers: ArenaPeer[] = []
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const address = game.httpServer.address()
    if (!address || typeof address === 'string') throw Error('Missing listener')
    const endpoint = 'ws://127.0.0.1:' + address.port
    const observer = await ArenaPeer.join(endpoint, 'Observer')
    peers.push(observer)
    const phantom = await ArenaPeer.join(endpoint, 'Phantom', observer.room.roomId)
    peers.push(phantom)
    await vi.waitFor(() => expect(phantom.frame && observer.frame).toBeTruthy())
    const id = phantom.frame!.self.id,
      rival = world.players.get(id)!
    const cell = [...rival.cells][0]!,
      own = [...world.players.get(observer.frame!.self.id)!.cells][0]!
    own.x = 3000
    own.y = 3000
    // A 500-unit centre separation is beyond the former dust range for this pair.
    cell.x = 3500
    cell.y = 3000
    world.index.update(own)
    world.setPlayerMass(id, 510)
    phantom.input({ ...idleInput, evolve: 'phantom', ability: true })
    await vi.waitFor(() => {
      expect(phantom.frame!.self.abilityUntil).toBeGreaterThan(world.tick)
      expect(observer.bodies.has(cell.id)).toBe(false)
    })
    const dustSeq = observer.input({ ...idleInput, tool: 'dust' })
    await vi.waitFor(() =>
      expect(observer.events.find((e) => e.tool === 'dust')?.inputSeq).toBe(dustSeq),
    )
    await vi.waitFor(() => expect(phantom.events.find((e) => e.tool === 'dust')).toBeDefined())
    expect(phantom.events.find((e) => e.tool === 'dust')).not.toHaveProperty('inputSeq')
    await vi.waitFor(() =>
      expect(observer.frame!.forms.find((f) => f.id === id)?.revealedUntil).toBeGreaterThan(
        world.tick,
      ),
    )
    const seen = observer.bodies.get(cell.id)
    expect(seen?.kind === 'cell' && seen.birthX === seen.x && seen.previousX === seen.x).toBe(true)
    expect(phantom.frame!.self.charges.phantom).toBe(0)
    await vi.waitFor(() => expect(observer.bodies.has(cell.id)).toBe(false), { timeout: 2500 })
    expect(observer.frame!.forms.some((f) => f.id === id)).toBe(false)
    expect(phantom.frame!.self.abilityUntil).toBeGreaterThan(world.tick)
  } finally {
    await Promise.all(peers.map((p) => p.leave()))
    await game.multiplayer.gracefullyShutdown(false)
  }
})
it.each(['titan', 'spiky'] as const)(
  'disrupts %s and confirms knockback for both live guests',
  async (species) => {
    const world = new MassArena(109, 0),
      game = createGameServer({
        handleSignals: false,
        arena: {
          packCurrency: 'mass',
          createWorld: () => world,
          populationTarget: 0,
          protectionSeconds: 0,
        },
      })
    const peers: ArenaPeer[] = []
    try {
      await game.multiplayer.listen(0, '127.0.0.1')
      const address = game.httpServer.address()
      if (!address || typeof address === 'string') throw Error('Missing listener')
      const endpoint = 'ws://127.0.0.1:' + address.port
      const shooter = await ArenaPeer.join(endpoint, 'Shooter')
      peers.push(shooter)
      const target = await ArenaPeer.join(endpoint, 'Target', shooter.room.roomId)
      peers.push(target)
      await vi.waitFor(() => expect(shooter.frame && target.frame).toBeTruthy())
      const own = [...world.players.get(shooter.frame!.self.id)!.cells][0]!
      const rival = world.players.get(target.frame!.self.id)!,
        cell = [...rival.cells][0]!
      const bankShot = species === 'spiky'
      own.x = bankShot ? 120 : arenaConfig.size - 360
      own.y = 3000
      world.index.update(own)
      cell.x = own.x + 240
      cell.y = 3000
      const initialX = cell.x
      world.setPlayerMass(rival.id, 420)
      target.input({ ...idleInput, evolve: species, ability: true })
      await vi.waitFor(() =>
        expect(shooter.frame!.forms.find((f) => f.id === rival.id)?.abilityUntil).toBeGreaterThan(
          world.tick,
        ),
      )
      shooter.input({
        steering: bankShot ? { mode: 'direction', x: -1, y: 0 } : idleInput.steering,
        tool: 'disruptor',
      })
      await vi.waitFor(() => expect(target.frame!.self.abilityUntil).toBe(0))
      for (const peer of peers) {
        await vi.waitFor(() => {
          const shot = peer.events.find(
            (e) => e.disrupted === (species === 'titan' ? 'shield' : 'spikes'),
          )
          expect(shot).toBeDefined()
          expect(shot!.ricochets).toEqual(bankShot ? [{ x: 0, y: 3000 }] : undefined)
        })
      }
      expect(target.frame!.self.charges[species]).toBe(1)
      shooter.input({ ...idleInput, tool: 'wave' })
      for (const peer of peers)
        await vi.waitFor(() => {
          const x = peer.bodies.get(cell.id)?.x
          if (bankShot) expect(x).toBeGreaterThan(initialX + 30)
          else expect(x).toBeLessThan(initialX - 15)
        })
    } finally {
      await Promise.all(peers.map((p) => p.leave()))
      await game.multiplayer.gracefullyShutdown(false)
    }
  },
)
it('delivers a confirmed local tool when the subscriber already has a full frame of feedback', () => {
  const arena = new MassArena(19, 0),
    owner = arena.addPlayer({ x: 3000, y: 3000 })
  arena.addFood([...owner.cells][0]!)
  arena.step()
  const feed = arena.events.find((e) => e.kind === 'feed')!
  const view = new InterestView()
  view.collect(
    arena,
    owner,
    Array.from({ length: networkConfig.maxEventsPerFrame }, () => feed),
  )
  arena.step(new Map([[owner.id, { ...idleInput, tool: 'disruptor' }]]))
  view.collect(arena, owner, arena.events)
  const frame = view.frame(arena, owner, 0)
  expect(frame.events).toHaveLength(networkConfig.maxEventsPerFrame)
  expect(frame.events.at(-1)?.tool).toBe('disruptor')
})

it('round-trips filtered motion and sends each hazard rest position exactly once', () => {
  const arena = new MassArena(42, 0),
    owner = arena.addPlayer({ x: 3000, y: 3000 }),
    view = new InterestView()
  const h = arena.addHazard({ x: 3300, y: 3100 })
  const first = view.frame(arena, owner, 0)
  expect(decodeArenaFrame(encodeArenaFrame(first))).toEqual(first)
  expect(view.frame(arena, owner, 0).bodies.some((b) => b.id === h.id)).toBe(false)
  h.vx = 75
  arena.step()
  expect(view.frame(arena, owner, 0).bodies.find((b) => b.id === h.id)?.x).toBe(h.x)
  h.vx = 0
  arena.step()
  expect(view.frame(arena, owner, 0).bodies).toContain(h)
  expect(view.frame(arena, owner, 0).bodies).not.toContain(h)
  view.baseline = true
  expect(view.frame(arena, owner, 0).bodies).toContain(h)
  const input = { v: ARENA_PROTOCOL, seq: 1, ...idleInput, tool: 'dust' }
  expect(isInputFrame(input)).toBe(true)
  expect(isInputFrame({ ...input, target: owner.id })).toBe(false)
  expect(isInputFrame({ ...input, tool: 'unknown' })).toBe(false)
})
it('admits the game browser and originless SDK through the same origin policy', () => {
  expect(browserOriginAllowed({ host: 'localhost:5173', origin: 'http://localhost:5173' })).toBe(
    true,
  )
  expect(browserOriginAllowed({})).toBe(true)
  const origin = configuredOrigin('https://game.example')
  expect(browserOriginAllowed({ host: 'backend', origin }, origin)).toBe(true)
  expect(browserOriginAllowed({ origin: 'https://elsewhere.example' }, origin)).toBe(false)
  expect(browserOriginAllowed({ origin: 'null' }, origin)).toBe(false)
  expect(browserOriginAllowed({ 'sec-fetch-site': 'cross-site' }, origin)).toBe(false)
  expect(() => configuredOrigin('https://game.example/path')).toThrow()
})

it('publishes field pickup deltas and collects them once over two independent sockets', async () => {
  const arena = new MassArena(123, 0, 'off')
  const game = createGameServer({
    handleSignals: false,
    arena: {
      packCurrency: 'mass',
      createWorld: () => arena,
      populationTarget: 0,
      protectionSeconds: 0,
    },
  })
  const peers: ArenaPeer[] = []
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const address = game.httpServer.address()
    if (!address || typeof address === 'string') throw Error('Missing listener')
    const endpoint = 'ws://127.0.0.1:' + address.port
    const a = await ArenaPeer.join(endpoint, 'Collector')
    peers.push(a)
    const b = await ArenaPeer.join(endpoint, 'Observer', a.room.roomId)
    peers.push(b)
    await vi.waitFor(() => expect(a.frame && b.frame).toBeTruthy())
    const actor = arena.players.get(a.frame!.self.id)!,
      other = arena.players.get(b.frame!.self.id)!
    const c = [...actor.cells][0]!,
      o = [...other.cells][0]!
    c.x = 3000
    c.y = 3000
    o.x = 3250
    o.y = 3000
    arena.index.update(c)
    arena.index.update(o)
    const stock = arena.addPickup({ x: 3100, y: 3000 }, 'wave'),
      shield = arena.addPickup({ x: 3140, y: 3000 }, 'titan')
    await vi.waitFor(() => expect(b.bodies.get(stock.id)).toMatchObject({ pickup: 'wave' }))
    await vi.waitFor(() => expect(a.bodies.get(shield.id)).toMatchObject({ pickup: 'titan' }))
    a.input({ steering: { mode: 'target', x: 3140, y: 3000 } })
    await vi.waitFor(() => expect(a.frame?.self.toolCharges.wave).toBe(2), { timeout: 3500 })
    await vi.waitFor(
      () =>
        expect(b.frame?.forms.find((f) => f.id === actor.id)).toMatchObject({
          species: null,
          fieldSpecies: 'titan',
        }),
      { timeout: 3500 },
    )
    expect(a.events.filter((e) => e.pickup === 'wave')).toHaveLength(1)
    expect(b.events.filter((e) => e.pickup === 'titan')).toHaveLength(1)
    expect(b.frame!.forms[0]).not.toHaveProperty('toolCharges')
    expect(b.bodies.has(stock.id) || b.bodies.has(shield.id)).toBe(false)
    await vi.waitFor(() => expect(b.frame?.forms.some((f) => f.id === actor.id)).toBe(false), {
      timeout: 4500,
    })
  } finally {
    await Promise.all(peers.map((p) => p.leave()))
    await game.multiplayer.gracefullyShutdown(false)
  }
}, 12000)

it('only accepts a bounded real cursor with a Disruptor action', () => {
  const cmd = {
    v: ARENA_PROTOCOL,
    seq: 1,
    ...idleInput,
    tool: 'disruptor',
    toolTarget: { x: 100, y: 300 },
  }
  expect(isInputFrame(cmd)).toBe(true)
  expect(isInputFrame({ ...cmd, tool: 'wave' })).toBe(false)
  expect(isInputFrame({ ...cmd, toolTarget: { x: Infinity, y: 2 } })).toBe(false)
  expect(isInputFrame({ ...cmd, toolTarget: { x: arenaConfig.size + 1, y: 2 } })).toBe(false)
})

it('clips split pulses to the observer interest area without exposing distant cell positions', () => {
  const a = new MassArena(7, 0),
    owner = a.addPlayer({ x: 6000, y: 6000 }, 120),
    observer = a.addPlayer({ x: 3100, y: 3000 })
  a.step(new Map([[owner.id, { ...idleInput, split: true }]]))
  const [near, far] = [...owner.cells]
  for (const [cell, x] of [
    [near!, 3000],
    [far!, 9000],
  ] as const) {
    cell.x = cell.previousX = x
    cell.y = cell.previousY = 3000
    cell.vx = cell.vy = cell.impulseX = cell.impulseY = 0
    a.index.update(cell)
  }
  a.step(new Map([[owner.id, { ...idleInput, tool: 'dust' }]]))
  const view = new InterestView()
  view.collect(a, observer, a.events)
  const shown = view.frame(a, observer, 0).events.find((e) => e.tool === 'dust')!
  expect(shown.pulses?.map((p) => p.cellId)).toEqual([near!.id])
  expect(shown.fromX).toBe(near!.x)
  expect(shown.cellId).toBe(near!.id)
  expect(a.events.find((e) => e.tool === 'dust')!.pulses).toHaveLength(2)
})
