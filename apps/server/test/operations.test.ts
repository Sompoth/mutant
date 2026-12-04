import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { playtestMask } from '@mutant-io/shared'
import { Arena } from '@mutant-io/simulation'
import { ArenaPeer } from './peer.js'
import { testDatabase } from './database.js'
import { Operations } from '../src/operations.js'
import { createGameServer } from '../src/server.js'

const db = await testDatabase()
const ops = new Operations(db.sql, () => db.repo.ready())
const game = createGameServer({
  handleSignals: false,
  operations: ops,
  progression: db.service,
  arena: {
    maxRooms: 1,
    capacity: 2,
    populationTarget: 0,
    createWorld: () => new Arena(1, 0, 'off'),
  },
})
let url = ''
beforeAll(async () => {
  await game.multiplayer.listen(0, '127.0.0.1')
  const address = game.httpServer.address()
  if (!address || typeof address === 'string') throw Error('Missing listener')
  url = 'http://127.0.0.1:' + address.port
})
afterAll(async () => {
  await game.multiplayer.gracefullyShutdown(false)
  await db.close()
})
const post = (data: unknown, extra: Record<string, string> = {}) =>
  fetch(url + '/playtest', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-mutant-request': '1', ...extra },
    body: JSON.stringify(data),
  })
it('reports database readiness and stores deduplicated, cohort-separated visits', async () => {
  expect((await fetch(url + '/ready')).status).toBe(200)
  const first = { id: randomUUID(), cohort: 'internal', seconds: 8, seen: playtestMask('landing') }
  expect((await post({ ...first, nick: 'unused' })).status).toBe(400)
  expect((await post({ ...first, id: randomUUID() }, { DNT: '1' })).status).toBe(204)
  expect((await post({ ...first, id: randomUUID() }, { 'Sec-GPC': '1' })).status).toBe(204)
  expect((await post(first)).status).toBe(204)
  await post({ ...first, seen: first.seen | playtestMask('join'), seconds: 20 })
  await post(first)
  await post({ ...first, cohort: 'public' })
  const metrics = await (await fetch(url + '/ops/metrics')).json()
  expect(metrics.playtest30Days.internal).toMatchObject({
    sessions: 1,
    visibleSeconds: 20,
    events: { join: 1, landing: 1 },
  })
  expect(metrics.playtest30Days.public.sessions).toBe(0)
})
it('caps concurrent room allocations and releases capacity on disposal', async () => {
  const first = await ArenaPeer.join(url, 'One')
  const second = await ArenaPeer.join(url, 'Two', first.room.roomId)
  try {
    await expect(ArenaPeer.join(url, 'Third')).rejects.toThrow(/busy/)
    const metrics = await (await fetch(url + '/ops/metrics')).json()
    expect(metrics).toMatchObject({ rooms: 1, connectedHumans: 2, livingBots: 0 })
  } finally {
    await Promise.all([first.leave(), second.leave()])
  }
  await expect.poll(async () => (await (await fetch(url + '/ops/metrics')).json()).rooms).toBe(0)
  const next = await ArenaPeer.join(url, 'Next')
  await next.leave()
})

it('publishes measured event-loop delay only after a sampling window', async () => {
  await expect
    .poll(
      async () => {
        const values = await (await fetch(url + '/ops/metrics')).json()
        return values.eventLoop
      },
      { timeout: 9000 },
    )
    .toMatchObject({
      samples: expect.any(Number),
      p95Ms: expect.any(Number),
      maxMs: expect.any(Number),
    })
}, 10000)
