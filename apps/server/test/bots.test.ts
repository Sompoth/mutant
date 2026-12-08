import { MassArena } from './mass-arena.js'
import { describe, expect, it } from 'vitest'
import {
  arenaConfig as rules,
  botConfig as tuning,
  botProfiles,
  counterTools,
  speciesRules,
} from '@mutant-io/game-config'
import { groupCenter, ticksFor, type Player, type PlayerInput } from '@mutant-io/simulation'
import { ARENA_PROTOCOL, isInputFrame } from '@mutant-io/shared'
import { BotBrain } from '../src/bots/brain.js'
import { BotPopulation } from '../src/bots/population.js'

const origin = { x: 5100, y: 5100 }
function cell(player: Player) {
  return [...player.cells][0]!
}
function target(input: PlayerInput) {
  if (input.steering.mode !== 'target') throw Error('Expected a steering target')
  return input.steering
}
describe('local AI decisions', () => {
  it('keeps a regrouping bot’s equipment input out of other idle players', () => {
    const arena = new MassArena(122, 0),
      bot = arena.addPlayer(origin, 600),
      guest = arena.addPlayer({ x: 3000, y: 3000 }, 600)
    arena.step(new Map([[bot.id, { steering: { mode: 'idle' }, split: true }]]))
    for (const cell of bot.cells) cell.mergeAt = arena.tick
    const brain = new BotBrain('Hunter', 'normal')
    const decision = brain.think(arena, bot)
    expect(brain.decision.activity).toBe('regroup')
    expect(decision.evolve).toBe('predator')
    arena.step(new Map([[bot.id, decision]]))
    expect(bot.species).toBe('predator')
    expect(guest.species).toBeNull()
  })
  it('responds to public event regions at decisions without acquiring a hidden rival', () => {
    const a = new MassArena(13, 0),
      player = a.addPlayer(origin)
    a.worldEvents.trigger(a, 'golden-rain', { x: origin.x + 1100, y: origin.y })
    for (const [personality, activity] of [
      ['Farmer', 'seek gold'],
      ['Hunter', 'patrol event'],
    ] as const) {
      const brain = new BotBrain(personality, 'normal')
      brain.think(a, player)
      expect(brain.decision.activity).toBe(activity)
      expect(brain.decision.targetId).toBeUndefined()
      expect(brain.nextDecision).toBeGreaterThan(a.tick)
    }
    const b = new MassArena(14, 0),
      survivor = b.addPlayer(origin),
      brain = new BotBrain('Survivor', 'normal')
    b.worldEvents.trigger(b, 'black-hole', { x: origin.x + 85, y: origin.y })
    const escape = brain.think(b, survivor)
    expect(brain.decision.activity).toBe('escape anomaly')
    expect(target(escape).x).toBeLessThan(origin.x)
  })
  it('prefers productive local food, keeps a competitive target and forgets hidden or eaten bodies', () => {
    const world = new MassArena(2, 0),
      p = world.addPlayer(origin),
      brain = new BotBrain('Farmer', 'normal')
    const patch = world.addFood({ x: origin.x + 85, y: origin.y })
    for (let i = 1; i < 14; i++) world.addFood({ x: patch.x + i, y: patch.y })
    world.addFood({ x: origin.x - 85, y: origin.y })
    const hidden = world.addFood({ x: origin.x + tuning.perceptionRadius + 100, y: origin.y })
    brain.think(world, p)
    expect(brain.decision).toMatchObject({ activity: 'forage', targetId: patch.id })
    world.addFood({ x: patch.x - 4, y: patch.y })
    brain.think(world, p)
    expect(brain.decision.targetId).toBe(patch.id)
    const self = cell(p)
    self.x = patch.x
    world.index.update(self)
    world.step()
    expect(world.entities.has(patch.id)).toBe(false)
    brain.think(world, p)
    expect(brain.decision.targetId).not.toBe(patch.id)
    self.x = 9500
    self.y = 9000
    world.index.update(self)
    brain.think(world, p)
    expect(brain.decision.activity).toBe('explore')
    expect(brain.decision.targetId).toBeUndefined()
    expect(world.entities.has(hidden.id)).toBe(true)
  })
  it('flees edible threats, drops shielded or out-of-view prey, and recovers from a corner', () => {
    const world = new MassArena(8, 0),
      p = world.addPlayer(origin, 72),
      brain = new BotBrain('Survivor', 'normal')
    const prey = world.addPlayer({ x: origin.x + 145, y: origin.y }, 40)
    brain.think(world, p)
    expect(brain.decision).toMatchObject({ activity: 'hunt', targetId: cell(prey).id })
    prey.protectedUntil = world.tick + 30
    brain.think(world, p)
    expect(brain.decision.activity).toBe('explore')
    prey.protectedUntil = 0
    world.setPlayerMass(prey.id, 180)
    expect(target(brain.think(world, p)).x).toBeLessThan(origin.x)
    expect(brain.decision.activity).toBe('flee')
    const self = cell(p)
    self.x = self.y = self.radius + 4
    world.index.update(self)
    const inward = target(brain.think(world, p))
    expect(brain.decision.activity).toBe('leave edge')
    expect(inward.x).toBeGreaterThan(self.x)
    expect(inward.y).toBeGreaterThan(self.y)
    const predator = cell(prey)
    predator.x = self.x + 95
    predator.y = self.y + 65
    world.index.update(predator)
    const escape = target(brain.think(world, p))
    expect(brain.decision.activity).toBe('flee')
    expect(Math.hypot(escape.x - self.x, escape.y - self.y)).toBeGreaterThan(250)
    expect(Math.hypot(escape.x - predator.x, escape.y - predator.y)).toBeGreaterThan(150)
  })
  it('walks away from an unreachable wall target and chooses reachable food', () => {
    const world = new MassArena(71, 0),
      player = world.addPlayer({ x: tuning.edgeClearance + 5, y: origin.y })
    world.addFood({ x: 2 * rules.foodRadius, y: origin.y })
    const brain = new BotBrain('Farmer', 'normal')
    brain.think(world, player)
    expect(brain.decision.activity).toBe('explore')
    const reachable = world.addFood({ x: tuning.edgeClearance + 80, y: origin.y })
    brain.think(world, player)
    expect(brain.decision).toMatchObject({ activity: 'forage', targetId: reachable.id })
  })

  it('uses legal split edges, respects cooldown and per-cell mass, then regroups', () => {
    const world = new MassArena(1, 0),
      p = world.addPlayer(origin, 128),
      brain = new BotBrain('Hunter', 'hard')
    const prey = world.addPlayer({ x: origin.x + 137, y: origin.y }, 38)
    p.splitAt = world.tick + 1
    expect(brain.think(world, p).split).toBeUndefined()
    p.splitAt = 0
    world.setPlayerMass(p.id, 72)
    expect(brain.think(world, p).split).toBeUndefined()
    world.setPlayerMass(p.id, 128)
    const defender = world.addPlayer({ x: origin.x + 160, y: origin.y + 35 }, 85)
    for (let i = 0; i < 4; i++) expect(brain.think(world, p).split).toBeUndefined()
    world.removePlayer(defender.id)
    let action = brain.think(world, p)
    for (let i = 0; i < 16 && !action.split; i++) action = brain.think(world, p)
    expect(action.split).toBe(true)
    expect(brain.held().split).toBeUndefined()
    expect(isInputFrame({ v: ARENA_PROTOCOL, seq: 1, ...action })).toBe(true)
    world.step(new Map([[p.id, action]]))
    expect(p.cells.size).toBe(2)
    expect(groupCenter(p).mass).toBe(128)
    expect(brain.think(world, p).split).toBeUndefined()
    world.removePlayer(prey.id)
    const child = [...p.cells][1]!
    child.x += 400
    world.index.update(child)
    expect(brain.think(world, p).steering.mode).toBe('idle')
    expect(brain.decision.activity).toBe('regroup')
  })
  it('avoids an obstructing hazard and only spends mass for an aligned, eligible target', () => {
    const world = new MassArena(5, 0),
      p = world.addPlayer(origin, 120)
    const other = world.addPlayer({ x: origin.x + 280, y: origin.y }, 70)
    const hazard = world.addHazard({ x: origin.x + 130, y: origin.y })
    const farmer = new BotBrain('Farmer', 'normal')
    const detour = target(farmer.think(world, p))
    expect(farmer.decision.activity).toBe('avoid hazard')
    expect(Math.abs(detour.y - origin.y)).toBeGreaterThan(hazard.radius)
    const trickster = new BotBrain('Trickster', 'normal')
    const shot = trickster.think(world, p)
    expect(shot.eject).toBe(true)
    expect(trickster.held().eject).toBeUndefined()
    world.step(new Map([[p.id, shot]]))
    expect(cell(p).mass).toBe(120 - rules.ejectMass)
    for (let i = 0; i < 12; i++) world.step()
    expect(hazard.mass).toBe(rules.hazardMass + rules.ejectMass)
    expect(hazard.x).toBeGreaterThan(origin.x + 130)
    world.setPlayerMass(other.id, 25)
    expect(trickster.think(world, p).eject).toBeUndefined()
  })
  it('changes reaction time and aim across difficulties while preserving physical rules', () => {
    const runs = (['easy', 'normal', 'hard'] as const).map((difficulty) => {
      const world = new MassArena(18, 0),
        p = world.addPlayer(origin)
      const prey = world.addPlayer({ x: origin.x + 220, y: origin.y }, 24),
        brain = new BotBrain('Hunter', difficulty)
      const input = brain.think(world, p),
        aim = target(input)
      expect(isInputFrame({ v: ARENA_PROTOCOL, seq: 1, ...input })).toBe(true)
      expect(cell(p).mass).toBe(rules.startMass)
      return {
        delay: brain.nextDecision,
        error: Math.hypot(aim.x - cell(prey).x, aim.y - cell(prey).y),
      }
    })
    expect(runs[0]!.delay).toBeGreaterThan(runs[1]!.delay)
    expect(runs[1]!.delay).toBeGreaterThan(runs[2]!.delay)
    expect(runs[0]!.error).toBeGreaterThan(runs[1]!.error)
    expect(runs[1]!.error).toBeGreaterThan(runs[2]!.error)
  })
})

