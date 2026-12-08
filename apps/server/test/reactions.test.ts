import { expect, it, vi } from 'vitest'
import { Arena } from '@mutant-io/simulation'
import { networkConfig, simulationConfig } from '@mutant-io/game-config'
import type { ArenaReaction } from '@mutant-io/shared'
import { ArenaPeer } from './peer.js'
import { createGameServer } from '../src/server.js'

it('delivers emoji reactions to the owner and visible peers only, once per cooldown', async () => {
  const world = new Arena(117, 0)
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
    const sender = await ArenaPeer.join(endpoint, 'Sender')
    peers.push(sender)
    const near = await ArenaPeer.join(endpoint, 'Near', sender.room.roomId)
    peers.push(near)
    const far = await ArenaPeer.join(endpoint, 'Far', sender.room.roomId)
    peers.push(far)
    await vi.waitFor(() => expect(sender.frame && near.frame && far.frame).toBeTruthy())
    const received = new Map<ArenaPeer, ArenaReaction[]>(peers.map((p) => [p, []]))
    for (const peer of peers)
      peer.room.onMessage('reaction', (r: ArenaReaction) => received.get(peer)!.push(r))
    const place = (peer: ArenaPeer, x: number, y: number) => {
      const cell = [...world.players.get(peer.frame!.self.id)!.cells][0]!
      cell.x = x
      cell.y = y
      world.index.update(cell)
    }
    place(sender, 3000, 3000)
    place(near, 3300, 3000)
    place(far, 9000, 9000)
    const owner = sender.frame!.self.id
    await vi.waitFor(() => {
      expect([...near.bodies.values()].some((b) => b.kind === 'cell' && b.owner === owner)).toBe(
        true,
      )
      expect([...far.bodies.values()].some((b) => b.kind === 'cell' && b.owner === owner)).toBe(
        false,
      )
    })
    sender.room.send('react', 'not-a-reaction')
    sender.room.send('react', { id: 'help' })
    sender.room.send('react', 'help')
    sender.room.send('react', 'feed')
    await vi.waitFor(() => {
      expect(received.get(sender)!.map((r) => r.reaction)).toEqual(['help'])
      expect(received.get(near)!.map((r) => r.reaction)).toEqual(['help'])
    })
    const [shown] = received.get(near)!
    expect(shown!.owner).toBe(owner)
    expect(shown!.until).toBeGreaterThan(world.tick)
    // After the cooldown the owner may react again.
    const ready =
      world.tick + networkConfig.reactionCooldownSeconds * simulationConfig.ticksPerSecond + 2
    await vi.waitFor(() => expect(world.tick).toBeGreaterThan(ready), { timeout: 4000 })
    sender.room.send('react', 'gg')
    await vi.waitFor(() =>
      expect(received.get(near)!.map((r) => r.reaction)).toEqual(['help', 'gg']),
    )
    expect(received.get(far)).toEqual([])
  } finally {
    await Promise.all(peers.map((p) => p.leave()))
    await game.multiplayer.gracefullyShutdown(false)
  }
}, 15000)
