import { Client } from 'colyseus.js'
import { expect, it, vi } from 'vitest'
import {
  ARENA_PROTOCOL,
  MATCH_PROTOCOL,
  matchRoomName,
  packControls,
  tacticalMessages,
  type DirectoryView,
} from '@mutant-io/shared'
import { Arena, groupCenter, ticksFor, idleInput } from '@mutant-io/simulation'
import { createGameServer } from '../src/server.js'
import { ArenaPeer } from './peer.js'

it('isolates six seats across three teams, keeps timed-out calls out of rival streams and restores team mutes on reconnect', async () => {
  let world: Arena | undefined
  const server = createGameServer({
    handleSignals: false,
    arena: {
      previewModes: ['team-wars'],
      teamWarsTeams: 3,
      teamWarsSize: 2,
      graceSeconds: 3,
      createWorld: (mode) => (world = new Arena(4, 0, 'off', mode)),
    },
  })
  const peers: ArenaPeer[] = []
  try {
    await server.multiplayer.listen(0, '127.0.0.1')
    const address = server.httpServer.address()
    if (!address || typeof address === 'string') throw Error('Missing test listener')
    const endpoint = 'ws://127.0.0.1:' + address.port,
      options = { v: ARENA_PROTOCOL, matchVersion: MATCH_PROTOCOL, mode: 'team-wars' }
    for (let i = 0; i < 6; i++)
      peers.push(
        new ArenaPeer(
          await new Client(endpoint).joinOrCreate(matchRoomName('team-wars'), {
            ...options,
            nickname: 'Pilot ' + i,
          }),
        ),
      )
    await vi.waitFor(() => expect(peers.every((p) => p.match?.phase === 'ready')).toBe(true))
    for (const p of peers)
      p.room.send('match-ready', { v: MATCH_PROTOCOL, matchId: p.match!.matchId, ready: true })
    await vi.waitFor(() => expect(peers.every((p) => p.team)).toBe(true), { timeout: 6000 })
    const a = peers[0]!,
      b = peers[3]!,
      rivals = peers.filter((p) => p !== a && p !== b)
    const aid = a.frame!.self.id
    expect(a.team!.allies.map((x) => x.owner)).toEqual([b.frame!.self.id])
    for (const p of rivals) {
      expect(p.team!.allies).toHaveLength(1)
      expect(p.team!.allies.some((x) => x.owner === aid)).toBe(false)
      expect(p.standings.rows.some((s) => s.id === aid)).toBe(false)
    }
    const index = world!.index,
      local = world!.players.get(aid)!,
      cell = [...local.cells][0]!
    local.protectedUntil = 0
    cell.x = cell.previousX = 250
    cell.y = cell.previousY = 250
    index.update(cell)
    const mate = world!.players.get(b.frame!.self.id)!,
      far = [...mate.cells][0]!
    far.x = far.previousX = world!.size - 250
    far.y = far.previousY = world!.size - 250
    index.update(far)
    await vi.waitFor(() => expect(a.team!.allies[0]!.x).toBe(Math.round(groupCenter(mate).x)))
    expect(a.bodies.has(far.id)).toBe(false)
    for (const forged of [
      'a public message',
      { side: 2, message: 'Attack' },
      ['Attack', rivals[0]!.frame!.self.id],
    ])
      a.room.send('team-call', forged)
    for (const msg of tacticalMessages) a.room.send('team-call', msg)
    await vi.waitFor(() => expect(b.calls).toHaveLength(1))
    const receivedTick = world!.tick
    expect(b.calls[0]).toMatchObject({ owner: aid, side: a.team!.side, message: 'Attack' })
    expect(rivals.flatMap((r) => r.calls)).toHaveLength(0)
    b.room.send('team-mute', [aid, true])
    await vi.waitFor(() => expect(b.team?.muted).toEqual([aid]))
    const token = b.room.reconnectionToken
    await b.interrupt()
    await vi.waitFor(() =>
      expect(a.match?.seats.find((s) => s.owner === b.frame!.self.id)?.connected).toBe(false),
    )
    const back = await ArenaPeer.reconnect(endpoint, token)
    peers.push(back)
    await vi.waitFor(() => expect(back.team?.muted).toEqual([aid]))
    await vi.waitFor(() => expect(world!.tick).toBeGreaterThan(receivedTick + ticksFor(3)), {
      timeout: 4500,
    })
    a.room.send('team-call', 'Retreat')
    await vi.waitFor(() => expect(a.calls.at(-1)?.message).toBe('Retreat'))
    expect(back.calls).toHaveLength(0)
    expect(rivals.flatMap((r) => r.calls)).toHaveLength(0)
    a.room.send('team-score', { side: 1, points: 100 })
    a.room.send('respawn', ARENA_PROTOCOL)
    expect(a.team!.scores.every((s) => s.points === 0)).toBe(true)
    const directory = (await (
      await fetch('http://127.0.0.1:' + address.port + '/lobby/rooms')
    ).json()) as DirectoryView
    expect(directory.teamWarsPlayers).toBe(6)
    expect(directory.duoQueue).toBeUndefined()
    expect(directory.rooms).toEqual([])
    const victim = rivals[0]!,
      prey = world!.players.get(victim.frame!.self.id)!,
      oldLife = prey.bornAt
    const small = [...prey.cells][0]!
    prey.protectedUntil = local.protectedUntil = 0
    world!.setPlayerMass(aid, 400)
    small.x = small.previousX = cell.x
    small.y = small.previousY = cell.y
    world!.index.update(small)
    await vi.waitFor(() => expect(victim.frame!.self.diedAt).not.toBeNull())
    expect(victim.bodies.size).toBe(0)
    victim.respawn()
    await vi.waitFor(() => expect(victim.frame!.self.bornAt).toBeGreaterThan(oldLife), {
      timeout: 14500,
    })
    const before = world!.tick
    victim.room.send('wave-controls', [
      oldLife,
      packControls([{ v: ARENA_PROTOCOL, seq: 70000, ...idleInput, split: true }]),
    ])
    await vi.waitFor(() => expect(world!.tick).toBeGreaterThan(before + 4))
    expect(prey.cells.size).toBe(1)
    const newInput = victim.input({ ...idleInput, split: true })
    await vi.waitFor(() => expect(victim.frame!.ack).toBe(newInput))
    expect(prey.cells.size).toBe(2)
    await Promise.all(rivals.map((p) => p.leave()))
    await vi.waitFor(() =>
      expect(back.match?.result).toMatchObject({
        reason: 'forfeit',
        winner: a.team!.side,
        ratingEligible: false,
      }),
    )
  } finally {
    await Promise.allSettled(peers.map((p) => p.leave()))
    await server.multiplayer.gracefullyShutdown(false)
  }
}, 35000)
