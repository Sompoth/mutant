import { survivalZone, type Arena } from '@mutant-io/simulation'
import { Client } from 'colyseus.js'
import type { Socket } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { ARENA_PROTOCOL, MATCH_PROTOCOL, matchRoomName } from '@mutant-io/shared'
import { createGameServer } from '../../apps/server/src/server.js'
import { publicWorld } from '../../apps/server/src/arena-room.js'
import { ArenaPeer } from '../../apps/server/test/peer.js'

const round = (x: number) => Number(x.toFixed(2))
const p95 = (values: number[]) =>
  round(values.sort((a, b) => a - b)[Math.floor(values.length * 0.95)] ?? 0)
async function sample(
  mode: 'ranked-duel' | 'duo-battle' | 'team-wars' | 'ranked-survival',
  teams: number,
  teamSize: number,
  fullSurvival = false,
  roomCount = 1,
) {
  let active = false,
    world: Arena | undefined
  const ticks: number[] = [],
    batches: number[] = [],
    peers: ArenaPeer[] = [],
    sockets: Socket[] = []
  const server = createGameServer({
    handleSignals: false,
    arena: {
      capacity: teams * teamSize,
      maxRooms: roomCount,
      previewModes: [mode],
      ...(mode === 'ranked-survival'
        ? {
            survivalPlayers: teams * teamSize,
            ...(!fullSurvival ? { survivalPhases: [2, 2, 4, 8, 6, 8] as const } : {}),
          }
        : {}),
      teamWarsTeams: teams,
      teamWarsSize: teamSize,
      createWorld: (rules) => (world = publicWorld(94, undefined, rules)),
      onTick: (d) => {
        if (active) ticks.push(d)
      },
      onSnapshotBatch: (d) => {
        if (active) batches.push(d)
      },
    },
  })
  const loop = monitorEventLoopDelay({ resolution: 10 })
  server.httpServer.on('upgrade', (_request, socket) => sockets.push(socket as Socket))
  const bytes = () => sockets.reduce((sum, s) => sum + s.bytesWritten, 0)
  let drive: ReturnType<typeof setInterval> | undefined
  try {
    await server.multiplayer.listen(0, '127.0.0.1')
    const addr = server.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('Missing local room listener')
    const rooms: ArenaPeer[][] = []
    for (let j = 0; j < roomCount; j++) {
      const seats: ArenaPeer[] = []
      rooms.push(seats)
      for (let i = 0; i < teams * teamSize; i++) {
        const sdk = new Client('ws://127.0.0.1:' + addr.port)
        const options = {
          v: ARENA_PROTOCOL,
          matchVersion: MATCH_PROTOCOL,
          mode,
          nickname: 'Pilot ' + j + '-' + i,
        }
        const socket = seats.length
          ? await sdk.joinById(seats[0]!.room.roomId, options)
          : await sdk.create(matchRoomName(mode), options)
        const seat = new ArenaPeer(socket)
        peers.push(seat)
        seats.push(seat)
      }
    }
    const wait = async (check: () => boolean, timeout = 12000) => {
      const until = performance.now() + timeout
      while (!check()) {
        if (performance.now() > until) throw Error('Competitive room deadline exceeded')
        await sleep(30)
      }
    }
    await wait(() => peers.every((p) => p.match?.phase === 'ready'))
    for (const p of peers)
      p.room.send('match-ready', { v: MATCH_PROTOCOL, matchId: p.match!.matchId, ready: true })
    await wait(() =>
      peers.every(
        (p) =>
          p.match?.phase === 'active' &&
          (mode === 'ranked-survival' || mode === 'ranked-duel' || !!p.team),
      ),
    )
    const angles = fullSurvival
      ? peers.map((p) => {
          const group = world!.players.get(p.frame!.self.id)!
          const spawn = [...group.cells][0]!
          return Math.atan2(spawn.y - world!.size / 2, spawn.x - world!.size / 2)
        })
      : []
    const frames = () => peers.reduce((n, p) => n + p.frames, 0)
    const startTicks = rooms.map((seats) => seats[0]!.frame!.tick)
    const beforeBytes = bytes(),
      beforeFrames = frames(),
      cpu = process.cpuUsage(),
      start = performance.now()
    active = true
    loop.enable()
    let iteration = 0
    drive = setInterval(() => {
      iteration++
      for (const [i, p] of peers.entries()) {
        if (fullSurvival) {
          if (!p.frame || p.frame.self.diedAt !== null || !world?.mode.survival) continue
          const zone = survivalZone(world.size, p.frame.tick, world.mode.survival)
          const angle = angles[i]! + iteration * 0.0008
          p.input({
            steering: {
              mode: 'target',
              x: zone.x + zone.radius * 0.81 * Math.cos(angle),
              y: zone.y + zone.radius * 0.81 * Math.sin(angle),
            },
          })
          continue
        }
        const heading = (i * 2 * Math.PI) / peers.length + iteration * 0.025
        p.input({
          steering: { mode: 'direction', x: Math.cos(heading), y: Math.sin(heading) },
          ...(iteration === 12 ? { split: true } : {}),
          ...(iteration % 23 === 0 ? { eject: true } : {}),
        })
      }
    }, 100)
    if (fullSurvival)
      await wait(
        () => peers.every((p) => !!p.match?.result),
        (world!.mode.durationSeconds! + 20) * 1000,
      )
    else await sleep(8000)
    active = false
    const elapsed = (performance.now() - start) / 1000,
      consumed = process.cpuUsage(cpu)
    const result = peers[0]?.match?.result
    if (
      fullSurvival &&
      (!result ||
        result.standings.length !== peers.length ||
        result.ratingEligible ||
        result.reason !== 'elimination')
    )
      throw Error('Unexpected Survival result')
    if (
      !peers.every((p) => p.room.connection.isOpen && (fullSurvival || p.match?.phase === 'active'))
    )
      throw Error('Unexpected room or connection termination')
    console.log(
      JSON.stringify({
        mode,
        ...(result
          ? {
              reason: result.reason,
              playedTicks: result.playedTicks,
              winner: result.winner,
              places: result.standings.map((r) => r.place),
            }
          : {}),
        teams,
        teamSize,
        clients: peers.length,
        seconds: round(elapsed),
        roomCount,
        deliveredRoomTickHz: rooms.map((seats, i) =>
          round((seats[0]!.frame!.tick - startTicks[i]!) / elapsed),
        ),
        tickHz: round(ticks.length / elapsed / roomCount),
        tickP95Ms: p95(ticks),
        snapshotBatchP95Ms: p95(batches),
        snapshotsPerClientHz: round((frames() - beforeFrames) / elapsed / peers.length),
        outboundKiBPerClientSecond: round((bytes() - beforeBytes) / 1024 / elapsed / peers.length),
        loopP95Ms: round(loop.percentile(95) / 1e6),
        cpuCores: round((consumed.user + consumed.system) / 1e6 / elapsed),
        rssMiB: round(process.memoryUsage().rss / 2 ** 20),
      }),
    )
    if (fullSurvival) {
      clearInterval(drive)
      await wait(() => peers.every((p) => !p.room.connection.isOpen), 22000)
      await wait(() => !!world && world.entities.size === 0)
      console.log(
        JSON.stringify({
          cleanup: true,
          entityCount: world!.entities.size,
          players: world!.players.size,
        }),
      )
    }
  } finally {
    active = false
    clearInterval(drive)
    loop.disable()
    await Promise.allSettled(peers.map((p) => p.leave()))
    await server.multiplayer.gracefullyShutdown(false)
  }
}
if (process.argv.includes('--simultaneous')) {
  await sample('ranked-duel', 2, 1, false, 2)
  await sample('duo-battle', 2, 2, false, 2)
  await sample('ranked-survival', 16, 1, false, 2)
  await sample('team-wars', 2, 3, false, 2)
} else if (process.argv.includes('--survival-final')) {
  await sample('ranked-survival', 16, 1, true)
} else if (process.argv.includes('--survival')) {
  for (const size of [8, 12, 16]) await sample('ranked-survival', size, 1)
} else {
  await sample('duo-battle', 2, 2)
  await sample('team-wars', 2, 3)
  await sample('team-wars', 4, 4)
}
