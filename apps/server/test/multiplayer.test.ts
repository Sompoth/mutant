import { MassArena } from './mass-arena.js'
import { Client } from 'colyseus.js'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { arenaConfig } from '@mutant-io/game-config'
import { ARENA_PROTOCOL, ARENA_ROOM } from '@mutant-io/shared'
import { Arena, groupCenter, idleInput } from '@mutant-io/simulation'
import { createGameServer } from '../src/server.js'
import { ArenaPeer } from './peer.js'

describe('authoritative public rooms over real WebSockets', () => {
  const worlds: Arena[] = []
  const history = new WeakMap<Arena, Map<number, Map<number, number>>>()
  const server = createGameServer({
    handleSignals: false,
    arena: {
      packCurrency: 'mass',
      capacity: 2,
      populationTarget: 0,
      graceSeconds: 1,
      onTick: (_ms, world) => {
        const samples = history.get(world)!
        samples.set(
          world.tick,
          new Map([...world.players.values()].map((p) => [p.id, groupCenter(p).mass])),
        )
        samples.delete(world.tick - 120)
      },
      createWorld: () => {
        const world = new MassArena(391, 0)
        history.set(world, new Map())
        worlds.push(world)
        return world
      },
    },
  })
  const connections: ArenaPeer[] = []
  let endpoint: string
  beforeAll(async () => {
    await server.multiplayer.listen(0, '127.0.0.1')
    const address = server.httpServer.address()
    if (!address || typeof address === 'string') throw new Error('Missing listener')
    endpoint = 'ws://127.0.0.1:' + address.port
  })
  afterAll(async () => {
    await Promise.all(connections.map((p) => p.leave()))
    await server.multiplayer.gracefullyShutdown(false)
  })
  async function join(name: string) {
    const peer = await ArenaPeer.join(endpoint, name)
    connections.push(peer)
    await vi.waitFor(() => expect(peer.frame?.baseline).toBeDefined())
    return peer
  }
  it('shares food, cell births and removals, applies sequenced owned inputs, and allocates another room at capacity', async () => {
    const a = await join('Aster!'),
      b = await join('Aster!')
    const world = worlds.at(-1)!
    expect(a.room.roomId).toBe(b.room.roomId)
    expect(a.room.sessionId).not.toBe(b.room.sessionId)
    const id = a.frame!.self.id,
      other = b.frame!.self.id
    expect(id).not.toBe(other)
    await vi.waitFor(() => expect(b.standings.rows.map((r) => r.name)).toEqual(['Aster', 'Aster']))
    const c = await join('Third')
    expect(c.room.roomId).not.toBe(a.room.roomId)
    const [cell] = world.players.get(id)!.cells
    const food = world.addFood({ x: cell!.x + 80, y: cell!.y })
    await vi.waitFor(() => expect([a, b].every((p) => p.bodies.has(food.id))).toBe(true))
    a.room.send('input', {
      v: ARENA_PROTOCOL,
      seq: 9,
      steering: { mode: 'idle' },
      mass: 500,
      owner: other,
    })
    const sequence = a.input({ steering: { mode: 'direction', x: 1, y: 0 } })
    await vi.waitFor(() => expect([a, b].every((p) => !p.bodies.has(food.id))).toBe(true))
    expect(a.frame!.ack).toBe(sequence)
    const stop = a.input(idleInput)
    a.room.send('input', { v: ARENA_PROTOCOL, seq: stop, steering: { mode: 'idle' }, split: true })
    await vi.waitFor(() => expect(a.frame!.ack).toBe(stop))
    expect(world.players.get(id)!.cells.size).toBe(1)
    expect(a.frame!.self.foodEaten).toBe(1)
    for (const p of [a, b])
      expect(p.bodies.get(cell!.id)?.mass).toBe(history.get(world)!.get(p.frame!.tick)!.get(id))
    a.input({ ...idleInput, split: true })
    const owned = (p: ArenaPeer) =>
      [...p.bodies.values()].filter((e) => e.kind === 'cell' && e.owner === id)
    await vi.waitFor(() => expect([owned(a).length, owned(b).length]).toEqual([2, 2]))
    await b.leave()
    await vi.waitFor(() => expect(world.players.has(other)).toBe(false))
    await a.leave()
    await c.leave()
  })
  it('shows both guests the same pellet hit, moving hazard, mass reward and fracture', async () => {
    const shooter = await join('Shooter'),
      witness = await join('Witness')
    try {
      const world = worlds.at(-1)!,
        owner = shooter.frame!.self.id
      const cell = [...world.players.get(owner)!.cells][0]!
      const other = [...world.players.get(witness.frame!.self.id)!.cells][0]!
      other.x = cell.x
      other.y = cell.y + 420
      world.index.update(other)
      world.setPlayerMass(owner, 104)
      const launchX = cell.x + 265,
        hazard = world.addHazard({ x: launchX, y: cell.y })
      const peers = [shooter, witness]
      await vi.waitFor(() => expect(peers.every((p) => p.bodies.has(hazard.id))).toBe(true))
      shooter.input({ ...idleInput, eject: true })
      await vi.waitFor(
        () =>
          expect(
            peers.every((p) => {
              const seen = p.bodies.get(hazard.id)
              return (
                seen?.kind === 'hazard' &&
                seen.x > launchX + 2 &&
                seen.mass === arenaConfig.hazardMass + arenaConfig.ejectMass
              )
            }),
          ).toBe(true),
        { timeout: 2500 },
      )
      const drive = setInterval(
        () => shooter.input({ steering: { mode: 'target', x: hazard.x, y: hazard.y } }),
        50,
      )
      try {
        await vi.waitFor(
          () => {
            for (const peer of peers) {
              expect(peer.bodies.has(hazard.id)).toBe(false)
              const pieces = [...peer.bodies.values()].filter(
                (e) => e.kind === 'cell' && e.owner === owner,
              )
              expect(pieces).toHaveLength(arenaConfig.hazardPieces)
              const mass = pieces.reduce((n, e) => n + e.mass, 0)
              expect(mass).toBeCloseTo(history.get(world)!.get(peer.frame!.tick)!.get(owner)!, 9)
              expect(mass).toBeGreaterThan(104)
              expect(mass).toBeLessThanOrEqual(104 + arenaConfig.hazardMass)
            }
          },
          { timeout: 5000 },
        )
      } finally {
        clearInterval(drive)
      }
      const [replacement] = world.hazards
      expect(world.hazards.size).toBe(1)
      expect(replacement!.id).not.toBe(hazard.id)
      expect(
        Math.hypot(replacement!.x - hazard.x, replacement!.y - hazard.y),
      ).toBeGreaterThanOrEqual(arenaConfig.hazardRelocationDistance)
    } finally {
      await shooter.leave()
      await witness.leave()
    }
  }, 10000)

  it('reserves identity only for a valid reconnection token, clears queued movement and expires a disconnected seat', async () => {
    const a = await join('Returning')
    const id = a.frame!.self.id,
      room = a.room.roomId,
      token = a.room.reconnectionToken,
      world = worlds.at(-1)!
    a.input({ steering: { mode: 'direction', x: 1, y: 0 } })
    await vi.waitFor(() => expect(a.frame!.ack).toBe(1))
    await a.interrupt()
    await expect(new Client(endpoint).reconnect(room + ':' + a.room.sessionId)).rejects.toThrow()
    const b = await ArenaPeer.reconnect(endpoint, token)
    connections.push(b)
    await vi.waitFor(() => expect(b.frame?.self.id).toBe(id))
    expect(b.room.roomId).toBe(room)
    expect(b.frame!.ack).toBe(1)
    b.input(idleInput)
    await vi.waitFor(() => expect(b.frame!.ack).toBe(2))
    const next = b.room.reconnectionToken
    await b.interrupt()
    await vi.waitFor(() => expect(world.players.has(id)).toBe(false), { timeout: 3500 })
    await expect(new Client(endpoint).reconnect(next)).rejects.toThrow()
    expect([...world.entities.values()].some((e) => e.kind === 'cell' && e.owner === id)).toBe(
      false,
    )
  })
  it('lets a Titan react to a visible incoming dash over a second socket', async () => {
    const attacker = await join('Dash'),
      defender = await join('Armor')
    try {
      const world = worlds.at(-1)!,
        predator = world.players.get(attacker.frame!.self.id)!,
        titan = world.players.get(defender.frame!.self.id)!
      const source = [...predator.cells][0]!,
        target = [...titan.cells][0]!
      target.x = source.x + 180
      target.y = source.y
      world.index.update(target)
      world.setPlayerMass(predator.id, 620)
      world.setPlayerMass(titan.id, 300)
      attacker.input({ ...idleInput, evolve: 'predator' })
      defender.input({ ...idleInput, evolve: 'titan' })
      await vi.waitFor(() =>
        expect(defender.frame?.forms.find((f) => f.id === predator.id)?.species).toBe('predator'),
      )
      predator.protectedUntil = titan.protectedUntil = 0
      const start = source.x
      attacker.input({ ...idleInput, ability: true })
      await vi.waitFor(
        () =>
          expect(
            defender.events.some((e) => e.kind === 'ability-start' && e.owner === predator.id),
          ).toBe(true),
        { interval: 10 },
      )
      const tell = defender.frame!.forms.find((f) => f.id === predator.id)!
      expect(tell.abilityAim).toEqual({ x: 1, y: 0 })
      defender.input({ ...idleInput, ability: true })
      await vi.waitFor(() =>
        expect(attacker.frame?.forms.find((f) => f.id === titan.id)?.abilityUntil).toBeGreaterThan(
          world.tick,
        ),
      )
      await vi.waitFor(() => expect(source.x - start).toBeGreaterThan(155))
      expect(titan.cells.size).toBe(1)
      expect(world.massFlow.abilitySpent).toBe(32)
    } finally {
      await attacker.leave()
      await defender.leave()
    }
  })
  it('replicates a switched form after mass loss and keeps each ability cooldown separate', async () => {
    const owner = await join('Switcher'),
      observer = await join('Witness')
    const arena = worlds.at(-1)!,
      id = owner.frame!.self.id,
      player = arena.players.get(id)!
    try {
      const near = [...arena.players.get(observer.frame!.self.id)!.cells][0]!,
        cell = [...player.cells][0]!
      near.x = cell.x
      near.y = cell.y + 300
      arena.index.update(near)
      arena.setPlayerMass(id, 150)
      owner.input({ ...idleInput, evolve: 'phantom' })
      await vi.waitFor(() => expect(owner.notices.at(-1)).toMatch(/500 peak mass/))
      owner.input({ ...idleInput, evolve: 'predator', ability: true })
      await vi.waitFor(() =>
        expect(owner.frame!.self.abilityReadyAt.predator ?? 0).toBeGreaterThan(0),
      )
      const cooldown = owner.frame!.self.abilityReadyAt.predator
      arena.setPlayerMass(id, 300)
      arena.setPlayerMass(id, 40)
      await vi.waitFor(() => expect(player.abilityUntil).toBe(0))
      owner.input({ ...idleInput, evolve: 'titan', ability: true })
      await vi.waitFor(() =>
        expect(observer.frame?.forms.find((p) => p.id === id)?.species).toBe('titan'),
      )
      // Each ability key keeps its own cooldown: Titan casts while the dash cools down.
      await vi.waitFor(() => expect(owner.frame!.self.abilityReadyAt.titan ?? 0).toBeGreaterThan(0))
      expect(owner.frame!.self.abilityReadyAt.predator).toBe(cooldown)
      expect(owner.frame!.self.peakMass).toBe(300)
      expect(arena.massFlow.abilitySpent).toBe(32)
    } finally {
      await owner.leave()
      await observer.leave()
    }
  })
  it('cancels phase on a dropped socket, preserves the cooldown on reconnect and filters private failure feedback', async () => {
    const owner = await join('Phase'),
      rival = await join('Observer')
    const world = worlds.at(-1)!,
      id = owner.frame!.self.id,
      p = world.players.get(id)!,
      body = [...p.cells][0]!
    let restored: ArenaPeer | undefined
    try {
      const witness = world.players.get(rival.frame!.self.id)!,
        w = [...witness.cells][0]!
      world.setPlayerMass(id, 510)
      world.setPlayerMass(witness.id, 300)
      w.x = body.x + 200
      w.y = body.y
      world.index.update(w)
      owner.input({ ...idleInput, evolve: 'phantom' })
      await vi.waitFor(() =>
        expect(rival.frame?.forms.some((f) => f.id === id && f.species === 'phantom')).toBe(true),
      )
      owner.input({ ...idleInput, ability: true })
      await vi.waitFor(() =>
        expect(rival.frame?.distortion && !rival.bodies.has(body.id)).toBe(true),
      )
      const cooldown = owner.frame!.self.abilityReadyAt.phantom,
        token = owner.room.reconnectionToken
      expect(cooldown).toBeGreaterThan(0)
      expect(owner.bodies.has(body.id)).toBe(true)
      expect(rival.events.some((e) => e.owner === id && e.kind === 'ability-start')).toBe(false)
      await owner.interrupt()
      await vi.waitFor(() => expect(rival.bodies.has(body.id)).toBe(true))
      restored = await ArenaPeer.reconnect(endpoint, token)
      await vi.waitFor(() => expect(restored?.frame?.self.species).toBe('phantom'))
      expect(restored.frame!.self.abilityUntil).toBe(0)
      expect(restored.frame!.self.abilityReadyAt.phantom).toBe(cooldown)
      expect(restored.frame!.self.charges.phantom).toBe(0)
      restored.input({ ...idleInput, ability: true })
      await vi.waitFor(() => expect(restored?.notices.at(-1)).toMatch(/cooling down/))
      expect(rival.notices).toEqual([])
    } finally {
      await restored?.leave()
      await owner.leave()
      await rival.leave()
    }
  })
  it('rejects an incompatible join before creating a room or reserving a seat', async () => {
    const created = worlds.length
    await expect(
      new Client(endpoint).joinOrCreate(ARENA_ROOM, { v: ARENA_PROTOCOL + 1 }),
    ).rejects.toThrow()
    expect(worlds).toHaveLength(created)
  })
})
