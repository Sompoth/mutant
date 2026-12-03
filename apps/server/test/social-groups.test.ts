import { it, expect } from 'vitest'
import { testDatabase } from './database.js'
import { Profiles } from '../src/social/profiles.js'
import { Friends, PresenceBook } from '../src/social/friends.js'
import { Groups } from '../src/social/groups.js'
it('caps simultaneous party admissions, gates launch, transfers leadership and enforces clan roles', async () => {
  const db = await testDatabase()
  try {
    const presence = new PresenceBook({ where: () => undefined }),
      f = new Friends(db.sql, presence),
      p = new Profiles(db.repo, { origin: 'http://localhost', clans: true }),
      g = new Groups(db.sql, presence, true)
    const players: string[] = []
    for (const name of ['alpha', 'bravo', 'charlie', 'delta', 'echo']) {
      const id = await db.repo.authenticate(await db.repo.session())
      await p.me(id)
      await p.edit(id, {
        username: name,
        label: name,
        avatar: 'phage',
        visibility: 'public',
        show_presence: true,
        accept_requests: true,
      })
      players.push(id)
      presence.touch(id)
      if (name !== 'alpha') {
        await f.action(id, 'request', 'alpha')
        await f.action(players[0]!, 'accept', name)
      }
    }
    const [a, b, c] = players as [string, string, string, string, string]
    const group = await g.mutate(a, 'party', 'create', {})
    for (const username of ['bravo', 'charlie', 'delta', 'echo'])
      await g.mutate(a, 'party', 'invite', { username })
    const results = await Promise.allSettled(
      players.slice(1).map((id) => g.mutate(id, 'party', 'accept', { group })),
    )
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3)
    await expect(g.launch(a, async () => {})).rejects.toThrow()
    const members = await db.sql`select account from group_members where group_id=${group}`
    for (const m of members) await g.mutate(m.account, 'party', 'ready', { ready: true })
    await db.sql`update group_members set ready_until=now()-interval '1 second' where group_id=${group} and account=${a}`
    await expect(g.launch(a, async () => {})).rejects.toThrow('online')
    await g.mutate(a, 'party', 'ready', { ready: true })
    expect(await g.eligible(group, a)).toBe(true)
    let seats = 0
    await g.launch(a, async (_, roster) => {
      seats = roster.length
    })
    expect(seats).toBe(4)
    const clan = await g.mutate(a, 'clan', 'create', { name: 'Tidal Watch', tag: 'TIDE' })
    await g.mutate(b, 'clan', 'apply', { group: clan })
    await g.mutate(a, 'clan', 'approve', { username: 'bravo' })
    await expect(g.mutate(b, 'clan', 'disband', {})).rejects.toThrow()
    await g.mutate(a, 'clan', 'promote', { username: 'bravo' })
    await g.mutate(c, 'clan', 'apply', { group: clan })
    await g.mutate(b, 'clan', 'approve', { username: 'charlie' })
    await g.mutate(a, 'clan', 'transfer', { username: 'bravo' })
    expect((await g.list(c, 'clan'))?.members.find((m) => m.username === 'bravo')?.role).toBe(
      'leader',
    )
    await expect(
      new Groups(db.sql, presence, false).mutate(a, 'clan', 'create', {}),
    ).rejects.toThrow()
  } finally {
    await db.close()
  }
})
