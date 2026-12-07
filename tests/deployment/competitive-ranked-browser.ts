import assert from 'node:assert/strict'
import { chromium, expect as browserExpect, type Page } from '@playwright/test'
import { createGameServer } from '../../apps/server/src/server.js'
import { testDatabase } from '../../apps/server/test/database.js'
import { openArenaSite } from '../browser/arena-site.js'

/** Exercise simultaneous rated rooms using independently verified accounts in a disposable schema. */
const expect = browserExpect.configure({ timeout: 30000 })
const db = await testDatabase()
const mail = new Map<string, string>()
const game = createGameServer({
  handleSignals: false,
  progression: db.service,
  socialConfig: {
    origin: 'http://localhost',
    clans: false,
    mail: async (who, _kind, href) => {
      mail.set(who, href)
    },
  },
  arena: { rankedDuelEnabled: true, maxRooms: 2, capacity: 25 },
})
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
let site: Awaited<ReturnType<typeof openArenaSite>>['site'] | undefined
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
try {
  await game.multiplayer.listen(0, '127.0.0.1')
  const addr = game.httpServer.address()
  assert(addr && typeof addr !== 'string')
  const host = await openArenaSite('http://127.0.0.1:' + addr.port, 'apps/client/dist')
  site = host.site
  browser = await chromium.launch()
  const names = ['Birch', 'Cedar', 'Amber', 'Onyx']
  const contexts = await Promise.all(
    names.map(() => browser!.newContext({ viewport: { width: 900, height: 600 } })),
  )
  const tabs = await Promise.all(contexts.map((c) => c.newPage()))
  const errors: string[] = []
  const accounts: string[] = []
  for (const [i, p] of tabs.entries()) {
    const name = names[i]!,
      email = name.toLowerCase() + '@example.test'
    p.on('pageerror', (e) => errors.push(e.message))
    await p.addInitScript(() =>
      localStorage.setItem('mutant.presentation.v1', JSON.stringify({ quality: 'low' })),
    )
    const post = async (path: string, data: object) => {
      const r = await p.request.post(host.origin + '/arena-net/' + path, {
        data,
        headers: { 'X-Mutant-Request': '1' },
      })
      assert.equal(r.status(), 200, path)
    }
    await post('account/session', {})
    await post('social/auth/register', { email })
    await expect.poll(() => mail.has(email)).toBe(true)
    await post('social/auth/verify', {
      token: new URLSearchParams(new URL(mail.get(email)!).hash.slice(1)).get('verify'),
      password: 'local competitive verification passphrase',
    })
    const me = await p.request.get(host.origin + '/arena-net/social/me')
    assert.equal(me.status(), 200)
    assert.equal((await me.json()).registered, true)
    await post('social/profile', {
      username: name.toLowerCase(),
      label: name,
      avatar: 'protoform',
      visibility: 'public',
      show_presence: false,
      accept_requests: true,
    })
    const cookie = (await p.context().cookies()).find((c) => c.name === 'mutant_guest')
    assert(cookie)
    const account = await db.repo.authenticate(cookie.value)
    await p.goto(host.origin)
    await button(p, 'Ranked Duel').click()
    await expect(button(p, 'Ranked Duel')).toHaveAccessibleDescription(/1000/)
    accounts.push(account)
  }
  await Promise.all(tabs.map((p) => button(p, 'Find Ranked Match').click()))
  await Promise.all(tabs.map((p) => expect(button(p, 'Accept match')).toBeVisible()))
  await Promise.all(tabs.map((p) => button(p, 'Accept match').click()))
  await Promise.all(
    tabs.map((p) => expect(p.getByLabel('Round number')).toHaveText('Round 1 of 3')),
  )
  const groups = new Map<string, number[]>()
  for (const [i, p] of tabs.entries()) {
    const id = await p.getByLabel('Room ID').innerText()
    groups.set(id, [...(groups.get(id) ?? []), i])
  }
  assert.deepEqual(
    [...groups.values()].map((g) => g.length),
    [2, 2],
  )
  const pairs = [...groups.values()]
  const playing = await db.sql`select id from ranked_matches where phase='playing'`
  assert.equal(playing.length, 2)
  await Promise.all(pairs.map(([one]) => button(tabs[one!]!, 'Leave arena').click()))
  await Promise.all(
    pairs.map(([, two]) =>
      expect(tabs[two!]!.getByRole('heading', { name: 'Victory', exact: true })).toBeVisible(),
    ),
  )
  await expect.poll(async () => (await db.sql`select seq from competitive_history`).length).toBe(4)
  const history =
    await db.sql`select m.id,m.phase,m.result_reason,h.account,h.before_rating,h.after_rating,h.reason
    from ranked_matches m join competitive_history h on h.match_id=m.id order by m.id,h.account`
  assert.equal(history.length, 4)
  assert.equal(new Set(history.map((h) => h.account)).size, 4)
  for (const [loser, winner] of pairs) {
    const win = history.find((h) => h.account === accounts[winner!]!)
    const loss = history.find((h) => h.account === accounts[loser!]!)
    assert(win && loss && win.id === loss.id)
    assert.equal(win.phase, 'completed')
    assert.equal(win.result_reason, 'forfeit')
    assert.deepEqual([win.before_rating, win.after_rating, win.reason], [1000, 1020, 'win'])
    assert.deepEqual([loss.before_rating, loss.after_rating, loss.reason], [1000, 980, 'loss'])
  }
  assert.deepEqual(errors, [])
  console.info(
    JSON.stringify({
      independentBrowsers: 4,
      verifiedAccounts: 4,
      simultaneouslyPlayingRooms: playing.length,
      completedForfeits: pairs.length,
      distinctOutcomes: history.length,
      ratingPerWinner: 1020,
      ratingPerLoser: 980,
      pageErrors: errors.length,
    }),
  )
} finally {
  await browser?.close()
  await site?.close()
  await game.multiplayer.gracefullyShutdown(false)
  await game.ranked?.close()
  await db.close()
}
