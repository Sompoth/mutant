import { setTimeout as delay } from 'node:timers/promises'
import { expect, it } from 'vitest'
import { Arena, type Cell, type Player } from '@mutant-io/simulation'
import { createGameServer } from '../src/server.js'
import { ArenaPeer } from './peer.js'

function first(player: Player) {
  return [...player.cells][0]!
}
function place(world: Arena, c: Cell, x: number, y: number) {
  c.x = c.previousX = x
  c.y = c.previousY = y
  c.vx = c.vy = c.impulseX = c.impulseY = 0
  world.index.update(c)
}

it('lets a lagging attacker absorb the pose it saw, once, as both independent clients observe', async () => {
  const world = new Arena(13, 0, 'off')
  const game = createGameServer({
    handleSignals: false,
    arena: {
      createWorld: () => world,
      populationTarget: 0,
      protectionSeconds: 0,
      lagCompensationMs: 250,
    },
  })
  const peers: ArenaPeer[] = []
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const address = game.httpServer.address()
    if (!address || typeof address === 'string') throw Error('Missing test listener')
    const endpoint = 'ws://127.0.0.1:' + address.port
    const hunter = await ArenaPeer.join(endpoint, 'Hunter')
    peers.push(hunter)
    const prey = await ArenaPeer.join(endpoint, 'Prey', hunter.room.roomId)
    peers.push(prey)
    await expect.poll(() => hunter.frame && prey.frame).toBeTruthy()
    const [h, p] = [...world.players.values()] as [Player, Player]
    world.setPlayerMass(h.id, 400)
    world.setPlayerMass(p.id, 100)
    const a = first(h),
      b = first(p)
    // Inside reach while the hunter is still shielded, so the host cannot resolve it yet.
    h.protectedUntil = world.tick + 1000
    place(world, a, 4000, 4000)
    place(world, b, 4040, 4000)
    await delay(150)
    const seen = world.tick
    // The prey slips outside reach but still touches: an unlagged attacker could not absorb it.
    place(world, b, 4110, 4000)
    await delay(40)
    h.protectedUntil = 0
    // Unlagged, the host cannot absorb from here; the stale view must arrive inside the window.
    expect(world.entities.has(b.id)).toBe(true)
    hunter.input({ steering: { mode: 'idle' }, view: seen })
    await expect.poll(() => world.entities.has(b.id), { timeout: 4000 }).toBe(false)
    expect(world.lagCompensatedAbsorptions).toBe(1)
    for (const peer of [hunter, prey])
      await expect
        .poll(() => peer.events.filter((e) => e.kind === 'consume' && e.sourceId === b.id).length)
        .toBe(1)
    await expect.poll(() => prey.frame?.self.diedAt).not.toBeNull()
  } finally {
    await Promise.all(peers.map((peer) => peer.leave()))
    await game.multiplayer.gracefullyShutdown(false)
  }
})

it('refuses an old view once the rival has escaped contact', async () => {
  const world = new Arena(14, 0, 'off')
  const game = createGameServer({
    handleSignals: false,
    arena: {
      createWorld: () => world,
      populationTarget: 0,
      protectionSeconds: 0,
      lagCompensationMs: 250,
    },
  })
  const peers: ArenaPeer[] = []
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const address = game.httpServer.address()
    if (!address || typeof address === 'string') throw Error('Missing test listener')
    const endpoint = 'ws://127.0.0.1:' + address.port
    const hunter = await ArenaPeer.join(endpoint, 'Hunter')
    peers.push(hunter)
    peers.push(await ArenaPeer.join(endpoint, 'Prey', hunter.room.roomId))
    await expect.poll(() => hunter.frame).toBeTruthy()
    const [h, p] = [...world.players.values()] as [Player, Player]
    world.setPlayerMass(h.id, 400)
    world.setPlayerMass(p.id, 100)
    const a = first(h),
      b = first(p)
    h.protectedUntil = world.tick + 1000
    place(world, a, 4000, 4000)
    place(world, b, 4040, 4000)
    await delay(150)
    const seen = world.tick
    place(world, b, 4160, 4000)
    await delay(40)
    h.protectedUntil = 0
    hunter.input({ steering: { mode: 'idle' }, view: seen })
    await delay(300)
    expect(world.entities.has(b.id)).toBe(true)
    expect(world.lagCompensatedAbsorptions).toBe(0)
  } finally {
    await Promise.all(peers.map((peer) => peer.leave()))
    await game.multiplayer.gracefullyShutdown(false)
  }
})
