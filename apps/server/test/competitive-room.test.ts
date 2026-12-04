import { rankedPlayer, propose, queuePlayer } from './ranked-fixture.js'
import { Client } from 'colyseus.js'
import { expect, it, vi } from 'vitest'
import { gameModes, progressionRules, type CompetitiveMode } from '@mutant-io/game-config'
import {
  ARENA_PROTOCOL,
  MATCH_PROTOCOL,
  matchRoomName,
  type DirectoryView,
  type MatchPhase,
  type MatchResult,
} from '@mutant-io/shared'
import { Arena, groupCenter, idleInput } from '@mutant-io/simulation'
import { createGameServer } from '../src/server.js'
import { ArenaPeer } from './peer.js'
import { testDatabase } from './database.js'

it('isolates two real duel seats, preserves reconnect and publishes one authoritative result before disposal', async () => {
  const db = await testDatabase(),
    worlds = new Map<string, Arena>()
  const results: Readonly<MatchResult>[] = []
  const server = createGameServer({
    handleSignals: false,
    progression: db.service,
    arena: {
      onMatchResult: (r) => {
        results.push(r)
      },
      previewModes: ['ranked-duel'],
      protectionSeconds: 0,
      populationTarget: 0,
      graceSeconds: 2,
      createWorld: (mode) => {
        const world = new Arena(901, 0, mode.events, mode)
        worlds.set(mode.name, world)
        return world
      },
    },
  })
  const peers: ArenaPeer[] = []
  await server.multiplayer.listen(0, '127.0.0.1')
  try {
    const addr = server.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('No test listener')
    const http = 'http://127.0.0.1:' + addr.port,
      endpoint = 'ws://127.0.0.1:' + addr.port
    const sdk = new Client(endpoint),
      key = await db.repo.session(),
      account = await db.repo.authenticate(key)
    const appearance = await db.repo.equip(account, progressionRules.starter, false)
    const before = await db.repo.profile(account)
    const mode: CompetitiveMode = 'ranked-duel',
      options = { v: ARENA_PROTOCOL, mode, matchVersion: MATCH_PROTOCOL }
    const admit = async (name: string, credential?: string) => {
      const peer = new ArenaPeer(
        await sdk.joinOrCreate(matchRoomName(mode), {
          ...options,
          nickname: name,
          ...(credential ? { credential } : {}),
        }),
      )
      peers.push(peer)
      await vi.waitFor(() => expect(peer.frame?.self.id).toBeTruthy())
      return peer
    }
    const ready = (peer: ArenaPeer) =>
      peer.room.send('match-ready', {
        v: MATCH_PROTOCOL,
        matchId: peer.match!.matchId,
        ready: true,
      })
    const phase = (peer: ArenaPeer, p: MatchPhase, timeout = 5000) =>
      vi.waitFor(() => expect(peer.match?.phase).toBe(p), { timeout })
    const a = await admit('First', await db.repo.ticket(account, key))
    await phase(a, 'waiting')
    expect(a.looks.get(a.frame!.self.id)).toEqual(appearance)
    const directory = (await (await fetch(http + '/lobby/rooms')).json()) as DirectoryView
    expect(directory.competitiveModes).toEqual([mode, 'practice-duel'])
    expect(directory.rooms).toHaveLength(0)
    await expect(sdk.joinById(a.room.roomId, { v: ARENA_PROTOCOL })).rejects.toThrow()
    await expect(sdk.joinById(a.room.roomId, { ...options, matchVersion: 0 })).rejects.toThrow()
    await expect(
      sdk.joinOrCreate(matchRoomName('team-wars'), { v: ARENA_PROTOCOL }),
    ).rejects.toThrow()
    const continuous = await ArenaPeer.join(endpoint, 'Endless')
    peers.push(continuous)
    const world = worlds.get(gameModes[mode].name)!
    a.input({ ...idleInput, split: true })
    let b = await admit('Second')
    expect(a.room.roomId).toBe(b.room.roomId)
    await phase(a, 'ready')
    await vi.waitFor(() => expect(continuous.frame!.tick).toBeGreaterThan(2))
    expect(world.tick).toBe(0)
    expect(a.frame?.ack).toBe(0)
    a.room.send('match-ready', { v: MATCH_PROTOCOL, matchId: 'another', ready: true })
    ready(b)
    await vi.waitFor(() => expect(a.match?.seats.filter((s) => s.ready)).toHaveLength(1))
    ready(a)
    await phase(b, 'countdown')
    const id = b.frame!.self.id,
      token = b.room.reconnectionToken
    await b.interrupt()
    await phase(a, 'waiting')
    b = await ArenaPeer.reconnect(endpoint, token)
    peers.push(b)
    await phase(b, 'ready')
    expect(b.frame?.self.id).toBe(id)
    expect(b.match!.seats.every((s) => !s.ready)).toBe(true)
    ready(a)
    ready(b)
    await phase(a, 'active')
    const winner = world.players.get(a.frame!.self.id)!,
      loser = world.players.get(id)!
    expect(winner.cells.size).toBe(1)
    expect(groupCenter(winner).mass).toBe(groupCenter(loser).mass)
    expect(winner.protectedUntil).toBe(loser.protectedUntil)
    const split = a.input({ ...idleInput, split: true })
    await vi.waitFor(() => expect(a.frame!.ack).toBe(split))
    expect(winner.cells.size).toBe(2)
    world.setPlayerMass(winner.id, 800)
    const request = a.input({ ...idleInput, evolve: 'phantom', tool: 'wave' })
    await vi.waitFor(() => expect(a.frame!.ack).toBe(request))
    expect(winner.species).toBe('phantom')
    expect(a.events.some((e) => e.kind === 'tool')).toBe(true)
    await vi.waitFor(() => expect(world.tick).toBeGreaterThan(loser.protectedUntil), {
      timeout: 4000,
    })
    const hunter = [...winner.cells][0]!,
      prey = [...loser.cells][0]!
    prey.x = prey.previousX = hunter.x
    prey.y = prey.previousY = hunter.y
    world.index.update(prey)
    await phase(a, 'round-complete')
    await phase(b, 'round-complete')
    expect(a.match!.result).toBeUndefined()
    expect(a.match!.rounds).toMatchObject([{ round: 1, reason: 'elimination' }])
    b.respawn()
    await vi.waitFor(() => expect(b.bodies.size).toBe(0))
    await phase(a, 'countdown', 7000)
    expect(a.match!.round).toBe(2)
    expect(winner.species).toBeNull()
    expect(winner.toolCharges.wave).toBe(1)
    expect(groupCenter(winner).mass).toBe(64)
    expect(groupCenter(loser).mass).toBe(64)
    expect(world.entities.has(hunter.id)).toBe(false)
    expect(world.entities.has(prey.id)).toBe(false)
    expect(groupCenter(winner).x).toBeGreaterThan(groupCenter(loser).x)
    await phase(a, 'active')
    const tick = world.tick
    a.room.send('duel-controls', [1, { first: 9999, steps: [{ ...idleInput, split: true }] }])
    a.room.send('input', { v: ARENA_PROTOCOL, seq: 9999, ...idleInput, split: true })
    await vi.waitFor(() => expect(world.tick).toBeGreaterThan(tick + 4))
    expect(winner.cells.size).toBe(1)
    const secondSplit = a.input({ ...idleInput, split: true })
    await vi.waitFor(() => expect(a.frame!.ack).toBe(secondSplit))
    await vi.waitFor(() => expect(world.tick).toBeGreaterThan(loser.protectedUntil), {
      timeout: 4000,
    })
    const preySplit = b.input({ ...idleInput, split: true })
    await vi.waitFor(() => expect(b.frame!.ack).toBe(preySplit))
    world.setPlayerMass(winner.id, 800)
    const head = [...winner.cells][0]!,
      [victim, remaining] = [...loser.cells]
    remaining!.x = remaining!.previousX = world.size - 150
    remaining!.y = remaining!.previousY = world.size - 150
    world.index.update(remaining!)
    const cover = (cell: typeof head) => {
      cell.x = cell.previousX = head.x
      cell.y = cell.previousY = head.y
      cell.vx = cell.vy = cell.impulseX = cell.impulseY = 0
      world.index.update(cell)
    }
    cover(victim!)
    await vi.waitFor(() => expect(loser.cells.size).toBe(1))
    expect(a.match?.phase).toBe('active')
    expect(a.match?.rounds).toHaveLength(1)
    cover(remaining!)
    await vi.waitFor(() => expect(a.match?.result).toBeTruthy())
    await vi.waitFor(() => expect(b.match?.result).toBeTruthy())
    const result = a.match!.result!
    expect(b.match!.result).toEqual(result)
    expect(result).toMatchObject({
      matchId: a.match!.matchId,
      mode,
      reason: 'elimination',
      ratingEligible: false,
      winner: a.match!.seats.find((s) => s.owner === winner.id)!.side,
    })
    expect(result.standings.find((s) => s.owner === winner.id)?.defeated).toBe(2)
    await vi.waitFor(() => expect(b.bodies.size).toBe(0))
    const end = world.tick,
      mass = groupCenter(winner).mass
    b.respawn()
    a.input({ ...idleInput, eject: true })
    await phase(a, 'match-complete')
    expect(world.tick).toBe(end)
    expect(loser.cells.size).toBe(0)
    expect(groupCenter(winner).mass).toBe(mass)
    expect(continuous.frame!.tick).toBeGreaterThan(end)
    await phase(a, 'results')
    await vi.waitFor(() => expect(world.entities.size).toBe(0), { timeout: 15500, interval: 100 })
    await phase(a, 'cleanup')
    expect(results).toEqual([result])
    expect(b.match?.result).toEqual(result)
    expect(world.players.size).toBe(0)
    await vi.waitFor(() => expect(a.room.connection.isOpen).toBe(false))
    const after = await db.repo.profile(account)
    expect([after.coins, after.xp, after.stats, after.owned, after.equipped]).toEqual([
      before.coins,
      before.xp,
      before.stats,
      before.owned,
      before.equipped,
    ])
    const next = await admit('Next match')
    expect(next.match!.matchId).not.toBe(result.matchId)
    expect(next.room.roomId).not.toBe(a.room.roomId)
  } finally {
    await Promise.all(peers.map((p) => p.leave()))
    await server.multiplayer.gracefullyShutdown(false)
    await db.close()
  }
}, 55_000)

