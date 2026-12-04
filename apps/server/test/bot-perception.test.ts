import { describe, expect, it } from 'vitest'
import { botConfig as tuning } from '@mutant-io/game-config'
import { Arena, ticksFor, type Cell, type Player, type PlayerInput } from '@mutant-io/simulation'
import { BotBrain } from '../src/bots/brain.js'
import { BotPerception } from '../src/bots/perception.js'
import { BotPopulation } from '../src/bots/population.js'

const origin = { x: 5100, y: 5100 }
const delay = ticksFor(tuning.perceptionDelaySeconds)
function first(player: Player) {
  return [...player.cells][0]!
}
function put(arena: Arena, c: Cell, x: number, y: number) {
  c.x = c.previousX = x
  c.y = c.previousY = y
  c.vx = c.vy = c.impulseX = c.impulseY = 0
  arena.index.update(c)
}
/** Advance one tick, sampling perception at its start as the room does. */
function tick(arena: Arena, perception: BotPerception, inputs?: Map<number, PlayerInput>) {
  perception.record(arena)
  arena.step(inputs)
}

describe('delayed bot perception', () => {
  it('reports a rival pose exactly the configured delay old and hides newer cells', () => {
    expect(delay).toBeGreaterThan(0)
    const arena = new Arena(31, 0, 'off'),
      rival = arena.addPlayer({ x: 3000, y: 3000 }, 100),
      c = first(rival),
      perception = new BotPerception()
    expect(perception.view(arena)).toBeUndefined()
    expect(perception.rival(arena, c)).toBe(c)
    const poses: number[] = []
    for (let n = 0; n < delay + 3; n++) {
      put(arena, c, 3000 + n * 10, 3000)
      poses[arena.tick] = c.x
      perception.record(arena)
      arena.step()
      put(arena, c, 3000 + n * 10, 3000)
    }
    perception.record(arena)
    expect(perception.view(arena)).toBe(arena.tick - perception.delay)
    expect(perception.rival(arena, c)?.x).toBe(poses[arena.tick - perception.delay])
    const later = arena.addPlayer({ x: 3500, y: 3000 }, 100)
    expect(perception.rival(arena, first(later))).toBeUndefined()
  })

  it('does not flee a threat that arrived within its perception delay, then flees it', () => {
    const arena = new Arena(32, 0, 'off'),
      bot = arena.addPlayer(origin, 60),
      threat = arena.addPlayer({ x: 2000, y: 2000 }, 1200),
      perception = new BotPerception()
    for (let n = 0; n < delay + 2; n++) tick(arena, perception)
    put(arena, first(threat), origin.x + first(threat).radius + 40, origin.y)
    put(arena, first(bot), origin.x, origin.y)
    perception.record(arena)
    const brain = new BotBrain('Survivor', 'normal')
    brain.think(arena, bot, perception)
    expect(brain.decision.activity).not.toBe('flee')
    // The same bot without delayed perception sees the threat immediately.
    const present = new BotBrain('Survivor', 'normal')
    present.think(arena, bot)
    expect(present.decision.activity).toBe('flee')
    for (let n = 0; n < perception.delay; n++) {
      arena.step()
      put(arena, first(threat), origin.x + first(threat).radius + 40, origin.y)
      put(arena, first(bot), origin.x, origin.y)
      perception.record(arena)
    }
    brain.think(arena, bot, perception)
    expect(brain.decision.activity).toBe('flee')
  })

  it('sends the perceived tick with every bot input so the host compensates it like a player', () => {
    const arena = new Arena(33, 0, 'off'),
      human = arena.addPlayer({ x: 2000, y: 2000 }),
      population = new BotPopulation(arena, 3, 'normal', 0)
    const inputs = new Map<number, PlayerInput>()
    for (let n = 0; n < delay + 10; n++) {
      inputs.clear()
      population.control([human], inputs)
      arena.step(inputs)
    }
    inputs.clear()
    population.control([human], inputs)
    const bots = [...population.members.keys()].filter((id) => inputs.has(id))
    expect(bots.length).toBeGreaterThan(0)
    for (const id of bots) expect(inputs.get(id)!.view).toBe(arena.tick - delay)
    expect(inputs.get(human.id)).toBeUndefined()
  })
})
