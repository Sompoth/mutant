import { expect, it, vi } from 'vitest'
import { Arena } from '@mutant-io/simulation'
import { growthRules } from '@mutant-io/game-config'
import { testDatabase } from './database.js'
import { createGameServer } from '../src/server.js'
import { ArenaPeer } from './peer.js'

it('shows a clan mark to visible observers from admission and updates it live', async () => {
  const db = await testDatabase()
  const world = new Arena(263, 0)
  const game = createGameServer({
    handleSignals: false,
    progression: db.service,
    socialConfig: { origin: 'https://test.invalid', clans: true },
    arena: { populationTarget: 0, protectionSeconds: 0, createWorld: () => world },
  })
  const peers: ArenaPeer[] = []
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const addr = game.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error()
    const origin = 'http://127.0.0.1:' + addr.port
    const post = (cookie: string, path: string, body: unknown) =>
      fetch(origin + '/social/' + path, {
        method: 'POST',
        headers: {
          Cookie: 'mutant_guest=' + cookie,
          'Content-Type': 'application/json',
          'X-Mutant-Request': '1',
        },
        body: JSON.stringify(body),
      })
    const leader = await db.repo.session(),
      leaderId = await db.repo.authenticate(leader)
    await game.social!.profiles.me(leaderId)
    await game.social!.profiles.edit(leaderId, {
      username: 'reefleader',
      label: 'Reef',
      avatar: 'phage',
      visibility: 'public',
      show_presence: true,
      accept_requests: true,
    })
    expect((await post(leader, 'group/create', { kind: 'clan' })).status).toBe(200)
    const owner = await ArenaPeer.join(
      origin,
      'Reef',
      undefined,
      await db.repo.ticket(leaderId, leader),
    )
    peers.push(owner)
    const guest = await db.repo.session()
    const observer = await ArenaPeer.join(
      origin,
      'Watcher',
      owner.room.roomId,
      await db.repo.ticket(await db.repo.authenticate(guest), guest),
    )
    peers.push(observer)
    await vi.waitFor(() => expect(owner.frame && observer.frame).toBeTruthy())
    const place = (peer: ArenaPeer, x: number) => {
      const cell = [...world.players.get(peer.frame!.self.id)!.cells][0]!
      cell.x = x
      cell.y = 3000
      world.index.update(cell)
    }
    place(owner, 3000)
    place(observer, 3300)
    const id = owner.frame!.self.id
    // The Endless boost of a new account: base starting mass and cell limit, sent to the owner.
    expect(world.players.get(id)!.cellMassLimit).toBe(growthRules.baseCellMassLimit)
    expect(owner.frame!.self.cellMassLimit).toBe(growthRules.baseCellMassLimit)
    await vi.waitFor(() => expect(observer.clans.get(id)?.name).toMatch(/^Team \d+$/))
    const number = observer.clans.get(id)!.number
    expect(observer.clans.get(observer.frame!.self.id)).toBeUndefined()
    expect((await post(leader, 'group/rename', { kind: 'clan', name: 'Reef Watch' })).status).toBe(
      200,
    )
    await vi.waitFor(() => expect(observer.clans.get(id)).toEqual({ number, name: 'Reef Watch' }))
    expect((await post(leader, 'group/disband', { kind: 'clan' })).status).toBe(200)
    await vi.waitFor(() => expect(observer.clans.get(id)).toBeUndefined())
    expect(observer.looks.has(id)).toBe(true)
    // Unknown or banned uploads are not served.
    const missing = await fetch(origin + '/social/clan-logo/' + crypto.randomUUID())
    expect(missing.status).toBe(404)
  } finally {
    await Promise.all(peers.map((p) => p.leave()))
    await game.multiplayer.gracefullyShutdown(false)
    await db.close()
  }
}, 20000)
