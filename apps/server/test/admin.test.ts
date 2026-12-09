import { expect, it } from 'vitest'
import { testDatabase } from './database.js'
import { createGameServer } from '../src/server.js'
import { AdminHttp } from '../src/admin/http.js'
import { PaymentStore } from '../src/payments/orders.js'
import { png } from './logo-png.js'

it('lets only verified admins use the portal, records every change and survives restart', async () => {
  const db = await testDatabase(),
    mail: string[] = [],
    // Payment owners by account ID. The boss is added once registered.
    owners = new Set<string>()
  // A store with no provider calls is enough to exercise the checkout switch.
  const store = new PaymentStore(
    db.sql,
    { name: 'stripe', mode: 'sandbox' } as never,
    new Map(),
    'https://game.invalid',
  )
  const game = createGameServer({
    handleSignals: false,
    progression: db.service,
    payments: store,
    adminEmails: new Set(['boss@example.test']),
    paymentOwners: owners,
    analyticsOwners: new Set(),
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
  const json = async (r: Response) => {
    expect(r.status, await r.clone().text()).toBe(200)
    return r.json()
  }
  // A verified email account, signed in through the ordinary flow.
  const register = async (email: string) => {
    const guest = (await call('/account/session', '', {})).headers.get('set-cookie')!.split(';')[0]!
    await call('/social/auth/register', guest, { email })
    const verified = await call('/social/auth/verify', guest, {
      token: mail.at(-1)!.split('=').at(-1),
      password: 'test only long password',
    })
    return verified.headers.get('set-cookie')!.split(';')[0]!
  }
  try {
    const guest = (await call('/account/session', '', {})).headers.get('set-cookie')!.split(';')[0]!
    const player = await register('player@example.test')
    const boss = await register('boss@example.test')
    const playerId = await db.repo.authenticate(player.split('=')[1])
    const bossId = await db.repo.authenticate(boss.split('=')[1])

    // Guests, players and missing sessions all see the same 404.
    for (const cookie of ['', guest, player]) {
      expect(await json(await call('/admin/me', cookie))).toMatchObject({
        admin: false,
        configured: true,
      })
      expect((await call('/admin/players?q=', cookie)).status).toBe(404)
      expect((await call('/admin/player/adjust', cookie, { account: playerId })).status).toBe(404)
    }
    expect(await json(await call('/admin/me', boss))).toEqual({
      admin: true,
      email: 'boss@example.test',
      configured: true,
      paymentOwner: false,
    })
    // Changes need the portal's request header and a same-site request.
    const adjust = {
      account: playerId,
      currency: 'coins',
      amount: 50,
      reason: 'Support ticket 7',
    }
    expect(
      (await call('/admin/player/adjust', boss, adjust, { 'x-mutant-request': '' })).status,
    ).toBe(403)
    expect(
      (await call('/admin/player/adjust', boss, adjust, { 'sec-fetch-site': 'cross-site' })).status,
    ).toBe(403)

    const found = await json(await call('/admin/players?q=player%40example', boss))
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ account: playerId, email: 'player@example.test' })
    const before = (await json(await call('/admin/player?id=' + playerId, boss))).coins
    await json(await call('/admin/player/adjust', boss, adjust))
    const detail = await json(await call('/admin/player?id=' + playerId, boss))
    expect(detail.coins).toBe(before + 50)
    expect(detail.adjustments[0]).toMatchObject({ amount: 50, reason: 'Support ticket 7' })
    expect(
      (await call('/admin/player/adjust', boss, { ...adjust, amount: -1_000_000 })).status,
    ).toBe(400)
    // Stage 11.6: no unrestricted grants. Coins are capped; crystals are bought with money, so
    // only a payment owner changes them, and a credit must name a support case of the account.
    expect((await call('/admin/player/adjust', boss, { ...adjust, amount: 10_001 })).status).toBe(
      400,
    )
    const crystals = { ...adjust, currency: 'crystals' }
    expect((await call('/admin/player/adjust', boss, crystals)).status).toBe(403)
    // Payment records are hidden from admins who are not payment owners.
    for (const path of ['/admin/payments', '/admin/orders', '/admin/finance/dashboard'])
      expect((await call(path, boss)).status).toBe(404)
    owners.add(bossId)
    expect((await json(await call('/admin/me', boss))).paymentOwner).toBe(true)
    expect((await call('/admin/player/adjust', boss, crystals)).status).toBe(400)

    await json(await call('/admin/player/restrict', boss, { account: playerId, reason: 'Spam' }))
    expect(
      (await db.sql`select restricted from social_players where account=${playerId}`)[0]!
        .restricted,
    ).toBe(true)
    await json(
      await call('/admin/player/unrestrict', boss, { account: playerId, reason: 'Appeal' }),
    )
    expect(
      (await db.sql`select restricted from social_players where account=${playerId}`)[0]!
        .restricted,
    ).toBe(false)

    // Catalog logo art: uploaded with a name and price, repriced and retired, every change audited.
    const art = await json(
      await call('/admin/clan-logo-art/add', boss, {
        label: 'Phoenix',
        price: 90,
        image: png().toString('base64'),
      }),
    )
    expect(art).toMatchObject({ label: 'Phoenix', price: 90, enabled: true })
    expect(
      (await call('/admin/clan-logo-art/add', boss, { label: 'Bad', price: 90, image: 'x' }))
        .status,
    ).toBe(400)
    await json(await call('/admin/clan-logo-art/edit', boss, { id: art.id, price: 120 }))
    await json(await call('/admin/clan-logo-art/edit', boss, { id: art.id, enabled: false }))
    expect(await json(await call('/admin/clan-logo-art', boss))).toEqual([
      expect.objectContaining({ id: art.id, price: 120, enabled: false, sold: 0 }),
    ])

    // Admins added in the portal gain access at once and lose it on removal.
    await json(await call('/admin/admins/add', boss, { email: 'Helper@Example.test' }))
    const helper = await register('helper@example.test')
    expect((await json(await call('/admin/me', helper))).admin).toBe(true)
    expect(await json(await call('/admin/admins', helper))).toEqual([
      { email: 'boss@example.test', locked: true, addedAt: null },
      expect.objectContaining({ email: 'helper@example.test', locked: false }),
    ])
    expect(
      (await call('/admin/admins/remove', helper, { email: 'boss@example.test' })).status,
    ).toBe(409)
    await json(await call('/admin/admins/remove', boss, { email: 'helper@example.test' }))
    expect((await json(await call('/admin/me', helper))).admin).toBe(false)

    // Admins see owner analytics without being listed as analytics owners.
    expect(await json(await call('/analytics/owner', boss))).toEqual({
      owner: true,
      configured: true,
    })
    expect((await json(await call('/analytics/owner', player))).owner).toBe(false)

    // The checkout pause is saved and restored after a restart.
    expect((await json(await call('/admin/payments', boss))).checkoutEnabled).toBe(true)
    await json(await call('/admin/payments/checkout', boss, { enabled: false }))
    expect(store.checkoutEnabled).toBe(false)
    const restarted = new PaymentStore(
      db.sql,
      { name: 'stripe', mode: 'sandbox' } as never,
      new Map(),
      'https://game.invalid',
    )
    await new AdminHttp(db.repo, new Set(), restarted, () => ({
      rooms: 0,
      connectedHumans: 0,
      livingBots: 0,
    })).restoreSettings()
    expect(restarted.checkoutEnabled).toBe(false)

    const template = await json(
      await call('/admin/template?kind=season&id=season-9&start=2027-03-01T00:00:00Z', boss),
    )
    expect(template).toMatchObject({ id: 'season-9', startsAt: '2027-03-01T00:00:00.000Z' })
    const live = await json(await call('/admin/live', boss))
    expect(live.seasons.length).toBeGreaterThan(0)
    expect(live.occupancy).toEqual({ rooms: 0, connectedHumans: 0, livingBots: 0 })

    const audit = await json(await call('/admin/audit', boss))
    expect(audit.map((a: { action: string }) => a.action)).toEqual([
      'payments.checkout-pause',
      'admin.remove',
      'admin.add',
      'clan-logo-art.edit',
      'clan-logo-art.edit',
      'clan-logo-art.add',
      'player.unrestrict',
      'player.restrict',
      'player.adjust',
    ])
    expect(audit.every((a: { actorEmail: string }) => a.actorEmail === 'boss@example.test')).toBe(
      true,
    )
    await expect(db.sql`delete from admin_audit`).rejects.toThrow()
  } finally {
    await game.multiplayer.gracefullyShutdown(false)
    await db.close()
  }
})