describe('room population budget', () => {
  it('stages births, bounds thinking, rotates personalities and retires safely as humans join', () => {
    const world = new MassArena(31, 0),
      bots = new BotPopulation(world, 40, 'normal')
    const inputs = new Map<number, PlayerInput>()
    function advance(humans: Player[], ticks: number) {
      for (let i = 0; i < ticks; i++) {
        const before = bots.members.size
        inputs.clear()
        bots.control(humans, inputs)
        expect(Math.abs(bots.members.size - before)).toBeLessThanOrEqual(1)
        expect(bots.decisionsThisTick).toBeLessThanOrEqual(tuning.maxDecisionsPerTick)
        for (const input of inputs.values())
          expect(isInputFrame({ v: ARENA_PROTOCOL, seq: 1, ...input })).toBe(true)
        world.step(inputs)
      }
    }
    const human = world.addPlayer(origin)
    advance([human], ticksFor(8))
    expect(bots.members.size).toBe(39)
    expect(new Set([...bots.members.values()].map((b) => b.brain.personality)).size).toBe(
      Object.keys(botProfiles).length,
    )
    const humans = [
      human,
      world.addPlayer({ x: 7200, y: 9400 }),
      world.addPlayer({ x: 9400, y: 9200 }),
    ]
    const active = [...bots.members.values()][0]!
    active.brain.lastEncounter = world.tick
    const current = cell(active.player)
    const ally = cell(human)
    ally.x = current.x + 120
    ally.y = current.y
    world.index.update(ally)
    advance(humans, ticksFor(1))
    expect(bots.members.has(active.player.id)).toBe(true)
    expect(bots.members.size).toBe(37)
    expect(bots.retirements).toBe(2)
    expect(bots.observations(new Set([active.player.id, human.id]))).toEqual([
      expect.objectContaining({ id: active.player.id, personality: active.brain.personality }),
    ])
  })
  it('waits after mass deaths, replaces at most one life per adjustment and respawns far from death', () => {
    const world = new MassArena(73, 0),
      bots = new BotPopulation(world, 3, 'easy', 0)
    const inputs = new Map<number, PlayerInput>()
    function tick() {
      inputs.clear()
      bots.control([], inputs)
      world.step(inputs)
    }
    for (let i = 0; i < 15; i++) tick()
    const killer = world.addPlayer(origin, 120),
      old = new Map<number, { x: number; y: number }>()
    for (const { player } of bots.members.values()) {
      const c = cell(player)
      c.x = origin.x
      c.y = origin.y
      world.index.update(c)
      old.set(player.id, { x: c.x, y: c.y })
    }
    world.step()
    expect(bots.living).toBe(0)
    world.removePlayer(killer.id)
    for (let i = 0; i < ticksFor(tuning.respawnSeconds) - 1; i++) tick()
    expect(bots.respawns).toBe(0)
    let lastBirth = -Infinity
    for (let i = 0; i < 25; i++) {
      const before = bots.respawns
      tick()
      if (bots.respawns > before) {
        expect(world.tick - lastBirth).toBeGreaterThanOrEqual(tuning.populationIntervalTicks)
        lastBirth = world.tick
      }
    }
    expect(bots.living).toBe(3)
    for (const { player } of bots.members.values()) {
      const where = old.get(player.id)!
      expect(Math.hypot(cell(player).x - where.x, cell(player).y - where.y)).toBeGreaterThan(
        rules.respawnMinDistance - 100,
      )
    }
  })
})