it.each(['duo-battle', 'ranked-survival'] as const)(
  'runs %s with a full quorum and closes live views on elimination',
  async (mode) => {
    const rules = gameModes[mode],
      world = new Arena(74, 0, rules.events, rules)
    const server = createGameServer({
      handleSignals: false,
      arena: {
        previewModes: [mode],
        protectionSeconds: 0,
        createWorld: () => world,
      },
    })
    const peers: ArenaPeer[] = []
    try {
      await server.multiplayer.listen(0, '127.0.0.1')
      const address = server.httpServer.address()
      if (!address || typeof address === 'string') throw Error('Missing listener')
      const sdk = new Client('ws://127.0.0.1:' + address.port)
      for (let i = 0; i < rules.maxPlayers; i++) {
        const room = await sdk.joinOrCreate(matchRoomName(mode), {
          v: ARENA_PROTOCOL,
          mode,
          matchVersion: MATCH_PROTOCOL,
          nickname: 'Seat ' + i,
        })
        peers.push(new ArenaPeer(room))
      }
      await vi.waitFor(() => expect(peers.every((p) => p.match?.phase === 'ready')).toBe(true))
      expect(new Set(peers.map((p) => p.room.roomId)).size).toBe(1)
      for (const p of peers)
        p.room.send('match-ready', { v: MATCH_PROTOCOL, matchId: p.match!.matchId, ready: true })
      await vi.waitFor(() => expect(peers.every((p) => p.match?.phase === 'active')).toBe(true), {
        timeout: 5500,
      })
      const roster = peers[0]!.match!.seats
      const owner = world.players.get(peers[0]!.frame!.self.id)!
      const side = roster.find((s) => s.owner === owner.id)!.side
      const rivals = roster.filter((s) => s.side !== side)
      const teammate = roster.find((s) => s.side === side && s.owner !== owner.id)
      const prey = rivals[0]!,
        observed = peers.find((p) => p.frame!.self.id === prey.owner)!
      world.setPlayerMass(owner.id, 500)
      const center = world.size / 2
      for (const member of [owner.id, prey.owner, ...(teammate ? [teammate.owner] : [])]) {
        const cell = [...world.players.get(member)!.cells][0]!
        cell.x = cell.previousX = center
        cell.y = cell.previousY = center
        world.index.update(cell)
      }
      await vi.waitFor(() => expect(observed.frame!.self.diedAt).not.toBeNull())
      expect(observed.match?.phase).toBe('active')
      expect(observed.bodies.size).toBe(0)
      if (teammate) expect(world.players.get(teammate.owner)!.cells.size).toBe(1)
      observed.respawn()
      const stamp = world.tick
      await vi.waitFor(() => expect(world.tick).toBeGreaterThan(stamp + 2))
      expect(world.players.get(prey.owner)!.cells.size).toBe(0)
      await Promise.all(
        peers
          .filter((p) => rivals.some((s) => s.owner === p.frame!.self.id && s.owner !== prey.owner))
          .map((p) => p.leave()),
      )
      await vi.waitFor(() => expect(observed.match?.result?.winner).toBe(side))
      expect(observed.match?.result).toEqual(peers[0]!.match?.result)
      expect(observed.match?.result?.reason).toBe('forfeit')
    } finally {
      await Promise.all(peers.map((p) => p.leave()))
      await server.multiplayer.gracefullyShutdown(false)
    }
  },
  12000,
)

