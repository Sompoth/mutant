import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { testDatabase } from './database.js'
import { createGameServer } from '../src/server.js'
import { ensurePlayer } from '../src/social/profiles.js'
import { seasonAt } from '../src/progression/season-calendar.js'
import { Standings } from '../src/ranked/standings.js'
import type { LifeReceipt } from '../src/progression/contracts.js'

function life(account: string, peak: number): LifeReceipt {
  const at = new Date()
  return {
    id: randomUUID(),
    account,
    mode: 'public',
    endedAt: at,
    startedAtMs: at.getTime() - 60_000,
    seconds: 60,
    activeSeconds: 60,
    food: 40,
    humans: 0,
    bots: 0,
    rank: 1,
    peak,
    events: 0,
    objectives: 0,
    species: [],
  }
}

it('ranks public players by season XP and today’s peak, and always places the viewer', async () => {
  const db = await testDatabase()
  try {
    const player = async (label: string, visibility: string, peak: number, xp: number) => {
      const account = await db.repo.authenticate(await db.repo.session())
      await ensurePlayer(db.sql, account)
      await db.sql`update social_players set label=${label}, visibility=${visibility} where account=${account}`
      await db.repo.record(life(account, peak))
      await db.sql`update player_seasons set xp=${xp} where account=${account}`
      return account
    }
    const hidden = await player('Hidden Giant', 'private', 900, 5000)
    const alpha = await player('Alpha', 'public', 600, 3000)
    const viewer = await player('Viewer', 'private', 400, 1000)
    const beta = await player('Beta', 'public', 200, 2000)
    const newcomer = await db.repo.authenticate(await db.repo.session())
    await ensurePlayer(db.sql, newcomer)

    const today = await db.repo.standings.board(viewer, 'today', 10)
    expect(today.period).toBe(new Date().toISOString().slice(0, 10))
    // Private profiles keep their place without their name. The viewer sees their own name.
    expect(today.rows).toEqual([
      { place: 1, name: 'Private player', username: null, value: 900, you: false },
      { place: 2, name: 'Alpha', username: null, value: 600, you: false },
      { place: 3, name: 'Viewer', username: null, value: 400, you: true },
      { place: 4, name: 'Beta', username: null, value: 200, you: false },
    ])
    expect(today.you).toEqual({ place: 3, value: 400 })
    expect((await db.repo.standings.board(alpha, 'today', 10)).rows[2]).toMatchObject({
      name: 'Private player',
      you: false,
    })
    expect((await db.repo.standings.board(newcomer, 'today', 10)).you).toBeNull()
    expect((await db.repo.standings.board(viewer, 'today', 1)).rows).toHaveLength(1)
    expect(await db.repo.standings.board(null, 'today', 10)).toMatchObject({
      rows: [
        { name: 'Private player' },
        { name: 'Alpha' },
        { name: 'Private player' },
        { name: 'Beta' },
      ],
      you: null,
    })

    const season = await db.repo.standings.board(alpha, 'season', 10)
    expect(season.period).toBe((await seasonAt(db.sql, new Date()))!.name)
    expect(season.rows.map((r) => [r.place, r.name, r.value, r.you])).toEqual([
      [1, 'Private player', 5000, false],
      [2, 'Alpha', 3000, true],
      [3, 'Beta', 2000, false],
      [4, 'Private player', 1000, false],
    ])
    expect(season.you).toEqual({ place: 2, value: 3000 })

    // A block hides the other player. Restricted and closed profiles leave the board.
    await db.sql`insert into blocks(actor,target) values(${viewer},${alpha})`
    expect((await db.repo.standings.board(viewer, 'today', 10)).rows.map((r) => r.name)).toEqual([
      'Private player',
      'Viewer',
      'Beta',
    ])
    await db.sql`update social_players set restricted=true where account=${beta}`
    const fresh = new Standings(db.sql)
    expect((await fresh.board(newcomer, 'season', 10)).rows.map((r) => r.value)).toEqual([
      5000, 3000, 1000,
    ])
    await db.sql`update profiles set closed_at=now() where id=${hidden}`
    expect((await new Standings(db.sql).board(null, 'today', 10)).rows.map((r) => r.value)).toEqual(
      [600, 400],
    )
  } finally {
    await db.close()
  }
})

it('serves standings over HTTP to a guest session and validates the request', async () => {
  const db = await testDatabase()
  const game = createGameServer({
    handleSignals: false,
    progression: db.service,
    socialConfig: { origin: 'https://game.invalid', clans: false, mail: async () => {} },
  })
  await game.multiplayer.listen(0, '127.0.0.1')
  const addr = game.httpServer.address()
  if (!addr || typeof addr === 'string') throw Error()
  const url = 'http://127.0.0.1:' + addr.port
  const headers = { 'content-type': 'application/json', 'x-mutant-request': '1' }
  try {
    const created = await fetch(url + '/account/session', {
      method: 'POST',
      headers,
      body: '{}',
    })
    const cookie = created.headers.get('set-cookie')!.split(';')[0]!
    const get = (query: string) =>
      fetch(url + '/social/standings' + query, { headers: { ...headers, cookie } })
    const ok = await get('?board=season&limit=5')
    expect(ok.status).toBe(200)
    expect(await ok.json()).toMatchObject({ board: 'season', rows: [], you: null })
    for (const query of ['', '?board=all', '?board=today&limit=0', '?board=today&limit=51'])
      expect((await get(query)).status).toBe(400)
    // A first visit has no session yet, and still sees the board.
    const anonymous = await fetch(url + '/social/standings?board=today', { headers })
    expect(anonymous.status).toBe(200)
    expect(await anonymous.json()).toMatchObject({ board: 'today', rows: [], you: null })
  } finally {
    await game.multiplayer.gracefullyShutdown(false)
    await db.close()
  }
})
