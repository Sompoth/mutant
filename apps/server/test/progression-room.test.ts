import { MassArena } from './mass-arena.js'
import { expect, it, vi } from 'vitest'
import { idleInput } from '@mutant-io/simulation'
import { testDatabase } from './database.js'
import { ArenaPeer } from './peer.js'
import { createGameServer } from '../src/server.js'

it('keeps a guest life through reconnect, hides equipment during stealth, and saves each death or departure once', async () => {
  const db = await testDatabase(),
    arena = new MassArena(431, 0)
  const game = createGameServer({
    handleSignals: false,
    progression: db.service,
    arena: {
      packCurrency: 'mass',
      createWorld: () => arena,
      populationTarget: 0,
      protectionSeconds: 0,
    },
  })
  await game.multiplayer.listen(0, '127.0.0.1')
  const address = game.httpServer.address()
  if (!address || typeof address === 'string') throw Error('No listener')
  const http = 'http://127.0.0.1:' + address.port,
    ws = 'ws://127.0.0.1:' + address.port
  const peers: ArenaPeer[] = []
  try {
    const key = await db.repo.session(),
      account = await db.repo.authenticate(key)
    const equip = (action: string) =>
      fetch(http + '/account/' + action, {
        method: 'POST',
        headers: {
          cookie: 'mutant_guest=' + key,
          'Content-Type': 'application/json',
          'X-Mutant-Request': '1',
        },
        body: JSON.stringify({ item: 'field-scout' }),
      })
    expect((await equip('equip')).ok).toBe(true)
    let owner = await ArenaPeer.join(ws, 'Same name', undefined, await db.repo.ticket(account, key))
    peers.push(owner)
    const visitor = await ArenaPeer.join(
      ws,
      'Same name',
      owner.room.roomId,
      await db.repo.ticket(account, key),
    )
    peers.push(visitor)
    await vi.waitFor(() => expect(owner.progress).toBe('tracking'))
    const id = owner.frame!.self.id,
      player = arena.players.get(id)!,
      cell = [...player.cells][0]!
    await vi.waitFor(() => expect(visitor.looks.get(id)).toEqual({ badge: 'field-scout' }))
    let repeats = 0
    const off = visitor.room.onMessage('frame', (wire: { appearances?: { id: number }[] }) => {
      if (wire.appearances?.some((a) => a.id === id)) repeats++
    })
    const before = visitor.frames
    expect((await equip('equip')).ok).toBe(true)
    await vi.waitFor(() => expect(visitor.frames).toBeGreaterThan(before + 2))
    expect(repeats).toBe(0)
    off()
    arena.setPlayerMass(id, 620)
    owner.input({ ...idleInput, evolve: 'phantom' })
    await vi.waitFor(() => expect(player.species).toBe('phantom'))
    owner.input({ ...idleInput, ability: true })
    await vi.waitFor(() => expect(visitor.bodies.has(cell.id)).toBe(false))
    expect(visitor.looks.has(id)).toBe(false)
    expect((await equip('unequip')).ok).toBe(true)
    expect((await equip('equip')).ok).toBe(true)
    expect(visitor.frame?.appearances?.some((a) => a.id === id)).toBeFalsy()
    const reconnect = owner.room.reconnectionToken
    await owner.interrupt()
    await vi.waitFor(() => expect(visitor.bodies.has(cell.id)).toBe(true))
    owner = await ArenaPeer.reconnect(ws, reconnect)
    peers.push(owner)
    await vi.waitFor(() => expect(owner.frame?.self.id).toBe(id))
    expect((await db.repo.profile(account)).stats.lives).toBe(0)
    await vi.waitFor(() => expect(visitor.looks.get(id)?.badge).toBe('field-scout'))
    const killer = arena.players.get(visitor.frame!.self.id)!,
      body = [...killer.cells][0]!
    arena.setPlayerMass(killer.id, 2000)
    body.x = cell.x
    body.y = cell.y
    arena.index.update(body)
    await vi.waitFor(() => expect(owner.progress).toBe('saved'))
    expect((await db.repo.profile(account)).stats.lives).toBe(1)
    owner.respawn()
    owner.respawn()
    await vi.waitFor(() => expect(owner.progress).toBe('tracking'))
    await owner.leave()
    await vi.waitFor(async () => expect((await db.repo.profile(account)).stats.lives).toBe(2))
    await visitor.leave()
    await vi.waitFor(async () => {
      const { stats } = await db.repo.profile(account)
      expect(stats.lives).toBe(3)
      expect(stats.humans).toBe(0)
    })
  } finally {
    await Promise.all(peers.map((p) => p.leave()))
    await game.multiplayer.gracefullyShutdown(false)
    await db.close()
  }
}, 15000)
