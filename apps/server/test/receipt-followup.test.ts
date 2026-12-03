import { it, expect, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { testDatabase } from './database.js'
it('drains lives arriving during a successful write without waiting for storage failure backoff', async () => {
  const db = await testDatabase()
  let release!: () => void
  const paused = new Promise<void>((r) => {
    release = r
  })
  try {
    await db.service.outbox.flush()
    const owner = await db.repo.authenticate(await db.repo.session())
    const original = db.repo.record.bind(db.repo),
      spy = vi.spyOn(db.repo, 'record').mockImplementationOnce(async (life) => {
        await paused
        await original(life)
      })
    const life = {
      id: randomUUID(),
      account: owner,
      endedAt: new Date(),
      seconds: 5,
      food: 8,
      humans: 0,
      bots: 0,
      peak: 44,
      rank: 1,
      events: 0,
      species: [],
    }
    db.service.outbox.enqueue(life)
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1))
    db.service.outbox.enqueue({ ...life, id: randomUUID() })
    release()
    await vi.waitFor(async () => expect((await db.repo.profile(owner)).stats.lives).toBe(2), {
      timeout: 1800,
    })
  } finally {
    release()
    await db.close()
  }
}, 10000)
