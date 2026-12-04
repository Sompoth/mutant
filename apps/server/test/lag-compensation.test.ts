import { setTimeout as delay } from 'node:timers/promises'
import { expect, it } from 'vitest'
import { arenaConfig } from '@mutant-io/game-config'
import { Arena, idleInput, radiusForMass, type Cell, type Player } from '@mutant-io/simulation'
import { createGameServer } from '../src/server.js'
import { ArenaPeer } from './peer.js'
import { orderedLink } from '../../../tests/performance/ordered-link.js'

function first(player: Player) {
  return [...player.cells][0]!
}
function place(world: Arena, c: Cell, x: number, y: number) {
  c.x = c.previousX = x
  c.y = c.previousY = y
  c.vx = c.vy = c.impulseX = c.impulseY = 0
  world.index.update(c)
}

it.each([0, 50, 100, 150, 250])(
  'rejects a protected historical attacker, then confirms a genuine contact once on both clients with a %i ms cap',
  async (cap) => {
    const world = new Arena(13, 0, 'off')
    const game = createGameServer({
      handleSignals: false,
      arena: {
        createWorld: () => world,
        populationTarget: 0,
        protectionSeconds: 0,
        lagCompensationMs: cap,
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
      const seen = hunter.frame!.tick
      // The prey slips outside reach but still touches: an unlagged attacker could not absorb it.
      place(world, b, 4110, 4000)
      await delay(40)
      h.protectedUntil = 0
      // A client cannot promote its screen contact to a kill or replay an earlier protected pose.
      const seq = hunter.input({ steering: { mode: 'idle' }, view: seen })
      hunter.room.send('consume', { attacker: a.id, target: b.id, tick: seen })
      await expect.poll(() => hunter.frame?.ack).toBe(seq)
      expect(world.entities.has(b.id)).toBe(true)
      expect(h.opponentsDefeated).toBe(0)
      expect(prey.frame?.self.diedAt).toBeNull()
      place(world, a, b.x - 20, b.y)
      await expect.poll(() => world.entities.has(b.id)).toBe(false)
      expect(world.lagCompensatedAbsorptions).toBe(0)
      for (const peer of [hunter, prey])
        await expect
          .poll(() => peer.events.filter((e) => e.kind === 'consume' && e.sourceId === b.id).length)
          .toBe(1)
      await expect.poll(() => prey.frame?.self.diedAt).not.toBeNull()
    } finally {
      await Promise.all(peers.map((peer) => peer.leave()))
      await game.multiplayer.gracefullyShutdown(false)
    }
  },
)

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

it('absorbs a prey that pulled out of reach but still touches, as the hunter saw it, once on both guests', async () => {
  const world = new Arena(15, 0, 'off')
  const game = createGameServer({
    handleSignals: false,
    arena: { createWorld: () => world, populationTarget: 0, protectionSeconds: 0 },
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
    expect(world.lagCompensationTicks).toBeGreaterThan(0)
    const h = world.players.get(hunter.frame!.self.id)!,
      p = world.players.get(prey.frame!.self.id)!
    world.setPlayerMass(h.id, 400)
    world.setPlayerMass(p.id, 100)
    const a = first(h),
      b = first(p)
    // Touching but outside reach: the host cannot absorb it at any current tick.
    place(world, a, 4000, 4000)
    place(world, b, 4110, 4000)
    // A teleport between steps is only in the host history from the next stepped tick.
    const placedAt = world.tick
    await expect
      .poll(() => hunter.bodies.get(b.id)?.x === 4110 && hunter.frame!.tick > placedAt)
      .toBe(true)
    const seen = hunter.frame!.tick
    // The hunter moves onto the pose it saw while the prey pulls away, still touching.
    place(world, a, 4080, 4000)
    place(world, b, 4180, 4000)
    expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeLessThan(a.radius + b.radius)
    expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeGreaterThan(
      a.radius - b.radius * arenaConfig.consumeDepth,
    )
    hunter.input({ steering: { mode: 'idle' }, view: seen })
    await expect.poll(() => world.entities.has(b.id)).toBe(false)
    expect(world.lagCompensatedAbsorptions).toBe(1)
    expect(h.opponentsDefeated).toBe(1)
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

it('confirms a split child crossing the absorption boundary between ticks to both guests', async () => {
  const world = new Arena(21, 0, 'off')
  const game = createGameServer({
    handleSignals: false,
    arena: {
      createWorld: () => world,
      populationTarget: 0,
      protectionSeconds: 0,
      lagCompensationMs: 0,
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
    const h = world.players.get(hunter.frame!.self.id)!,
      p = world.players.get(prey.frame!.self.id)!
    world.setPlayerMass(h.id, 180)
    world.setPlayerMass(p.id, 50)
    const parent = first(h),
      target = first(p),
      childRadius = radiusForMass(90)
    place(world, parent, 3000, 3000)
    place(
      world,
      target,
      3000 + childRadius + 8,
      3000 + childRadius - target.radius * arenaConfig.consumeDepth - 0.2,
    )
    // Splitting clears the attacker's protection and starts the launch on the same host tick.
    h.protectedUntil = world.tick + 1000
    await expect.poll(() => hunter.bodies.has(target.id)).toBe(true)
    const seq = hunter.input({ ...idleInput, split: true })
    await expect
      .poll(() => h.opponentsDefeated, { message: 'Host resolves the staged split crossing' })
      .toBe(1)
    for (const peer of peers)
      await expect
        .poll(
          () => peer.events.filter((e) => e.kind === 'consume' && e.sourceId === target.id).length,
        )
        .toBe(1)
    const child = [...h.cells].find((c) => c.id !== parent.id)!
    expect(hunter.events.find((e) => e.kind === 'split')).toMatchObject({
      cellId: parent.id,
      sourceId: child.id,
      inputSeq: seq,
    })
    expect(prey.events.find((e) => e.kind === 'split')).not.toHaveProperty('inputSeq')
    expect(h.opponentsDefeated).toBe(1)
    expect(world.lagCompensatedAbsorptions).toBe(0)
  } finally {
    await Promise.all(peers.map((peer) => peer.leave()))
    await game.multiplayer.gracefullyShutdown(false)
  }
})

it.each([true, false])(
  'keeps escape and contest outcomes identical when the first attacker has the slow link (%s)',
  async (slowFirst) => {
    const world = new Arena(44, 0, 'off')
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
    const links: Awaited<ReturnType<typeof orderedLink>>[] = []
    try {
      await game.multiplayer.listen(0, '127.0.0.1')
      const address = game.httpServer.address()
      if (!address || typeof address === 'string') throw Error('Missing listener')
      links.push(await orderedLink(address.port), await orderedLink(address.port))
      const one = await ArenaPeer.join(links[0]!.origin.replace('http:', 'ws:'), 'First')
      peers.push(one)
      const two = await ArenaPeer.join(
        links[1]!.origin.replace('http:', 'ws:'),
        'Second',
        one.room.roomId,
      )
      peers.push(two)
      const defender = await ArenaPeer.join(
        'ws://127.0.0.1:' + address.port,
        'Defender',
        one.room.roomId,
      )
      peers.push(defender)
      await expect.poll(() => peers.every((p) => !!p.frame)).toBe(true)
      const [h, k, p] = peers.map((peer) => world.players.get(peer.frame!.self.id)!) as [
        Player,
        Player,
        Player,
      ]
      const a = first(h),
        other = first(k),
        b = first(p)
      world.setPlayerMass(h.id, 100)
      world.setPlayerMass(k.id, 100)
      world.setPlayerMass(p.id, 40)
      p.protectedUntil = world.tick + 1000
      place(world, a, 4965, 5000)
      place(world, other, 5035, 5000)
      place(world, b, 5000, 5000)
      await expect
        .poll(() => [one, two].every((peer) => peer.bodies.get(b.id)?.y === 5000))
        .toBe(true)
      links[0]!.setRtt(slowFirst ? 500 : 20)
      links[1]!.setRtt(slowFirst ? 20 : 500)
      // Each guest reports the actual snapshot it saw. The prey has since escaped coverage.
      place(world, b, 5000, 5048)
      p.protectedUntil = 0
      const firstSeq = one.input({ ...idleInput, view: one.frame!.tick })
      const secondSeq = two.input({ ...idleInput, view: two.frame!.tick })
      await expect
        .poll(() => one.frame?.ack === firstSeq && two.frame?.ack === secondSeq, { timeout: 6000 })
        .toBe(true)
      expect(p.diedAt).toBeNull()
      // On a genuinely contested tick, equalize individual masses after any staggered metabolism.
      world.setPlayerMass(h.id, 100)
      world.setPlayerMass(k.id, 100)
      place(world, b, 5000, 5000)
      for (const peer of peers) {
        await expect
          .poll(
            () =>
              peer.events
                .filter((e) => e.kind === 'consume' && e.sourceId === b.id)
                .map((e) => e.owner),
            { timeout: 6000 },
          )
          .toEqual([h.id])
      }
      expect([h.opponentsDefeated, k.opponentsDefeated, world.lagCompensatedAbsorptions]).toEqual([
        1, 0, 0,
      ])
    } finally {
      for (const link of links) link.setRtt(0)
      await Promise.all(peers.map((p) => p.leave()))
      await Promise.all(links.map((link) => link.close()))
      await game.multiplayer.gracefullyShutdown(false)
    }
  },
)
