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
        const world = new Arena(391, 0)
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
    a.room.send('input', { v: 1, seq: 9, steering: { mode: 'idle' }, mass: 500, owner: other })
    const sequence = a.input({ steering: { mode: 'direction', x: 1, y: 0 } })
    await vi.waitFor(() => expect([a, b].every((p) => !p.bodies.has(food.id))).toBe(true))
    expect(a.frame!.ack).toBe(sequence)
    const stop = a.input(idleInput)
    a.room.send('input', { v: 1, seq: stop, steering: { mode: 'idle' }, split: true })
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
  it('rejects an incompatible join before creating a room or reserving a seat', async () => {
    const created = worlds.length
    await expect(
      new Client(endpoint).joinOrCreate(ARENA_ROOM, { v: ARENA_PROTOCOL + 1 }),
    ).rejects.toThrow()
    expect(worlds).toHaveLength(created)
  })
})
