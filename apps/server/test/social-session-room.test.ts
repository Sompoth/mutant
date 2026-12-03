import { expect, it, vi } from 'vitest'
import { digest } from '../src/progression/tokens.js'
import { Arena } from '@mutant-io/simulation'
import { testDatabase } from './database.js'
import { createGameServer } from '../src/server.js'
import { ArenaPeer } from './peer.js'
it('signing out on one device preserves the other authenticated device’s live seat', async () => {
  const db = await testDatabase()
  let token = ''
  const game = createGameServer({
    handleSignals: false,
    progression: db.service,
    socialConfig: {
      origin: 'https://test.invalid',
      clans: false,
      mail: async (_to, _kind, url) => {
        token = url.split('=').at(-1)!
      },
    },
    arena: { populationTarget: 0, createWorld: () => new Arena(255, 0) },
  })
  const peers: ArenaPeer[] = []
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const addr = game.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error()
    const origin = 'http://127.0.0.1:' + addr.port,
      auth = game.social!.identity,
      guest = await db.repo.session(),
      id = await db.repo.authenticate(guest)
    const a = await ArenaPeer.join(origin, 'One', undefined, await db.repo.ticket(id, guest))
    peers.push(a)
    await vi.waitFor(() => expect(a.progress).toBe('tracking'))
    await auth.email('verify', id, guest, 'devices@example.test')
    const verified = await fetch(origin + '/social/auth/verify', {
      method: 'POST',
      headers: {
        Cookie: 'mutant_guest=' + guest,
        'Content-Type': 'application/json',
        'X-Mutant-Request': '1',
      },
      body: JSON.stringify({ token, password: 'two device fixture' }),
    })
    expect(verified.ok).toBe(true)
    const deviceA = verified.headers.get('set-cookie')!.split(';')[0]!.split('=')[1]!
    expect((await db.repo.profile(id)).stats.lives).toBe(0)
    const other = await db.repo.session(),
      deviceB = (
        await auth.login(
          await db.repo.authenticate(other),
          other,
          'devices@example.test',
          'two device fixture',
        )
      ).cookie
    const b = await ArenaPeer.join(origin, 'Two', a.room.roomId, await db.repo.ticket(id, deviceB))
    peers.push(b)
    await vi.waitFor(() => expect([a.progress, b.progress]).toEqual(['tracking', 'tracking']))
    const signedOut = await fetch(origin + '/account/logout', {
      method: 'POST',
      headers: {
        Cookie: 'mutant_guest=' + deviceA,
        'Content-Type': 'application/json',
        'X-Mutant-Request': '1',
      },
      body: '{}',
    })
    expect(signedOut.ok).toBe(true)
    await vi.waitFor(() => expect(a.progress).toBe('unavailable'))
    expect(b.progress).toBe('tracking')
    expect(await db.repo.authenticate(deviceB)).toBe(id)
    await expect(db.repo.authenticate(deviceA)).rejects.toThrow()
    const thirdGuest = await db.repo.session(),
      short = (
        await auth.login(
          await db.repo.authenticate(thirdGuest),
          thirdGuest,
          'devices@example.test',
          'two device fixture',
        )
      ).cookie
    await db.sql`update guest_sessions set expires_at=now()+interval '3 seconds' where digest=${digest(short)}`
    const c = await ArenaPeer.join(
      origin,
      'Expiring',
      a.room.roomId,
      await db.repo.ticket(id, short),
    )
    peers.push(c)
    await vi.waitFor(() => expect(c.progress).toBe('tracking'))
    await vi.waitFor(() => expect(c.progress).toBe('unavailable'), { timeout: 6500 })
    expect(b.progress).toBe('tracking')
  } finally {
    await Promise.all(peers.map((p) => p.leave()))
    await game.multiplayer.gracefullyShutdown(false)
    await db.close()
  }
}, 22000)