it('shares one verified-account reconnect budget and commits one rated forfeit after it expires', async () => {
  const db = await testDatabase()
  const server = createGameServer({
    handleSignals: false,
    progression: db.service,
    arena: { previewModes: ['ranked-duel'], duelReconnectSeconds: 2 },
  })
  const peers: ArenaPeer[] = []
  try {
    await server.multiplayer.listen(0, '127.0.0.1')
    const addr = server.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('Missing listener')
    const endpoint = 'ws://127.0.0.1:' + addr.port
    const queue = server.ranked!,
      a = await rankedPlayer(db),
      b = await rankedPlayer(db)
    const matchId = await propose(queue, a, b)
    await Promise.all([
      queue.accept(a.account, a.binding, matchId),
      queue.accept(b.account, b.binding, matchId),
    ])
    for (const [p, name] of [
      [a, 'One'],
      [b, 'Two'],
    ] as const) {
      const entry = (await queue.status(p.account, p.binding)).entry!
      const peer = new ArenaPeer(
        await new Client(endpoint).joinById(entry.id, {
          v: ARENA_PROTOCOL,
          mode: 'ranked-duel',
          matchVersion: MATCH_PROTOCOL,
          nickname: name,
          grant: entry.grant,
          credential: await db.repo.ticket(p.account, p.secret),
        }),
      )
      peers.push(peer)
    }
    const [one, two] = peers as [ArenaPeer, ArenaPeer]
    await vi.waitFor(() => expect(one.match?.phase).toBe('active'), { timeout: 5500 })
    expect(one.match?.rated).toBe(true)
    expect(
      one.match!.seats.every((s) => s.rating === 1000 && s.tier === 'Unranked' && !s.bot),
    ).toBe(true)
    const token = two.room.reconnectionToken
    await two.interrupt()
    await vi.waitFor(() => expect(one.match?.seats[1]?.connected).toBe(false))
    await new Promise((r) => setTimeout(r, 800))
    const back = await ArenaPeer.reconnect(endpoint, token)
    peers.push(back)
    await vi.waitFor(() => expect(back.frame?.baseline || back.frame?.self.id).toBeTruthy())
    expect(back.frame!.self.id).toBe(two.frame!.self.id)
    await vi.waitFor(() => expect(back.match?.phase).toBe('active'))
    const remaining = back.frame!.reconnectSeconds
    if (remaining !== undefined) expect(remaining).toBeLessThan(1.4)
    await back.interrupt()
    await vi.waitFor(() => expect(one.match?.result?.departure).toBe('grace-expired'), {
      timeout: 1800,
    })
    const result = one.match!.result!
    expect(result).toMatchObject({ winner: 1, ratingEligible: true, reason: 'forfeit' })
    await vi.waitFor(
      async () =>
        expect(
          await db.sql`select seq from competitive_history where match_id=${result.matchId}`,
        ).toHaveLength(2),
      { timeout: 4000 },
    )
    const receipt = {
      kind: 'duel' as const,
      id: result.matchId,
      season: queue.rules.season,
      endedAtMs: Date.now(),
      accounts: [a.account, b.account] as const,
      firstScore: 1 as const,
    }
    await Promise.all([db.repo.recordDuel(receipt), db.repo.recordDuel(receipt)])
    const ratings = await db.sql`select rating from competitive_ratings order by rating`
    expect(ratings.map((r) => r.rating)).toEqual([980, 1020])
    expect(
      await db.sql`select result_reason,departure from ranked_matches where id=${result.matchId}`,
    ).toMatchObject([{ result_reason: 'forfeit', departure: 'grace-expired' }])
    expect(await db.sql`select account from currency_ledger`).toHaveLength(0)
    expect(await db.sql`select account from ranked_queue`).toHaveLength(0)
  } finally {
    await Promise.all(peers.map((p) => p.leave()))
    await server.multiplayer.gracefullyShutdown(false)
    await db.close()
  }
}, 15000)

