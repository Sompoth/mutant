import { changeBalance } from '../src/progression/ledger.js'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { testDatabase } from './database.js'
import { Identities } from '../src/social/auth.js'
let db: Awaited<ReturnType<typeof testDatabase>>, auth: Identities
const links = new Map<string, string>()
beforeAll(async () => {
  db = await testDatabase()
  auth = new Identities(db.sql, {
    origin: 'https://test.invalid',
    clans: true,
    mail: async (email, kind, url) => {
      links.set(kind + email, url.split('=').at(-1)!)
    },
    google: {
      url: (s) => 'https://test.invalid/?state=' + s,
      exchange: async (code) => ({ sub: code, email: code + '@test.invalid' }),
    },
  })
})
afterAll(async () => db.close())
it('verifies ownership in the original browser, rotates sessions and preserves the whole guest economy', async () => {
  const guest = await db.repo.session(),
    other = await db.repo.session(),
    id = await db.repo.authenticate(guest),
    otherId = await db.repo.authenticate(other)
  await db.sql.begin((tx) =>
    changeBalance(tx, id, 'crystals', 25, 'migration-fixture', 'original-wallet'),
  )
  await db.repo.record({
    id: randomUUID(),
    account: id,
    endedAt: new Date(),
    seconds: 320,
    food: 150,
    humans: 2,
    bots: 1,
    peak: 300,
    rank: 2,
    events: 1,
    species: [],
  })
  const before = await db.repo.profile(id)
  await auth.email('verify', id, guest, 'Pilot@test.invalid')
  const link = links.get('verifypilot@test.invalid')!,
    pw = 'a twelve character password'
  await expect(auth.finish('verify', otherId, other, link, pw)).rejects.toThrow()
  const upgraded = await auth.finish('verify', id, guest, link, pw)
  expect(upgraded.account).toBe(id)
  expect(await db.repo.profile(id)).toEqual({
    ...before,
    seasons: { ...before.seasons, serverTime: expect.any(String) },
  })
  await expect(db.repo.authenticate(guest)).rejects.toThrow()
  await expect(auth.finish('verify', id, upgraded.cookie, link, pw)).rejects.toThrow()
  await expect(auth.login(otherId, other, 'pilot@test.invalid', 'wrong')).rejects.toThrow(
    'incorrect',
  )
  const signed = (await auth.login(otherId, other, 'pilot@test.invalid', pw)).cookie
  expect(await db.repo.authenticate(signed)).toBe(id)
  const same = await auth.email('verify', id, signed, 'pilot@test.invalid')
  expect(same).toEqual(await auth.email('reset', id, signed, 'missing@test.invalid'))
  await auth.email('reset', id, signed, 'pilot@test.invalid')
  const reset = await auth.finish(
    'reset',
    id,
    signed,
    links.get('resetpilot@test.invalid')!,
    'replacement password',
  )
  await expect(db.repo.authenticate(upgraded.cookie)).rejects.toThrow()
  await expect(db.repo.authenticate(signed)).rejects.toThrow()
  await auth.close(id, reset.cookie, 'DELETE')
  await expect(db.repo.authenticate(reset.cookie)).rejects.toThrow()
  expect(await db.sql`select * from identities where account=${id}`).toHaveLength(0)
  expect(await db.sql`select 1 from inventory where account=${id}`).toHaveLength(0)
  await expect(db.repo.buy(id, 'tidal-ink')).rejects.toThrow()
})
it('binds Google PKCE state to one session and refuses conflicting ownership', async () => {
  const a = await db.repo.session(),
    b = await db.repo.session(),
    id = await db.repo.authenticate(a),
    other = await db.repo.authenticate(b)
  const start = async (account: string, s: string, intent: string) =>
    new URL((await auth.startGoogle(account, s, intent)).url).searchParams.get('state')!
  const state = await start(id, a, 'link')
  await expect(auth.finishGoogle(b, state, 'googleplayer')).rejects.toThrow()
  const session = (await auth.finishGoogle(a, state, 'googleplayer')).cookie
  await expect(auth.finishGoogle(a, state, 'googleplayer')).rejects.toThrow()
  await expect(
    auth.finishGoogle(b, await start(other, b, 'link'), 'googleplayer'),
  ).rejects.toThrow()
  expect(
    await db.repo.authenticate(
      (await auth.finishGoogle(b, await start(other, b, 'login'), 'googleplayer')).cookie,
    ),
  ).toBe(id)
  expect(await db.repo.authenticate(session)).toBe(id)
  const guest = await db.repo.session(),
    newId = await db.repo.authenticate(guest)
  expect(
    await db.repo.authenticate(
      (await auth.finishGoogle(guest, await start(newId, guest, 'login'), 'newgoogleplayer'))
        .cookie,
    ),
  ).toBe(newId)
})