it.each([
  ['Hunter', 'predator'],
  ['Farmer', 'titan'],
  ['Survivor', 'titan'],
  ['Trickster', 'phantom'],
  ['Opportunist', 'phantom'],
] as const)(
  'lets %s choose a species and spend its real ability against a threat',
  (personality, species) => {
    const arena = new MassArena(33, 0),
      p = arena.addPlayer(origin, 510)
    arena.addPlayer({ x: origin.x + 210, y: origin.y }, 900)
    const brain = new BotBrain(personality, 'normal'),
      choose = brain.think(arena, p)
    expect(choose.evolve).toBe(species)
    arena.step(new Map([[p.id, choose]]))
    const use = brain.think(arena, p)
    expect(use.ability).toBe(true)
    arena.step(new Map([[p.id, use]]))
    expect(p.abilityUntil).toBeGreaterThan(arena.tick)
    expect(brain.held().ability).toBeUndefined()
  },
)

it('refills a depleted wave only when threatened and able to pay', () => {
  const arena = new MassArena(82, 0, 'off')
  const player = arena.addPlayer(origin)
  player.toolCharges.wave = 0
  const brain = new BotBrain('Survivor', 'normal')
  expect(brain.think(arena, player).buyTool).toBeUndefined()
  arena.addPlayer({ x: origin.x + 160, y: origin.y }, 120)
  const { cost, uses } = counterTools.wave.pack
  arena.setPlayerMass(player.id, rules.metabolicFloor + cost - 1)
  const poor = brain.think(arena, player)
  expect(poor.buyTool).toBeUndefined()
  expect(poor.tool).toBeUndefined()
  arena.setPlayerMass(player.id, rules.metabolicFloor + cost)
  const decision = brain.think(arena, player)
  expect(decision).toMatchObject({ buyTool: 'wave', tool: 'wave' })
  arena.step(new Map([[player.id, decision]]))
  expect(player.toolCharges.wave).toBe(uses - 1)
  expect(arena.massFlow.toolSpent).toBe(cost)
  expect(brain.held().buyTool).toBeUndefined()
})

