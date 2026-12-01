import { expect, it, vi } from 'vitest'
import { Arena, idleInput } from '@mutant-io/simulation'
import { decodeArenaFrame, encodeArenaFrame, isInputFrame, ARENA_PROTOCOL } from '@mutant-io/shared'
import { InterestView } from '../src/room-snapshot.js'
import { ArenaPeer } from './peer.js'
import { createGameServer } from '../src/server.js'
import { browserOriginAllowed, configuredOrigin } from '../src/request-origin.js'

it('sends revealed cells to an independent subscriber only inside the reveal window', async () => {
  const world = new Arena(98, 0)
  const game = createGameServer({
    handleSignals: false,
    arena: { createWorld: () => world, populationTarget: 0, protectionSeconds: 0 },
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
    cell.x = 3250
    cell.y = 3000
    world.index.update(own)
    world.setPlayerMass(id, 510)
    phantom.input({ ...idleInput, evolve: 'phantom', ability: true })
    await vi.waitFor(() => {
      expect(phantom.frame!.self.abilityUntil).toBeGreaterThan(world.tick)
      expect(observer.bodies.has(cell.id)).toBe(false)
    })
    observer.input({ ...idleInput, tool: 'dust' })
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
    const world = new Arena(109, 0),
      game = createGameServer({
        handleSignals: false,
        arena: { createWorld: () => world, populationTarget: 0, protectionSeconds: 0 },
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
      own.x = 3000
      own.y = 3000
      world.index.update(own)
      cell.x = 3240
      cell.y = 3000
      world.setPlayerMass(rival.id, 420)
      target.input({ ...idleInput, evolve: species, ability: true })
      await vi.waitFor(() =>
        expect(shooter.frame!.forms.find((f) => f.id === rival.id)?.abilityUntil).toBeGreaterThan(
          world.tick,
        ),
      )
      shooter.input({ ...idleInput, tool: 'disruptor' })
      await vi.waitFor(() => expect(target.frame!.self.abilityUntil).toBe(0))
      for (const peer of peers)
        await vi.waitFor(() =>
          expect(
            peer.events.some((e) => e.disrupted === (species === 'titan' ? 'shield' : 'spikes')),
          ).toBe(true),
        )
      expect(target.frame!.self.charges[species]).toBe(1)
      shooter.input({ ...idleInput, tool: 'wave' })
      for (const peer of peers)
        await vi.waitFor(() => expect(peer.bodies.get(cell.id)?.x).toBeGreaterThan(3270))
    } finally {
      await Promise.all(peers.map((p) => p.leave()))
      await game.multiplayer.gracefullyShutdown(false)
    }
  },
)
it('round-trips filtered motion and sends each hazard rest position exactly once', () => {
  const arena = new Arena(42, 0),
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