it('creates four simultaneous private matches, rates a signed-out seat and voids active matches on host shutdown', async () => {
  const db = await testDatabase()
  const server = createGameServer({
    handleSignals: false,
    progression: db.service,
    arena: { previewModes: ['ranked-duel'], maxRooms: 4 },
  })
  const peers: ArenaPeer[] = []
  let closed = false
  try {
    await server.multiplayer.listen(0, '127.0.0.1')
    const address = server.httpServer.address()
    if (!address || typeof address === 'string') throw Error('Missing listener')
    const http = 'http://127.0.0.1:' + address.port,
      ws = 'ws://127.0.0.1:' + address.port
    const players = await Promise.all(Array.from({ length: 8 }, () => rankedPlayer(db))),
      queue = server.ranked!
    const first = players[0]!
    const post = (
      path: string,
      body: Record<string, unknown>,
      secret = first.secret,
      csrf = true,
    ) =>
      fetch(http + path, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: 'mutant_guest=' + secret,
          ...(csrf ? { 'x-mutant-request': '1' } : {}),
        },
        body: JSON.stringify(body),
      })
    expect((await post('/ranked/probe', {}, '')).status).toBe(401)
    const guest = await db.repo.session()
    expect((await post('/ranked/probe', {}, guest)).status).toBe(403)
    expect((await post('/ranked/probe', {}, first.secret, false)).status).toBe(403)
    expect(
      (
        await post('/ranked/join', {
          mode: 'ranked-duel',
          region: queue.region,
          challenge: 'unused',
          latency: 1,
        })
      ).status,
    ).toBe(400)
    expect((await post('/ranked/result', { winner: first.account })).status).toBe(404)
    const start = performance.now()
    await Promise.all(players.map((p) => queuePlayer(queue, p)))
    await vi.waitFor(async () => {
      await queue.dispatch()
      expect(await db.sql`select id from ranked_matches where phase='ready'`).toHaveLength(4)
    })
    const checks = await Promise.all(players.map((p) => queue.status(p.account, p.binding)))
    const proposed = performance.now()
    await Promise.all(
      players.flatMap((p, i) => [
        queue.accept(p.account, p.binding, checks[i]!.matchId),
        queue.accept(p.account, p.binding, checks[i]!.matchId),
      ]),
    )
    const entries = await Promise.all(players.map((p) => queue.status(p.account, p.binding)))
    expect(new Set(entries.map((e) => e.entry?.id)).size).toBe(4)
    const reserved = performance.now()
    const directory = (await (await fetch(http + '/lobby/rooms')).json()) as DirectoryView
    expect(directory.rooms).toHaveLength(0)
    await Promise.all(
      players.map(async (p, i) => {
        const entry = entries[i]!.entry!
        peers[i] = new ArenaPeer(
          await new Client(ws).joinById(entry.id, {
            v: ARENA_PROTOCOL,
            mode: 'ranked-duel',
            matchVersion: MATCH_PROTOCOL,
            grant: entry.grant,
            credential: await db.repo.ticket(p.account, p.secret),
          }),
        )
      }),
    )
    await vi.waitFor(
      () =>
        expect(peers.filter((p) => p.match?.phase === 'active' && p.match.rated)).toHaveLength(8),
      { timeout: 7000 },
    )
    console.info(
      'Local ranked workload',
      JSON.stringify({
        accounts: players.length,
        rooms: 4,
        queueToProposalMs: Math.round(proposed - start),
        acceptToReservationsMs: Math.round(reserved - proposed),
        socketsAndCountdownMs: Math.round(performance.now() - reserved),
      }),
    )
    expect((await post('/account/logout', {})).status).toBe(200)
    await vi.waitFor(
      async () =>
        expect(
          await db.sql`select rating,losses from competitive_ratings where account=${first.account}`,
        ).toMatchObject([{ rating: 980, losses: 1 }]),
      { timeout: 4000 },
    )
    await server.multiplayer.gracefullyShutdown(false)
    closed = true
    await vi.waitFor(async () =>
      expect(
        await db.sql`select id from ranked_matches where phase='void' and reason='server-failure'`,
      ).toHaveLength(3),
    )
    expect(await db.sql`select seq from competitive_history`).toHaveLength(2)
    expect(await db.sql`select account from ranked_queue`).toHaveLength(0)
  } finally {
    if (!closed) await server.multiplayer.gracefullyShutdown(false)
    await db.close()
  }
}, 20000)