it('rebuys and casts its defensive pack from one input when the pack has run out', () => {
  const arena = new MassArena(33, 0),
    p = arena.addPlayer(origin, 420)
  arena.addPlayer({ x: origin.x + 220, y: origin.y }, 900)
  p.species = 'titan'
  p.charges.titan = 0
  const choice = new BotBrain('Survivor', 'normal').think(arena, p)
  expect(choice).toMatchObject({ evolve: 'titan', ability: true })
  arena.step(new Map([[p.id, choice]]))
  const { charges, cost } = speciesRules.titan.ability
  expect(p.charges.titan).toBe(charges - 1)
  expect(arena.massFlow.abilitySpent).toBe(cost)
  expect(p.abilityUntil).toBeGreaterThan(arena.tick)
})

it('drops a previously observed target on the next decision when it phases', () => {
  const a = new MassArena(44, 0),
    bot = a.addPlayer(origin, 650),
    prey = a.addPlayer({ x: origin.x + 180, y: origin.y }, 500)
  a.setPlayerMass(prey.id, 310)
  const brain = new BotBrain('Hunter', 'normal')
  brain.think(a, bot)
  expect(brain.decision.targetId).toBe(cell(prey).id)
  a.step(new Map([[prey.id, { steering: { mode: 'idle' }, evolve: 'phantom', ability: true }]]))
  const hidden = brain.think(a, bot)
  expect(brain.decision.targetId).not.toBe(cell(prey).id)
  expect(hidden.split).toBeUndefined()
  expect(brain.decision.activity).toBe('explore')
})
