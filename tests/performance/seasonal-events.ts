/**
 * Seasonal event overhead. Runs the same seeded public arena with and without each event's arena
 * rules, then measures tick time, live event drops and the encoded frame bytes a seat inside an
 * active black hole receives. Run with `pnpm profile:seasonal`.
 */
import { createRequire } from 'node:module'
import { performance } from 'node:perf_hooks'
import { botConfig, seasonalEventTemplates, simulationConfig } from '@mutant-io/game-config'
import { encodeArenaFrame, FrameDelta } from '@mutant-io/shared'
import type { PlayerInput } from '@mutant-io/simulation'
import { publicWorld } from '../../apps/server/src/arena-room.js'
import { BotPopulation } from '../../apps/server/src/bots/population.js'
import { InterestView } from '../../apps/server/src/room-snapshot.js'

const serverRequire = createRequire(new URL('../../apps/server/package.json', import.meta.url))
const { getMessageBytes, Protocol } = serverRequire('@colyseus/core') as {
  getMessageBytes: { raw(code: number, type: string, value: unknown): Buffer }
  Protocol: { ROOM_DATA: number }
}
const seconds = Number(process.argv.find((a) => a.startsWith('--seconds='))?.slice(10) ?? 900)
const events = seasonalEventTemplates(new Date('2026-03-03T00:00:00Z'))

function run(label: string, arena?: (typeof events)[number]['arena']) {
  const world = publicWorld(1701)
  world.worldEvents.setFeature(arena ?? null)
  const bots = new BotPopulation(world, botConfig.targetPopulation, 'normal')
  const inputs = new Map<number, PlayerInput>()
  const ticks: number[] = []
  const counts = new Map<string, number>()
  let lastId = -1,
    peakDrops = 0,
    holeBytes = 0,
    holeFrames = 0
  let seat = { view: new InterestView(), delta: new FrameDelta() }
  let watcher: ReturnType<typeof world.addPlayer> | null = null,
    watched = -1
  for (let t = 0; t < seconds * simulationConfig.ticksPerSecond; t++) {
    inputs.clear()
    bots.control([], inputs)
    const start = performance.now()
    world.step(inputs)
    ticks.push(performance.now() - start)
    const s = world.worldEvents.state
    if (s.id !== lastId && s.kind && s.phase === 'announced') {
      lastId = s.id
      counts.set(s.kind, (counts.get(s.kind) ?? 0) + 1)
    }
    peakDrops = Math.max(peakDrops, world.worldEvents.inspect().liveDrops)
    // A watcher seat joins at the edge of each active black hole, through the arena API.
    const running =
      s.kind === 'black-hole' && s.center && (s.phase === 'active' || s.phase === 'ending')
    if (running && watched !== s.id) {
      watched = s.id
      watcher = world.addPlayer({ x: s.center!.x + 400, y: s.center!.y }, 120)
      seat = { view: new InterestView(), delta: new FrameDelta() }
    }
    if (!running && watcher) {
      if (world.players.has(watcher.id)) world.removePlayer(watcher.id)
      watcher = null
    }
    if (running && watcher?.cells.size) {
      if (t % 3 === 0) {
        const frame = seat.view.frame(world, watcher, 0)
        holeBytes += getMessageBytes.raw(
          Protocol.ROOM_DATA,
          'frame',
          encodeArenaFrame(frame, undefined, seat.delta),
        ).length
        holeFrames++
      }
    }
  }
  ticks.sort((a, b) => a - b)
  const mean = ticks.reduce((a, b) => a + b, 0) / ticks.length
  return {
    label,
    events: Object.fromEntries(counts),
    meanTickMs: Number(mean.toFixed(3)),
    p95TickMs: Number(ticks[Math.floor(ticks.length * 0.95)]!.toFixed(3)),
    p99TickMs: Number(ticks[Math.floor(ticks.length * 0.99)]!.toFixed(3)),
    peakLiveDrops: peakDrops,
    blackHoleFrameBytes: holeFrames ? Math.round(holeBytes / holeFrames) : null,
    entitiesAtEnd: world.entities.size,
  }
}

// The only new room message: sent once when an event starts or ends, and once per joining client.
const noticeBytes = Object.fromEntries(
  events
    .filter((e) => e.arena)
    .map((e) => [
      e.id,
      getMessageBytes.raw(Protocol.ROOM_DATA, 'season-event', {
        id: e.id,
        name: e.name,
        theme: e.theme,
        announcement: e.announcement,
      }).length,
    ]),
)
const results = [
  run('standard rotation'),
  ...events.filter((e) => e.arena).map((e) => run(e.id, e.arena)),
]
console.info(
  JSON.stringify(
    {
      seconds,
      seed: 1701,
      bots: botConfig.targetPopulation,
      node: process.version,
      noticeBytes,
      results,
    },
    null,
    2,
  ),
)