it('applies the pre-start withdrawal hold only to the departing confirmed competitor', async () => {
  const db = await testDatabase()
  const server = createGameServer({
    handleSignals: false,
    progression: db.service,
    arena: { previewModes: ['ranked-duel'] },
  })
  const peers: ArenaPeer[] = []
  try {
    await server.multiplayer.listen(0, '127.0.0.1')
    const address = server.httpServer.address()
    if (!address || typeof address === 'string') throw Error('Missing listener')
    const queue = server.ranked!,
      [a, b] = await Promise.all([rankedPlayer(db), rankedPlayer(db)])
    const id = await propose(queue, a, b)
    await Promise.all([
      queue.accept(a.account, a.binding, id),
      queue.accept(b.account, b.binding, id),
    ])
    for (const p of [a, b]) {
      const e = (await queue.status(p.account, p.binding)).entry!
      peers.push(
        new ArenaPeer(
          await new Client('ws://127.0.0.1:' + address.port).joinById(e.id, {
            v: ARENA_PROTOCOL,
            mode: 'ranked-duel',
            matchVersion: MATCH_PROTOCOL,
            grant: e.grant,
            credential: await db.repo.ticket(p.account, p.secret),
          }),
        ),
      )
    }
    await vi.waitFor(() => expect(peers[0]?.match?.phase).toBe('countdown'))
    await peers[1]!.leave()
    await vi.waitFor(async () =>
      expect(await db.sql`select withdrawn,phase from ranked_matches where id=${id}`).toMatchObject(
        [{ phase: 'void', withdrawn: b.account }],
      ),
    )
    expect(await db.sql`select seq from competitive_history`).toHaveLength(0)
    await expect(queuePlayer(queue, b)).rejects.toThrow(/left a confirmed duel/)
    expect(
      (await queue.ratings.profile(a.account, a.binding, 'ranked-duel', queue.region)).eligible,
    ).toBe(true)
    await db.sql`update ranked_matches set hold_until=now() where id=${id}`
    expect((await queuePlayer(queue, b)).phase).toBe('waiting')
  } finally {
    await Promise.all(peers.map((p) => p.leave()))
    await server.multiplayer.gracefullyShutdown(false)
    await db.close()
  }
}, 12000)

