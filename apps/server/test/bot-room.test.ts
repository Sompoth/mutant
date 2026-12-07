import { expect, it, vi } from 'vitest'
import { Arena } from '@mutant-io/simulation'
import { botConfig } from '@mutant-io/game-config'
import type { BotObservation } from '@mutant-io/shared'
import { createGameServer } from '../src/server.js'
import { ArenaPeer } from './peer.js'

it('keeps human seats available, distinguishes AI victims and sends only subscribed visible decisions', async () => {
  const world = new Arena(1701, 0)
  const game = createGameServer({
    handleSignals: false,
    arena: { capacity: 6, populationTarget: 40, botDiagnostics: true, createWorld: () => world },
  })
  const peers: ArenaPeer[] = []
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const address = game.httpServer.address()
    if (!address || typeof address === 'string') throw Error('Missing listener')
    const endpoint = 'ws://127.0.0.1:' + address.port
    const observer = await ArenaPeer.privateWithBots(endpoint, 'Biologist', 6)
    peers.push(observer)
    await vi.waitFor(() => expect(observer.standings).toMatchObject({ connected: 1, bots: 5 }), {
      timeout: 4000,
    })
    const visitor = await observer.invite(endpoint, 'Guest')
    peers.push(visitor)
    const unsubscribed: BotObservation[][] = [],
      samples: { rows: BotObservation[]; visible: Set<number> }[] = []
    visitor.room.onMessage('bot-debug', (rows: BotObservation[]) => unsubscribed.push(rows))
    observer.room.onMessage('bot-debug', (rows: BotObservation[]) => {
      const visible = new Set<number>()
      for (const b of observer.bodies.values()) if (b.kind === 'cell') visible.add(b.owner)
      samples.push({ rows, visible })
    })
    observer.room.send('bot-debug', true)
    await vi.waitFor(() => expect(observer.standings).toMatchObject({ connected: 2, bots: 4 }), {
      timeout: 5000,
    })
    expect(
      observer.standings.rows
        .filter((row) => !row.bot)
        .map((row) => row.name)
        .sort(),
    ).toEqual(['Biologist', 'Guest'])
    const rankings = observer.standings.rows.filter((row) => row.bot)
    const far = world.players.get(rankings[0]!.id)!
    const farCell = [...far.cells][0]!
    farCell.x = 11000
    farCell.y = 11000
    world.index.update(farCell)
    samples.length = 0
    await vi.waitFor(
      () => expect(samples.some((s) => s.rows.length > 0 && !s.visible.has(far.id))).toBe(true),
      { timeout: 3500 },
    )
    for (const { rows, visible } of samples) {
      expect(rows.length).toBeLessThanOrEqual(botConfig.maxDebugRows)
      for (const row of rows) {
        expect(visible.has(row.id)).toBe(true)
        expect(Object.keys(row).sort()).toEqual(['activity', 'difficulty', 'id', 'personality'])
      }
    }
    expect(unsubscribed).toHaveLength(0)
    observer.room.send('bot-debug', false)
    const owner = world.players.get(observer.frame!.self.id)!,
      victim = world.players.get(rankings[1]!.id)!
    const attacker = [...owner.cells][0]!,
      prey = [...victim.cells][0]!
    world.setPlayerMass(owner.id, 105)
    owner.protectedUntil = 0
    victim.protectedUntil = 0
    prey.x = attacker.x
    prey.y = attacker.y
    world.index.update(prey)
    await vi.waitFor(() => expect(observer.frame?.botCellsEaten).toBe(1))
    expect(observer.frame!.self.cellsEaten).toBe(1)
    expect(visitor.frame!.botCellsEaten).toBe(0)
    expect(unsubscribed).toHaveLength(0)
    await visitor.leave()
    await vi.waitFor(() => expect(observer.standings).toMatchObject({ connected: 1, bots: 5 }), {
      timeout: 5500,
    })
  } finally {
    await Promise.all(peers.map((p) => p.leave()))
    await game.multiplayer.gracefullyShutdown(false)
  }
}, 16000)

it('keeps Endless human-only with a high population target through arrivals and departures', async () => {
  const world = new Arena(1001, 0)
  const game = createGameServer({
    handleSignals: false,
    arena: { populationTarget: 40, createWorld: () => world },
  })
  const peers: ArenaPeer[] = []
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const addr = game.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('Missing listener')
    const endpoint = 'ws://127.0.0.1:' + addr.port
    const first = await ArenaPeer.join(endpoint, 'One')
    peers.push(first)
    const second = await ArenaPeer.join(endpoint, 'Two', first.room.roomId)
    peers.push(second)
    await vi.waitFor(() => expect(first.standings.connected).toBe(2))
    const tick = world.tick
    await vi.waitFor(
      () => expect(world.tick).toBeGreaterThan(tick + 3 * botConfig.populationIntervalTicks),
      { timeout: 5000 },
    )
    expect(first.standings.bots).toBe(0)
    expect(second.standings.rows.every((r) => !r.bot)).toBe(true)
    expect(world.players.size).toBe(2)
    await second.leave()
    await vi.waitFor(() => expect(first.standings.connected).toBe(1))
    expect(first.standings.bots).toBe(0)
  } finally {
    await Promise.all(peers.map((p) => p.leave()))
    await game.multiplayer.gracefullyShutdown(false)
  }
}, 10000)
