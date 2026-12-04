import os from 'node:os'
import { performance } from 'node:perf_hooks'
import { createHash } from 'node:crypto'
import { arenaConfig, botConfig, networkConfig, simulationConfig } from '@mutant-io/game-config'
import { groupCenter, rewindTicks, type PlayerInput } from '@mutant-io/simulation'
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
// Rooms apply the configured rewind window to every reported view, including bot views.
world.lagCompensationTicks = rewindTicks(networkConfig.lagCompensationMs)
const inputs = new Map<number, PlayerInput>(),
  timings: number[] = [],
  lives: number[] = [],
  activity: Record<string, number> = {},
  events: Record<string, number> = {}
const evolutionAges: number[] = []
const exposure: Record<string, number> = {},
  defeats: Record<string, number> = {},
  selected: Record<string, number> = {}
const toolCasts: Record<string, number> = {},
  splitWindow = new Map<number, number>()
const lastSplit = new Map<number, number>()
const mergeWait: number[] = [],
  growth: number[] = [],
  shares: number[] = []
const eventOwners = new Set<string>()
const leaders = new Set<number>()
let leader: number | undefined,
  tenure = 0,
  longestTenure = 0,
  leadChanges = 0
let splitStarts = 0,
  successfulSplits = 0,
  protectedDeaths = 0,
  guardedBotSeconds = 0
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
  for (const [index, event] of world.events.entries()) {
    events[event.kind] = (events[event.kind] ?? 0) + 1
    const owner = world.players.get(event.owner)!
    if (event.kind === 'split') {
      // One command may divide several cells. Count it once per owner/tick.
      if (splitWindow.get(owner.id) !== world.tick) splitStarts++
      splitWindow.set(owner.id, world.tick)
      lastSplit.set(owner.id, world.tick)
    }
    if (event.kind === 'merge') {
      const child = world.entities.get(event.cellId)
      if (child?.kind === 'cell' && lastSplit.has(owner.id))
        mergeWait.push((world.tick - lastSplit.get(owner.id)!) / simulationConfig.ticksPerSecond)
      lastSplit.delete(owner.id)
    }
    if (event.kind === 'consume' && event.victimOwner !== undefined) {
      const last = splitWindow.get(owner.id)
      if (last !== undefined && world.tick - last <= simulationConfig.ticksPerSecond * 2) {
        successfulSplits++
        splitWindow.delete(owner.id)
      }
      const next = world.events[index + 1]
      if (next?.kind === 'death' && next.cellId === event.sourceId) {
        const species = owner.species ?? 'protoform'
        defeats[species] = (defeats[species] ?? 0) + 1
      }
    }
    if (event.kind === 'death') {
      splitWindow.delete(owner.id)
      lastSplit.delete(owner.id)
      if (owner.protectedUntil > world.tick) protectedDeaths++
    }
    if (event.tool) toolCasts[event.tool] = (toolCasts[event.tool] ?? 0) + 1
    if (event.kind === 'evolve') {
      const form = event.species!
      selected[form] = (selected[form] ?? 0) + 1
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
    let cells = 0,
      totalMass = 0,
      largestMass = 0,
      largestOwner = 0
    for (const { player, brain } of population.members.values()) {
      peakMass = Math.max(peakMass, player.peakMass)
      if (!player.cells.size) continue
      cells += player.cells.size
      activity[brain.decision.activity] = (activity[brain.decision.activity] ?? 0) + 1
      const center = groupCenter(player),
        species = player.species ?? 'protoform'
      exposure[species] = (exposure[species] ?? 0) + 1
      totalMass += center.mass
      if (center.mass > largestMass) {
        largestMass = center.mass
        largestOwner = player.id
      }
      if (player.protectedUntil > world.tick) guardedBotSeconds++
      const age = world.tick - player.bornAt
      if (age >= 30 * simulationConfig.ticksPerSecond && age < 31 * simulationConfig.ticksPerSecond)
        growth.push(
          ((center.mass - arenaConfig.startMass) / (age / simulationConfig.ticksPerSecond)) * 60,
        )
      const report = world.worldEvents.report(player.id)
      if (
        report &&
        (report.goldCollected || report.exposureTicks || ('points' in report && report.points))
      )
        eventOwners.add(world.worldEvents.state.id + '/' + player.id)
      digest.update(
        [world.tick, player.id, center.x, center.y, center.mass, player.cells.size].join(',') +
          '\n',
      )
    }
    if (totalMass > 0 && population.members.size === population.target) {
      shares.push(largestMass / totalMass)
      leaders.add(largestOwner)
      if (leader === largestOwner) tenure++
      else {
        if (leader !== undefined) leadChanges++
        leader = largestOwner
        tenure = 1
      }
      longestTenure = Math.max(longestTenure, tenure)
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
for (const series of [growth, mergeWait, shares]) series.sort((a, b) => a - b)
const endMass = [...world.entities.values()].reduce((n, e) => n + e.mass, 0)
const { spawned, adjusted, decayed, expired, departed, abilitySpent, toolSpent } = world.massFlow
const error =
  endMass - (spawned + adjusted - decayed - expired - departed - abilitySpent - toolSpent)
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
      evolvedLives: evolutionAges.length,
      speciesSelections: selected,
      speciesBotSeconds: exposure,
      defeatsByEquippedSpecies: defeats,
      toolCasts,
      toolMassSpent: toolSpent,
      splitStarts,
      successfulSplits,
      mergeSamples: mergeWait.length,
      medianSplitToMergeSeconds: round(percentile(mergeWait, 0.5)),
      growthSamples: growth.length,
      medianNetMassPerMinuteAt30s: round(percentile(growth, 0.5)),
      protectedDeaths,
      guardedBotSeconds,
      participatingEventOwners: eventOwners.size,
      medianLeaderMassShare: round(percentile(shares, 0.5)),
      distinctLeaders: leaders.size,
      leadChanges,
      longestLeaderTenureSeconds: longestTenure,
      p95LeaderMassShare: round(percentile(shares, 0.95)),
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
