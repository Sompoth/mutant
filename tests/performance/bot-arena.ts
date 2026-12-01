import os from 'node:os'
import { performance } from 'node:perf_hooks'
import { createHash } from 'node:crypto'
import { arenaConfig, botConfig, simulationConfig } from '@mutant-io/game-config'
import { groupCenter, type PlayerInput } from '@mutant-io/simulation'
import { publicWorld } from '../../apps/server/src/arena-room.js'
import { BotPopulation } from '../../apps/server/src/bots/population.js'

function argument(name: string, fallback: number, min: number, max: number) {
  const raw = process.argv.find((v) => v.startsWith('--' + name + '='))?.slice(name.length + 3)
  if (raw === undefined) return fallback
  const number = Number(raw)
  if (!raw.trim() || !Number.isInteger(number) || number < min || number > max)
    throw Error('Invalid --' + name)
  return number
}
const seconds = argument('seconds', 900, 10, 3600),
  seed = argument('seed', 1701, 0, 0xffffffff)
const world = publicWorld(seed),
  population = new BotPopulation(world, botConfig.targetPopulation, 'normal')
const inputs = new Map<number, PlayerInput>(),
  timings: number[] = [],
  lives: number[] = [],
  activity: Record<string, number> = {},
  events: Record<string, number> = {}
const evolutionAges: number[] = []
const equippedLife = new Map<number, number>()
let formSwitches = 0
const castsBySpecies: Record<string, number> = {}
const digest = createHash('sha256')
const round = (value: number) => Number(value.toFixed(3))
function percentile(sorted: number[], p: number) {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0
}
let peakMass = 0,
  peakCells = 0,
  minLiving = Infinity,
  maxLiving = 0,
  maxDecisions = 0,
  decisions = 0
const rssStart = process.memoryUsage().rss,
  start = performance.now()
for (let i = 0; i < seconds * simulationConfig.ticksPerSecond; i++) {
  inputs.clear()
  const before = performance.now()
  population.control([], inputs)
  world.step(inputs)
  timings.push(performance.now() - before)
  const count = population.decisionsThisTick
  decisions += count
  maxDecisions = Math.max(maxDecisions, count)
  for (const event of world.events) {
    events[event.kind] = (events[event.kind] ?? 0) + 1
    if (event.kind === 'evolve') {
      const bornAt = world.players.get(event.owner)!.bornAt
      if (equippedLife.get(event.owner) === bornAt) formSwitches++
      else {
        equippedLife.set(event.owner, bornAt)
        evolutionAges.push((world.tick - bornAt) / simulationConfig.ticksPerSecond)
      }
    }
    if (event.kind === 'ability-start' && event.species)
      castsBySpecies[event.species] = (castsBySpecies[event.species] ?? 0) + 1
    if (event.kind === 'death')
      lives.push(
        (world.tick - world.players.get(event.owner)!.bornAt) / simulationConfig.ticksPerSecond,
      )
  }
  if (world.tick % simulationConfig.ticksPerSecond === 0) {
    let cells = 0
    for (const { player, brain } of population.members.values()) {
      peakMass = Math.max(peakMass, player.peakMass)
      if (!player.cells.size) continue
      cells += player.cells.size
      activity[brain.decision.activity] = (activity[brain.decision.activity] ?? 0) + 1
      const center = groupCenter(player)
      digest.update(
        [world.tick, player.id, center.x, center.y, center.mass, player.cells.size].join(',') +
          '\n',
      )
    }
    peakCells = Math.max(peakCells, cells)
    if (population.members.size === population.target) {
      minLiving = Math.min(minLiving, population.living)
      maxLiving = Math.max(maxLiving, population.living)
    }
  }
}
const wallSeconds = (performance.now() - start) / 1000
timings.sort((a, b) => a - b)
lives.sort((a, b) => a - b)
evolutionAges.sort((a, b) => a - b)
const endMass = [...world.entities.values()].reduce((n, e) => n + e.mass, 0)
const { spawned, adjusted, decayed, expired, departed, abilitySpent } = world.massFlow
const error = endMass - (spawned + adjusted - decayed - expired - departed - abilitySpent)
if (Math.abs(error) > 1e-5 || maxDecisions > botConfig.maxDecisionsPerTick)
  throw Error('Arena budget exceeded')
console.log(
  JSON.stringify(
    {
      seed,
      seconds,
      ticks: world.tick,
      wallSeconds: round(wallSeconds),
      humans: 0,
      botTarget: population.target,
      difficulty: population.difficulty,
      spawns: population.spawns,
      respawns: population.respawns,
      retired: population.retirements,
      livingAtEnd: population.living,
      livingRangeAfterFill: [minLiving, maxLiving],
      events,
      castsBySpecies,
      formSwitches,
      medianEvolutionSeconds: evolutionAges.length ? round(percentile(evolutionAges, 0.5)) : null,
      completedLives: lives.length,
      medianCompletedLifeSeconds: round(percentile(lives, 0.5)),
      longestCompletedLifeSeconds: round(lives.at(-1) ?? 0),
      longestLivingLifeSeconds: round(
        Math.max(
          0,
          ...[...world.players.values()]
            .filter((p) => p.cells.size)
            .map((p) => (world.tick - p.bornAt) / simulationConfig.ticksPerSecond),
        ),
      ),
      peakMass: round(peakMass),
      totalDecayed: round(decayed),
      massBalanceError: round(error),
      decisionCount: decisions,
      maxDecisionsPerTick: maxDecisions,
      activityBotSeconds: activity,
      endEntities: {
        cells: [...world.players.values()].reduce((n, p) => n + p.cells.size, 0),
        food: world.foodCount,
        hazards: world.hazards.size,
        pellets: world.pellets.size,
      },
      peakCells,
      tickP50Ms: round(percentile(timings, 0.5)),
      tickP95Ms: round(percentile(timings, 0.95)),
      tickP99Ms: round(percentile(timings, 0.99)),
      tickMaxMs: round(timings.at(-1)!),
      rssStartMiB: round(rssStart / 2 ** 20),
      rssEndMiB: round(process.memoryUsage().rss / 2 ** 20),
      trajectoryHash: digest.digest('hex'),
      worldSize: arenaConfig.size,
      node: process.version,
      platform: os.platform() + ' ' + os.release(),
      cpu: os.cpus()[0]?.model,
      logicalCpus: os.cpus().length,
      ramGiB: round(os.totalmem() / 2 ** 30),
    },
    null,
    2,
  ),
)
