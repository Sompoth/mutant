import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { testDatabase } from './database.js'
import { createGameServer } from '../src/server.js'
import { recordEntitlement } from '../src/progression/entitlements.js'
import { reviewReports } from '../src/social/moderation.js'
it('enforces HTTP session ownership, CSRF, expiry, mail verification, quotas and operator-only moderation', async () => {
  const db = await testDatabase(),
    mail: string[] = []
  const game = createGameServer({
    handleSignals: false,
    progression: db.service,
    socialConfig: {
      origin: 'https://game.invalid',
      clans: false,
      mail: async (_, __, url) => {
        mail.push(url)
      },
    },
  })
  await game.multiplayer.listen(0, '127.0.0.1')
  const addr = game.httpServer.address()
  if (!addr || typeof addr === 'string') throw Error()
  const url = 'http://127.0.0.1:' + addr.port
  const call = (path: string, cookie: string, body?: unknown, extra: Record<string, string> = {}) =>
    fetch(url + path, {
      headers: { cookie, 'content-type': 'application/json', 'x-mutant-request': '1', ...extra },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    })
  try {
    const created = await call('/account/session', '', {}),
      header = created.headers.get('set-cookie')!,
      cookie = header.split(';')[0]!
    expect(header).toContain('HttpOnly')
    expect(header).toContain('SameSite=Lax')
    expect((await call('/social/state', '')).status).toBe(401)
    expect(
      (
        await call(
          '/social/auth/register',
          cookie,
          { email: 'mock@example.test' },
          { 'sec-fetch-site': 'cross-site' },
        )
      ).status,
    ).toBe(403)
    expect(
      (
        await call(
          '/social/auth/register',
          cookie,
          { email: 'mock@example.test' },
          { 'x-mutant-request': '' },
        )
      ).status,
    ).toBe(403)
    expect((await call('/social/auth/register', cookie, { email: 'mock@example.test' })).ok).toBe(
      true,
    )
    const token = mail[0]!.split('=').at(-1)!
    const verified = await call('/social/auth/verify', cookie, {
        token,
        password: 'test only long password',
      }),
      next = verified.headers.get('set-cookie')!.split(';')[0]!
    expect(verified.ok).toBe(true)
    expect((await call('/social/me', cookie)).status).toBe(401)
    expect(await (await call('/social/me', next)).json()).toMatchObject({
      registered: true,
      clans: false,
    })
    const p = {
      username: 'studyone',
      label: 'Pilot One',
      avatar: 'phage',
      visibility: 'public',
      accept_requests: true,
      show_presence: true,
    }
    expect((await call('/social/profile', next, p)).ok).toBe(true)
    const b = (await call('/account/session', '', {})).headers.get('set-cookie')!.split(';')[0]!
    await call('/social/me', b)
    await call('/social/profile', b, { ...p, username: 'studytwo' })
    await call('/social/friend/report', b, { username: 'studyone', reason: 'impersonation' })
    const reports = await reviewReports(db.sql, 'list')
    expect(Array.isArray(reports)).toBe(true)
    const [r] = await db.sql`select id from player_reports`
    await reviewReports(db.sql, 'restrict', r!.id)
    expect((await call('/social/profile', next, p)).status).toBe(403)
    expect((await call('/social/profile?username=studyone', b)).status).toBe(404)
    expect(
      (await call('/social/group/create', b, { kind: 'clan', name: 'Clan', tag: 'CL' })).status,
    ).toBe(404)
    let status = 0
    for (let i = 0; i < 20; i++)
      status = (await call('/social/friend/request', b, { username: 'missing' })).status
    expect(status).toBe(429)
    const owner = await db.repo.authenticate(next.split('=')[1]),
      grant = {
        source: randomUUID(),
        account: owner,
        product: 'pass.sample',
        reason: 'test',
        startsAt: new Date(),
        endsAt: null,
      }
    expect(
      (
        await Promise.all([recordEntitlement(db.sql, grant), recordEntitlement(db.sql, grant)])
      ).sort(),
    ).toEqual([false, true])
    await expect(
      recordEntitlement(db.sql, { ...grant, product: 'other.product' }),
    ).rejects.toThrow()
    await db.sql`update guest_sessions set expires_at=now()-interval '1 day' where account=${owner}`
    expect((await call('/social/me', next)).status).toBe(401)
  } finally {
    await game.multiplayer.gracefullyShutdown(false)
    await db.close()
  }
}, 15000)
