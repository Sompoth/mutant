import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { testDatabase } from './database.js'
import { Profiles } from '../src/social/profiles.js'
it('keeps practice rewards isolated, paginates receipts and applies profile privacy', async () => {
  const db = await testDatabase()
  try {
    const profiles = new Profiles(db.repo, { origin: 'http://localhost', clans: false })
    const a = await db.repo.authenticate(await db.repo.session()),
      b = await db.repo.authenticate(await db.repo.session())
    await profiles.me(a)
    const info = {
      username: 'specimen',
      label: 'Field Pilot',
      avatar: 'phage',
      visibility: 'private',
      show_presence: true,
      accept_requests: true,
    }
    await profiles.edit(a, info)
    await expect(profiles.profile(b, 'specimen')).rejects.toThrow()
    await profiles.edit(a, { ...info, visibility: 'public' })
    const life = {
      id: randomUUID(),
      account: a,
      endedAt: new Date(),
      seconds: 10,
      food: 40,
      humans: 2,
      bots: 3,
      peak: 100,
      rank: 2,
      events: 0,
      species: ['predator' as const],
      abilities: { 'Rapid Dash': 2 },
      cause: 'absorbed' as const,
    }
    await db.repo.record(life)
    const privateLife = { ...life, id: randomUUID(), mode: 'private' as const }
    await Promise.all([db.repo.record(privateLife), db.repo.record(privateLife)])
    const one = await profiles.history(a, null, null, 1),
      two = await profiles.history(a, null, one.next, 1)
    expect(two.rows[0]!.id).not.toBe(one.rows[0]!.id)
    expect(two.next).toBeNull()
    expect((await profiles.history(a, 'private', null)).rows[0]).toMatchObject({ xp: 0, coins: 0 })
    expect((await profiles.profile(b, 'specimen')).stats.lives).toBe(1)
    expect((await profiles.profile(b, 'specimen')).favorite).toBe('predator')
    await expect(profiles.edit(a, { ...info, label: 'Ｍoderator' })).rejects.toThrow()
  } finally {
    await db.close()
  }
})
