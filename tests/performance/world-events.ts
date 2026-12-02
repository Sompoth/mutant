import assert from 'node:assert/strict'
import { arenaConfig, worldEventRules, worldEventKinds } from '@mutant-io/game-config'
import { Arena, ticksFor } from '@mutant-io/simulation'

if (!global.gc) throw Error('Run pnpm profile:events to enable heap sampling.')
const arena = new Arena(714, 96)
const center = { x: arenaConfig.size / 2, y: arenaConfig.size / 2 }
for (let i = 0; i < arena.foodTarget; i++) {
  const angle = arena.random() * 2 * Math.PI,
    radius = 250 + arena.random() * 300
  arena.addFood({ x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius })
}
const player = arena.addPlayer(center)
const samples: { cycles: number; heapMiB: number }[] = []
let peakDrops = 0,
  peakMoving = 0
for (let cycle = 1; cycle <= 120; cycle++) {
  const events = arena.worldEvents,
    kind = worldEventKinds[(cycle - 1) % worldEventKinds.length]!
  arena.setPlayerMass(player.id, 300)
  assert(events.trigger(arena, kind, center))
  const stop = events.state.until + ticksFor(cycle % 4 < 2 ? worldEventRules[kind].duration : 12)
  while (arena.tick < stop) {
    arena.step()
    if (arena.tick % 30 === 0) {
      const s = events.inspect()
      peakDrops = Math.max(peakDrops, s.liveDrops)
      peakMoving = Math.max(peakMoving, s.moving)
    }
  }
  events.cancel(arena)
  while (events.state.phase !== 'scheduled') arena.step()
  const { liveDrops, moving, participants } = events.inspect()
  assert.equal(liveDrops + moving + participants, 0)
  assert.equal(arena.entities.size, arena.foodTarget + player.cells.size)
  if (cycle % 30 === 0) {
    global.gc()
    samples.push({
      cycles: cycle,
      heapMiB: Number((process.memoryUsage().heapUsed / 2 ** 20).toFixed(2)),
    })
  }
}
console.log(
  JSON.stringify({
    cycles: 120,
    peakDrops,
    peakMoving,
    endingEntities: arena.entities.size,
    eventState: arena.worldEvents.inspect(),
    postGc: samples,
    node: process.version,
  }),
)
