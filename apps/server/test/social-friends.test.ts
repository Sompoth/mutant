import { it, expect } from 'vitest'
import { testDatabase } from './database.js'
import { Profiles } from '../src/social/profiles.js'
import { Friends, PresenceBook } from '../src/social/friends.js'
it('serializes conflicting requests and enforces consent, blocks and hidden presence', async () => {
  const db = await testDatabase()
  try {
    const f = new Friends(db.sql, new PresenceBook({ where: () => undefined })),
      p = new Profiles(db.repo, { origin: 'http://localhost', clans: false })
    const create = async (name: string) => {
      const id = await db.repo.authenticate(await db.repo.session())
      await p.me(id)
      await p.edit(id, {
        username: name,
        label: name,
        visibility: 'public',
        avatar: 'phage',
        show_presence: false,
        accept_requests: true,
      })
      return id
    }
    const a = await create('oceanpilot'),
      b = await create('marshpilot')
    await Promise.all([f.action(a, 'request', 'marshpilot'), f.action(a, 'request', 'marshpilot')])
    expect((await f.list(b)).incoming).toHaveLength(1)
    await expect(f.action(a, 'accept', 'marshpilot')).rejects.toThrow()
    await f.action(b, 'accept', 'oceanpilot')
    expect((await f.list(a)).friends[0]?.presence).toBe('hidden')
    await f.action(b, 'block', 'oceanpilot')
    expect((await f.list(a)).friends).toEqual([])
    await expect(f.action(a, 'request', 'marshpilot')).rejects.toThrow()
    expect(await p.search(a, 'mar')).toEqual([])
    await f.action(a, 'report', 'marshpilot', 'impersonation')
    await f.action(a, 'report', 'marshpilot', 'impersonation')
    expect(await db.sql`select * from player_reports`).toHaveLength(1)
    await f.action(b, 'unblock', 'oceanpilot')
    await f.action(a, 'request', 'marshpilot')
    await f.action(a, 'cancel', 'marshpilot')
    expect((await f.list(b)).incoming).toHaveLength(0)
    await f.action(b, 'request', 'oceanpilot')
    await f.action(a, 'reject', 'marshpilot')
    expect((await f.list(b)).outgoing).toHaveLength(0)
    await f.action(a, 'request', 'marshpilot')
    await f.action(b, 'accept', 'oceanpilot')
    await f.action(a, 'remove', 'marshpilot')
    expect((await f.list(b)).friends).toHaveLength(0)
  } finally {
    await db.close()
  }
})