it('labels the practice opponent, drives it with the normal brain and voids an interrupted host', async () => {
  const results: MatchResult[] = []
  const server = createGameServer({
    handleSignals: false,
    arena: {
      previewModes: ['practice-duel'],
      onMatchResult: (r) => {
        results.push(r)
      },
    },
  })
  let closed = false
  await server.multiplayer.listen(0, '127.0.0.1')
  try {
    const addr = server.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error()
    const p = new ArenaPeer(
      await new Client('ws://127.0.0.1:' + addr.port).joinOrCreate(matchRoomName('practice-duel'), {
        v: ARENA_PROTOCOL,
        mode: 'practice-duel',
        matchVersion: MATCH_PROTOCOL,
      }),
    )
    await vi.waitFor(() => expect(p.match?.phase).toBe('ready'))
    expect(p.match!.seats.filter((s) => s.bot)).toMatchObject([
      { name: 'Practice AI', ready: true },
    ])
    expect(p.standings.connected).toBe(1)
    expect(p.standings.bots).toBe(1)
    p.room.send('match-ready', { v: MATCH_PROTOCOL, matchId: p.match!.matchId, ready: true })
    await vi.waitFor(() => expect(p.match?.phase).toBe('active'), { timeout: 5000 })
    await vi.waitFor(
      () => expect(p.standings.rows.some((row) => row.bot && row.mass > 64)).toBe(true),
      { timeout: 8000 },
    )
    await server.multiplayer.gracefullyShutdown(false)
    closed = true
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({
      reason: 'server-failure',
      ratingEligible: false,
      winner: null,
    })
  } finally {
    if (!closed) await server.multiplayer.gracefullyShutdown(false)
  }
}, 16000)

it('advertises only the launch ladder and AI practice under the production configuration', async () => {
  const db = await testDatabase()
  vi.stubEnv('NODE_ENV', 'production')
  const server = createGameServer({
    handleSignals: false,
    progression: db.service,
    arena: {
      rankedDuelEnabled: true,
      previewModes: ['ranked-duel', 'team-wars', 'duo-battle', 'ranked-survival'],
    },
  })
  try {
    await server.multiplayer.listen(0, '127.0.0.1')
    const address = server.httpServer.address()
    if (!address || typeof address === 'string')
      throw Error('Missing production-configured listener')
    const url = 'http://127.0.0.1:' + address.port
    const lobby = (await (await fetch(url + '/lobby/rooms')).json()) as DirectoryView
    expect(lobby.competitiveModes).toEqual(['practice-duel'])
    expect(lobby.rankedQueue).toBe(true)
    expect(lobby.duoQueue).toBeUndefined()
    expect(lobby.survivalQueue).toBeUndefined()
    expect(server.ranked?.modes).toEqual(['ranked-duel'])
  } finally {
    await server.multiplayer.gracefullyShutdown(false)
    await server.ranked?.close()
    vi.unstubAllEnvs()
    await db.close()
  }
})
