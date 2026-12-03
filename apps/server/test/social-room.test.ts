import { expect, it, vi } from 'vitest'
import { Client } from 'colyseus.js'
import { ARENA_PROTOCOL, PRIVATE_ARENA, defaultPrivateSettings } from '@mutant-io/shared'
import { Arena } from '@mutant-io/simulation'
import { testDatabase } from './database.js'
import { createGameServer } from '../src/server.js'
import { ArenaPeer } from './peer.js'
it('binds private party capacity, observer access, bans and private histories to authoritative seats', async () => {
  let active: Arena
  const db = await testDatabase(),
    game = createGameServer({
      handleSignals: false,
      progression: db.service,
      arena: {
        createWorld: () => (active = new Arena(521, 0)),
        populationTarget: 0,
        graceSeconds: 0.1,
      },
    })
  await game.multiplayer.listen(0, '127.0.0.1')
  const addr = game.httpServer.address()
  if (!addr || typeof addr === 'string') throw Error()
  const url = 'http://127.0.0.1:' + addr.port,
    sdk = new Client(url),
    s = game.social!,
    peers: ArenaPeer[] = []
  const join = { v: ARENA_PROTOCOL, nickname: 'Field visitor' }
  const post = (path: string, data: unknown) =>
    fetch(url + '/lobby/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    }).then((r) => r.json())
  try {
    const make = async (name: string) => {
      const raw = await db.repo.session(),
        id = await db.repo.authenticate(raw)
      await s.profiles.me(id)
      await s.profiles.edit(id, {
        username: name,
        label: name,
        visibility: 'public',
        avatar: 'phage',
        accept_requests: true,
        show_presence: true,
      })
      s.presence.touch(id)
      return { id, cred: () => db.repo.ticket(id, raw) }
    }
    const a = await make('tidalone'),
      b = await make('tidaltwo'),
      c = await make('tidalthree')
    await s.friends.action(a.id, 'request', 'tidaltwo')
    await s.friends.action(b.id, 'accept', 'tidalone')
    const group = await s.groups.mutate(a.id, 'party', 'create', {})
    await s.groups.mutate(a.id, 'party', 'invite', { username: 'tidaltwo' })
    await s.groups.mutate(b.id, 'party', 'accept', { group })
    for (const p of [a, b]) await s.groups.mutate(p.id, 'party', 'ready', { ready: true })
    await s.groups.launch(a.id, (id, accounts) => s.lobby.reserveParty(id, accounts, a.id))
    const entry = s.lobby.partyEntry(group, b.id)!,
      host = s.lobby.partyEntry(group, a.id)!
    expect(s.lobby.partyEntry(group, c.id)).toBeNull()
    const aPeer = new ArenaPeer(
      await sdk.joinById(host.id, { ...join, credential: await a.cred(), ticket: host.ticket }),
    )
    peers.push(aPeer)
    await expect(
      sdk.joinById(entry.id, { ...join, credential: await c.cred(), ticket: entry.ticket }),
    ).rejects.toThrow()
    const bPeer = new ArenaPeer(
      await sdk.joinById(entry.id, { ...join, credential: await b.cred(), ticket: entry.ticket }),
    )
    peers.push(bPeer)
    await vi.waitFor(() => expect(aPeer.privateInfo?.host).toBe(true))
    expect(
      (await post('invite/' + aPeer.privateInfo!.code, { password: '' })).ticket,
    ).toBeUndefined()
    await aPeer.leave()
    await bPeer.leave()
    const made = await post('rooms', {
      ...defaultPrivateSettings,
      spectators: true,
      password: 'fern',
      bots: false,
    })
    const owner = new ArenaPeer(
      await sdk.create(PRIVATE_ARENA, { ...join, ticket: made.ticket, credential: await a.cred() }),
    )
    peers.push(owner)
    await vi.waitFor(() => expect(owner.privateInfo?.host).toBe(true))
    const code = owner.privateInfo!.code
    expect(() => s.lobby.watch(c.id, code, 'wrong')).toThrow()
    const original = s.lobby.watch(c.id, code, 'fern')
    const { viewId } = s.lobby.watch(c.id, code, 'fern')
    s.lobby.unwatch(c.id, original.viewId)
    expect(s.lobby.watchView(c.id, NaN, NaN, owner.frame!.self.id, viewId).roster).toHaveLength(1)
    const hidden = active!.players.get(owner.frame!.self.id)!
    hidden.species = 'phantom'
    hidden.abilityUntil = active!.tick + 60
    const masked = s.lobby.watchView(c.id, 0, 0, hidden.id, viewId)
    expect(masked.roster).toEqual([])
    expect(masked.cells).toEqual([])
    expect(masked.x).toBe(0)
    hidden.abilityUntil = 0
    expect(() => s.lobby.joinFriend(b.id, a.id)).toThrow()
    s.lobby.inviteFriend(a.id, b.id)
    const friend = s.lobby.joinFriend(b.id, a.id)
    const visitor = new ArenaPeer(
      await sdk.joinById(friend.id, { ...join, ticket: friend.ticket, credential: await b.cred() }),
    )
    peers.push(visitor)
    await vi.waitFor(() => expect(visitor.frame).toBeDefined())
    visitor.room.send('room-control', { action: 'kick', id: owner.frame!.self.id })
    owner.room.send('room-control', { action: 'ban', id: visitor.frame!.self.id })
    await vi.waitFor(() => expect(visitor.room.connection.isOpen).toBe(false))
    expect(() => s.lobby.watch(b.id, code, 'fern')).toThrow()
    expect(owner.room.connection.isOpen).toBe(true)
    await owner.leave()
    await vi.waitFor(async () =>
      expect((await s.profiles.history(b.id, 'private', null)).rows).toHaveLength(2),
    )
    expect((await db.repo.profile(b.id)).stats.lives).toBe(0)
    expect(await db.sql`select * from currency_ledger`).toHaveLength(0)
  } finally {
    await Promise.all(peers.map((p) => p.leave()))
    await game.multiplayer.gracefullyShutdown(false)
    await db.close()
  }
}, 20000)
