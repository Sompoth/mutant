import { describe, expect, it } from 'vitest'
import { arenaConfig as rules, gameModes } from '@mutant-io/game-config'
import {
  Arena,
  groupCenter,
  idleInput,
  radiusForMass,
  ticksFor,
  type Player,
  type PlayerInput,
} from '../src/index.js'

const origin = { x: 1000, y: 1000 }
const split: PlayerInput = { ...idleInput, split: true }
const eject: PlayerInput = { ...idleInput, eject: true }
const right: PlayerInput = { steering: { mode: 'direction', x: 1, y: 0 } }

function run(arena: Arena, ticks: number, player?: Player, input: PlayerInput = idleInput) {
  const inputs = player && new Map([[player.id, input]])
  for (let i = 0; i < ticks; i++) arena.step(inputs)
}

function firstCell(player: Player) {
  const [cell] = player.cells
  if (!cell) throw new Error('Expected a living cell')
  return cell
}

function checkMass(arena: Arena) {
  let mass = 0
  for (const entity of arena.entities.values()) mass += entity.mass
  const {
    spawned,
    adjusted,
    decayed,
    expired,
    departed,
    abilitySpent,
    toolSpent,
    capped,
    boosted,
  } = arena.massFlow
  expect(mass).toBeCloseTo(
    spawned + adjusted + boosted - decayed - expired - departed - abilitySpent - toolSpent - capped,
    8,
  )
}

describe('movement, mass and bounds', () => {
  it('accelerates, brakes on neutral without reversing, and gives heavier cells a lower top speed', () => {
    const speeds = [40, 160].map((mass) => {
      const arena = new Arena(7, 0)
      const player = arena.addPlayer(origin, mass)
      const cell = firstCell(player)
      run(arena, 1, player, right)
      const firstSpeed = cell.vx
      run(arena, 20, player, right)
      expect(cell.vx).toBeGreaterThan(firstSpeed)
      const top = cell.vx
      for (let i = 0; i < 12; i++) {
        const x = cell.x
        arena.step()
        expect(cell.x).toBeGreaterThanOrEqual(x)
        expect(cell.y).toBe(origin.y)
      }
      expect(cell.vx).toBe(0)
      return top
    })
    expect(speeds[0]!).toBeGreaterThan(speeds[1]!)
  })

  it('stops inside the target dead zone and safely handles invalid input', () => {
    const arena = new Arena(9, 0)
    const player = arena.addPlayer(origin)
    const cell = firstCell(player)
    const target = { mode: 'target' as const, x: origin.x + 170, y: origin.y }
    run(arena, 50, player, { steering: target })
    expect(Math.abs(cell.x - target.x)).toBeLessThanOrEqual(rules.targetDeadZone + 1e-6)
    const x = cell.x
    run(arena, 12, player, { steering: { mode: 'direction', x: Infinity, y: NaN } })
    expect(cell.x).toBe(x)
    for (const invalid of [0, -1, NaN, Infinity, Number.MAX_VALUE]) {
      expect(() => arena.addPlayer(origin, invalid)).toThrow()
      expect(arena.setPlayerMass(player.id, invalid)).toBe(false)
    }
    expect(() => arena.addFood({ x: NaN, y: 0 })).toThrow()
    expect(() => new Arena(-1)).toThrow()
    expect(() => new Arena(7, -1)).toThrow()
    checkMass(arena)
  })

  it('confines the entire disc at the boundary after movement and growth', () => {
    const arena = new Arena(1, 0)
    const player = arena.addPlayer({ x: rules.size, y: 0 })
    const cell = firstCell(player)
    run(arena, 1, player, { steering: { mode: 'direction', x: 1, y: -1 } })
    expect(cell.vx).toBeLessThan(0)
    expect(cell.vy).toBeGreaterThan(0)
    expect(cell.x + cell.radius).toBeLessThan(rules.size)
    expect(cell.y - cell.radius).toBeGreaterThan(0)
    const beforeFood = cell.mass
    arena.addFood(cell)
    arena.step()
    expect(cell.mass).toBe(beforeFood + rules.foodMass)
    expect(cell.radius).toBeCloseTo(Math.sqrt(cell.mass) * rules.radiusPerSqrtMass)
    expect(cell.x + cell.radius).toBeLessThanOrEqual(rules.size)
    expect(cell.y - cell.radius).toBeGreaterThanOrEqual(0)
    checkMass(arena)
  })

  it('keeps tiny positive spawn masses finite and admits only transfers that fit inside the arena', () => {
    const arena = new Arena(21, 0)
    const tiny = arena.addPlayer(origin, Number.MIN_VALUE)
    run(arena, 2, tiny, right)
    expect(Number.isFinite(firstCell(tiny).x)).toBe(true)
    expect(Number.isFinite(firstCell(tiny).y)).toBe(true)
    const center = { x: rules.size / 2, y: rules.size / 2 }
    const capacity = (rules.size / (2 * rules.radiusPerSqrtMass)) ** 2
    const giant = arena.addPlayer(center, capacity)
    const prey = arena.addPlayer(center, capacity / 2)
    arena.step()
    expect(prey.cells.size).toBe(1)
    expect(firstCell(giant).radius).toBeLessThanOrEqual(rules.size / 2)
    checkMass(arena)
  })

  it('charges metabolism once per life-second, equally for split and whole organisms, down to the floor', () => {
    const arena = new Arena(47, 0)
    const whole = arena.addPlayer(origin, 40)
    const divided = arena.addPlayer({ x: 3000, y: 3000 }, 40)
    const atFloor = arena.addPlayer({ x: 6000, y: 6000 }, rules.metabolicFloor + 0.02)
    const tiny = arena.addPlayer({ x: 9000, y: 9000 }, 3)
    run(arena, 1, divided, split)
    run(arena, ticksFor(1) - 2)
    expect(arena.massFlow.decayed).toBe(0)
    for (let second = 1; second <= 3; second++) {
      run(arena, second === 1 ? 1 : ticksFor(1))
      const expected = 40 * (1 - rules.metabolicRatePerSecond) ** second
      expect(groupCenter(whole).mass).toBeCloseTo(expected, 9)
      expect(groupCenter(divided).mass).toBeCloseTo(expected, 9)
      expect([...divided.cells].every((c) => Math.abs(c.mass - expected / 2) < 1e-8)).toBe(true)
      expect(groupCenter(atFloor).mass).toBeCloseTo(rules.metabolicFloor, 10)
      expect(groupCenter(tiny).mass).toBe(3)
      checkMass(arena)
    }
  })

  it('charges extra decay on oversized cells between metabolic charges and replaces food within budget', () => {
    const arena = new Arena(1, rules.foodPerTick + 2)
    const player = arena.addPlayer(origin, rules.decayAboveMass + 100)
    const cell = firstCell(player)
    const pellet = arena.addFood(cell)
    arena.step()
    expect(arena.entities.has(pellet.id)).toBe(false)
    expect(arena.foodCount).toBe(rules.foodPerTick)
    expect(arena.massFlow.decayed).toBeGreaterThan(0)
    expect(cell.mass).toBeCloseTo(
      rules.decayAboveMass + 100 + rules.foodMass - arena.massFlow.decayed,
    )
    arena.step()
    expect(arena.foodCount).toBe(arena.foodTarget)
    expect(arena.setPlayerMass(player.id, 40)).toBe(true)
    const decayed = arena.massFlow.decayed
    arena.step()
    expect(arena.massFlow.decayed).toBe(decayed)
    checkMass(arena)
  })
})

describe('stable per-cell consumption', () => {
  it('requires the configured ratio and penetration and admits the exact mass threshold', () => {
    function survives(mass: number, distance: number) {
      const arena = new Arena(1, 0)
      arena.addPlayer(origin, mass)
      const target = arena.addPlayer({ x: origin.x + distance, y: origin.y }, 32)
      arena.step()
      checkMass(arena)
      return target.cells.size > 0
    }
    const threshold = 32 * rules.consumeRatio
    const overlap = radiusForMass(threshold) - radiusForMass(32) * rules.consumeDepth
    expect(survives(threshold - 0.01, 0)).toBe(true)
    expect(survives(threshold, overlap + 0.1)).toBe(true)
    expect(survives(threshold, overlap - 0.1)).toBe(false)
  })

  it('uses each attacking cell individually and preserves life until the last cell is lost', () => {
    const arena = new Arena(5, 0)
    const player = arena.addPlayer(origin, 80)
    run(arena, 1, player, split)
    run(arena, 5)
    const parent = firstCell(player)
    const other = arena.addPlayer(parent, 47)
    arena.step()
    expect(player.cells.size).toBe(2)
    expect(other.cells.size).toBe(1)
    arena.setPlayerMass(other.id, 60)
    arena.step()
    expect(player.cells.size).toBe(1)
    expect(player.diedAt).toBeNull()
    arena.addPlayer(firstCell(player), 150)
    arena.step()
    expect(player.diedAt).toBe(arena.tick)
    checkMass(arena)
  })

  it.each([
    [40, 40, 0],
    [40, 45, 1],
  ])('resolves contested food by mass then ID (%i, %i)', (a, b, winner) => {
    const arena = new Arena(11, 0)
    const players = [
      arena.addPlayer({ x: origin.x - 10, y: origin.y }, a),
      arena.addPlayer({ x: origin.x + 10, y: origin.y }, b),
    ]
    const food = arena.addFood(origin)
    arena.step()
    expect(players[winner]!.foodEaten).toBe(1)
    expect(players[1 - winner]!.foodEaten).toBe(0)
    expect(arena.entities.has(food.id)).toBe(false)
    expect(arena.index.query(900, 900, 1100, 1100)).not.toContain(food)
    checkMass(arena)
  })

  it('awards a contested opponent to exactly one attacker', () => {
    const arena = new Arena(3, 0)
    const a = arena.addPlayer({ x: origin.x - 10, y: origin.y }, 40)
    const b = arena.addPlayer({ x: origin.x + 10, y: origin.y }, 40)
    arena.addPlayer(origin, 12)
    arena.step()
    expect([a.cellsEaten, b.cellsEaten]).toEqual([1, 0])
    checkMass(arena)
  })
})

describe('actions and life cycle', () => {
  it('splits only eligible starting cells, respects cooldown and launches toward the last aim', () => {
    const arena = new Arena(2, 0)
    const player = arena.addPlayer(origin, 100)
    run(arena, 1, player, { split: true, steering: { mode: 'direction', x: 0, y: -1 } })
    const [parent, child] = [...player.cells]
    expect(player.cells.size).toBe(2)
    expect(child!.mass).toBe(50)
    expect(child!.y).toBeLessThan(parent!.y)
    expect(child!.impulseY).toBeLessThan(0)
    run(arena, ticksFor(rules.splitCooldown) - 1, player, split)
    expect(player.cells.size).toBe(2)
    run(arena, 1, player, split)
    expect(player.cells.size).toBe(4)
    run(arena, ticksFor(rules.splitCooldown), player, split)
    expect(player.cells.size).toBe(4)
    expect(groupCenter(player).mass).toBe(100)
    checkMass(arena)
  })

  it('separates siblings before the size-dependent cooldown then naturally regroups and merges', () => {
    for (const mass of [40, 160]) {
      const arena = new Arena(2, 0)
      const player = arena.addPlayer(origin, mass)
      const original = firstCell(player)
      run(arena, 1, player, split)
      const deadline = 1 + ticksFor(rules.mergeBase + Math.sqrt(mass) * rules.mergePerSqrtMass)
      expect(original.mergeAt).toBe(deadline)
      run(arena, deadline - arena.tick - 1)
      const [a, b] = [...player.cells]
      expect(b).toBeDefined()
      expect(Math.hypot(a!.x - b!.x, a!.y - b!.y)).toBeGreaterThan(original.radius)
      run(arena, ticksFor(3))
      expect([...player.cells]).toEqual([original])
      expect(original.mass).toBeCloseTo(mass - arena.massFlow.decayed, 9)
      checkMass(arena)
    }
  })

  it('ejects once per eligible source, applies drag, and expires unclaimed mass', () => {
    const arena = new Arena(9, 0)
    const player = arena.addPlayer(origin)
    run(arena, 1, player, eject)
    const [pellet] = arena.pellets
    expect(firstCell(player).mass).toBe(rules.startMass - rules.ejectMass)
    expect(pellet!.x).toBeGreaterThan(pellet!.previousX)
    const speed = pellet!.vx
    run(arena, 1, player, eject)
    expect(arena.pellets.size).toBe(1)
    expect(pellet!.vx).toBeLessThan(speed)
    arena.setPlayerMass(player.id, rules.ejectMass + rules.ejectMinRemaining - 1)
    run(arena, ticksFor(rules.ejectCooldown) + 1, player, eject)
    expect(arena.pellets.size).toBe(1)
    run(arena, pellet!.expiresAt - arena.tick)
    expect(arena.pellets.size).toBe(0)
    expect(arena.massFlow.expired).toBe(rules.ejectMass)
    checkMass(arena)
  })

  it('prevents immediate self-reabsorption and permits other owners to collect during grace', () => {
    for (const contested of [false, true]) {
      const arena = new Arena(8, 0)
      const player = arena.addPlayer({ x: rules.size, y: origin.y })
      run(arena, 1, player, eject)
      const [pellet] = arena.pellets
      if (contested) {
        const rival = arena.addPlayer(pellet!, 32)
        arena.step()
        expect(firstCell(rival).mass).toBe(32 + rules.ejectMass)
      } else {
        expect(pellet!.vx).toBeLessThan(0)
        run(arena, pellet!.edibleByOwnerAt - arena.tick - 1)
        expect(arena.pellets.size).toBe(1)
        const own = firstCell(player)
        own.x = pellet!.x
        arena.index.update(own)
        arena.step()
        expect(own.mass).toBeCloseTo(rules.startMass - arena.massFlow.decayed, 9)
      }
      expect(arena.pellets.size).toBe(0)
      checkMass(arena)
    }
  })

  it('fractures an eligible cell on contact, conserves mass and leaves smaller visitors alone', () => {
    for (const mass of [rules.hazardMinMass - 1, rules.hazardMinMass]) {
      const arena = new Arena(10, 0)
      const player = arena.addPlayer(origin, mass)
      const hazard = arena.addHazard(firstCell(player))
      arena.step()
      expect(player.cells.size).toBe(mass < rules.hazardMinMass ? 1 : rules.hazardPieces)
      const eaten = mass >= rules.hazardMinMass
      expect(arena.entities.has(hazard.id)).toBe(!eaten)
      expect(arena.hazards.size).toBe(1)
      expect(groupCenter(player).mass).toBe(mass + (eaten ? rules.hazardMass : 0))
      if (eaten) {
        const [next] = arena.hazards
        expect(Math.hypot(next!.x - hazard.x, next!.y - hazard.y)).toBeGreaterThanOrEqual(
          rules.hazardRelocationDistance,
        )
        expect(
          arena.index.query(origin.x - 60, origin.y - 60, origin.x + 60, origin.y + 60),
        ).not.toContain(hazard)
      }
      checkMass(arena)
    }
  })

  it('bounds splitting and hazard contact at 16 cells without a second debit or cooldown', () => {
    const arena = new Arena(11, 0)
    const player = arena.addPlayer(origin, 2048)
    run(arena, 1 + 3 * ticksFor(rules.splitCooldown), player, split)
    expect(player.cells.size).toBe(rules.maxCells)
    const hazard = arena.addHazard(firstCell(player))
    run(arena, ticksFor(rules.splitCooldown) + 1, player, split)
    expect(player.cells.size).toBe(rules.maxCells)
    expect(arena.entities.has(hazard.id)).toBe(false)
    expect(arena.massFlow.decayed).toBeGreaterThan(0)
    checkMass(arena)
  })

  it('uses only the available slots when a hazard fractures near the cap', () => {
    const arena = new Arena(13, 0)
    const player = arena.addPlayer(origin, 2048)
    run(arena, 1 + 2 * ticksFor(rules.splitCooldown), player, split)
    expect(player.cells.size).toBe(8)
    // Position the fixture's cells in separate buckets so each contact is independent.
    const existing = [...player.cells]
    existing.forEach((cell, i) => {
      cell.x = 1000 + i * 700
      cell.y = 1500
      cell.impulseX = cell.impulseY = 0
      arena.index.update(cell)
    })
    for (const [i, expected] of [11, 14, 16].entries()) {
      const cell = existing[i]!
      arena.addHazard(cell)
      arena.step()
      expect(player.cells.size).toBe(expected)
      checkMass(arena)
    }
  })

  it('sends pellets beyond the old range and moves the first hazard struck in the shot direction', () => {
    const arena = new Arena(19, 0),
      player = arena.addPlayer(origin)
    const hazard = arena.addHazard({ x: origin.x + 300, y: origin.y })
    const behind = arena.addHazard({ x: origin.x + 390, y: origin.y })
    run(arena, 1, player, eject)
    run(arena, ticksFor(2))
    expect(arena.pellets.size).toBe(0)
    expect(hazard.x).toBeGreaterThan(origin.x + 310)
    expect(hazard.y).toBe(origin.y)
    expect(hazard.mass).toBe(rules.hazardMass + rules.ejectMass)
    expect(behind.x).toBe(origin.x + 390)
    run(arena, ticksFor(8))
    const travel = hazard.x - (origin.x + 300)
    expect(travel).toBeGreaterThan(320)
    expect(travel).toBeLessThan(390)
    expect(hazard.vx).toBe(0)
    const eater = arena.addPlayer(hazard, rules.hazardMinMass)
    arena.step()
    expect(groupCenter(eater).mass).toBe(rules.hazardMinMass + rules.hazardMass + rules.ejectMass)
    expect(arena.hazards.size).toBe(2)
    checkMass(arena)
  })

  it('banks an ejected pellet into a hazard and pushes it along the reflected leg', () => {
    const arena = new Arena(2, 0),
      player = arena.addPlayer(origin)
    run(arena, 1, player, eject)
    const pellet = [...arena.pellets][0]!
    const wall = rules.size - pellet.radius
    pellet.x = wall - 4
    pellet.y = 1000
    pellet.vx = rules.ejectImpulse * 0.6
    pellet.vy = rules.ejectImpulse * 0.8
    arena.index.update(pellet)
    const hazard = arena.addHazard({ x: wall - 32, y: pellet.y + 50 })
    arena.step()
    expect(arena.pellets.size).toBe(0)
    expect(hazard.mass).toBe(rules.hazardMass + rules.ejectMass)
    expect(hazard.vx).toBeCloseTo(-0.6 * rules.hazardPush)
    expect(hazard.vy).toBeCloseTo(0.8 * rules.hazardPush)
    checkMass(arena)
  })

  it('carries a moving hazard away from the wall and keeps its tangential momentum and index', () => {
    const arena = new Arena(4, 0)
    const h = arena.addHazard({ x: rules.hazardRadius + 2, y: 1234 })
    h.vx = -300
    h.vy = 120
    arena.step()
    expect(h.x).toBeCloseTo(h.radius + 8)
    expect(h.y).toBeCloseTo(1238)
    expect(h.vx / h.vy).toBeCloseTo(2.5)
    run(arena, 10)
    expect(h.x).toBeGreaterThan(h.radius + 50)
    expect(arena.index.query(0, 1200, 4, 1300)).not.toContain(h)
    expect(arena.index.query(h.x, h.y, h.x, h.y)).toContain(h)
    checkMass(arena)
  })

  it('blocks protected attacks and victims, then clears a shield on a deliberate action', () => {
    const arena = new Arena(49, 0),
      large = arena.addPlayer(origin, 100),
      small = arena.addPlayer(origin, 32)
    large.protectedUntil = arena.tick + 10
    arena.step()
    expect(small.cells.size).toBe(1)
    small.protectedUntil = arena.tick + 10
    run(arena, 1, large, eject)
    expect(large.protectedUntil).toBe(0)
    expect(small.cells.size).toBe(1)
    small.protectedUntil = arena.tick + 1
    arena.step()
    expect(small.cells.size).toBe(0)
  })

  it('respawns only dead players at a clear point, preserves the ticking world and resets life statistics', () => {
    const arena = new Arena(12, 0)
    const player = arena.addPlayer(origin)
    const marker = arena.addHazard({ x: 400, y: 400 })
    expect(arena.respawn(player.id)).toBe(false)
    for (let life = 0; life < 3; life++) {
      const original = firstCell(player)
      arena.addFood(original)
      arena.step()
      expect(player.foodEaten).toBe(1)
      const killer = arena.addPlayer(original, 150)
      arena.step()
      expect(player.cells.size).toBe(0)
      const tick = arena.tick
      expect(arena.respawn(player.id)).toBe(true)
      const born = firstCell(player)
      expect(born.id).toBeGreaterThan(original.id)
      expect(born.mass).toBe(rules.startMass)
      expect(Math.hypot(born.x - original.x, born.y - original.y)).toBeGreaterThanOrEqual(
        rules.respawnMinDistance,
      )
      expect(
        Math.hypot(born.x - firstCell(killer).x, born.y - firstCell(killer).y),
      ).toBeGreaterThan(born.radius + firstCell(killer).radius + rules.spawnClearance)
      expect(arena.entities.get(marker.id)).toBe(marker)
      expect(arena.tick).toBe(tick)
      expect(player.bornAt).toBe(tick)
      expect(player.peakMass).toBe(rules.startMass)
      expect(player.foodEaten).toBe(0)
      checkMass(arena)
    }
  })

  it('samples respawns across the full arena and replays each seeded result', () => {
    const midpoint = rules.size / 2
    function birth(seed: number) {
      const arena = new Arena(seed, 0),
        at = { x: midpoint, y: midpoint },
        p = arena.addPlayer(at)
      arena.addPlayer(at, 100)
      arena.step()
      expect(arena.respawn(p.id)).toBe(true)
      const { x, y } = firstCell(p)
      expect(Math.hypot(x - at.x, y - at.y)).toBeGreaterThanOrEqual(rules.respawnMinDistance)
      return { x, y }
    }
    const quadrants = new Set<string>()
    for (let i = 1; i <= 32; i++) {
      const seed = Math.imul(i, 0x9e3779b9) >>> 0
      const { x, y } = birth(seed)
      expect(birth(seed)).toEqual({ x, y })
      quadrants.add(String(x > midpoint) + String(y > midpoint))
    }
    expect(quadrants.size).toBe(4)
  })

  it('keeps a dead player and the mass budget intact when no safe spawn is found', () => {
    const arena = new Arena(41, 0)
    const player = arena.addPlayer(origin)
    arena.addPlayer(origin, 150)
    arena.step()
    const deathTick = player.diedAt
    // A world with the same seed gives the exact candidate positions for this attempt.
    const candidates = new Arena(41, 0)
    for (let i = 0; i < rules.spawnAttempts; i++) arena.addHazard(candidates.randomPoint())
    expect(arena.respawn(player.id)).toBe(false)
    expect(player.diedAt).toBe(deathTick)
    expect(player.cells.size).toBe(0)
    checkMass(arena)
  })
})

describe('Endless growth boosts', () => {
  it('derives starting mass and cell limits from level and priority, Endless only', async () => {
    const { gameModes, growthBoost, growthRules, priorityFor } = await import(
      '@mutant-io/game-config'
    )
    expect(growthBoost(1, 0)).toEqual({
      level: 1,
      priority: 0,
      startMass: rules.startMass,
      cellMassLimit: growthRules.baseCellMassLimit,
    })
    const high = growthBoost(200, 9)
    expect(high.priority).toBe(5)
    expect(high.startMass).toBe(rules.startMass + 30 + 5 * growthRules.startMassPerPriority)
    expect(high.cellMassLimit).toBe(growthRules.baseCellMassLimit + 1500 + 5 * 250)
    expect(growthBoost(5, 2).startMass).toBeGreaterThan(growthBoost(3, 2).startMass)
    expect(growthBoost(5, 2).cellMassLimit).toBeGreaterThan(growthBoost(5, 1).cellMassLimit)
    expect([0, 499, 500, 1999, 2000, 25_000, 1e9].map(priorityFor)).toEqual([0, 0, 1, 1, 2, 5, 5])
    const boosted = Object.entries(gameModes)
      .filter(([, m]) => m.growthBoosts)
      .map(([id]) => id)
    expect(boosted.sort()).toEqual(['endless', 'private'])
    const duel = new Arena(3, 0, 'off', gameModes['ranked-duel'])
    const equal = duel.addBoostedPlayer(origin, high)
    expect(equal.cellMassLimit).toBeUndefined()
    expect(firstCell(equal).mass).toBe(gameModes['ranked-duel'].startingMass)
  })

  it('trims cells above the owner limit, accounts for it and restarts lives at the boosted mass', () => {
    const arena = new Arena(5, 0)
    const player = arena.addBoostedPlayer(origin, { startMass: 70, cellMassLimit: 500 })
    expect(firstCell(player).mass).toBe(70)
    checkMass(arena)
    arena.setPlayerMass(player.id, 900)
    run(arena, 1, player)
    expect(firstCell(player).mass).toBeLessThanOrEqual(500)
    expect(arena.massFlow.capped).toBeGreaterThan(0)
    checkMass(arena)
    // A split owner may exceed the limit in total, never per cell.
    arena.setPlayerMass(player.id, 480)
    run(arena, 1, player, split)
    expect(player.cells.size).toBe(2)
    arena.setPlayerMass(player.id, 1200)
    run(arena, 1, player)
    for (const cell of player.cells) expect(cell.mass).toBeLessThanOrEqual(500)
    checkMass(arena)
    // A larger rival ends the life; the next one starts at the boosted mass again.
    arena.setPlayerMass(player.id, 60)
    player.protectedUntil = 0
    for (const cell of [...player.cells]) arena.addPlayer(cell, 300)
    run(arena, 1)
    expect(player.cells.size).toBe(0)
    expect(arena.respawn(player.id)).toBe(true)
    expect(firstCell(player).mass).toBe(70)
    expect(player.peakMass).toBe(70)
  })

  it('applies one-time life boosts to a single life and accounts for the extra food mass', () => {
    const arena = new Arena(6, 0)
    const player = arena.addBoostedPlayer(
      origin,
      { startMass: 70, cellMassLimit: 1500 },
      { startMass: 1000, foodGrowth: 3 },
    )
    expect(firstCell(player).mass).toBe(1000)
    expect(player.foodGrowth).toBe(3)
    const cell = firstCell(player)
    const food = arena.addFood({ x: cell.x, y: cell.y })
    run(arena, 1, player)
    expect(arena.entities.has(food.id)).toBe(false)
    expect(arena.massFlow.boosted).toBeCloseTo(food.mass * 2, 8)
    checkMass(arena)
    // The boost does not carry into the next life, and a start above the limit is held to it.
    player.protectedUntil = 0
    for (const c of [...player.cells]) arena.addPlayer(c, 1400)
    run(arena, 1)
    expect(player.cells.size).toBe(0)
    expect(arena.respawn(player.id, undefined, { startMass: 2000 })).toBe(true)
    expect(firstCell(player).mass).toBe(1500)
    expect(player.foodGrowth).toBeUndefined()
    checkMass(arena)
    // Modes without growth boosts ignore life boosts.
    const duel = new Arena(7, 0, 'off', gameModes['ranked-duel'])
    const plain = duel.addBoostedPlayer(
      origin,
      { startMass: 70, cellMassLimit: 1500 },
      { startMass: 1000, foodGrowth: 5 },
    )
    expect(firstCell(plain).mass).toBe(gameModes['ranked-duel'].startingMass)
    expect(plain.foodGrowth).toBeUndefined()
  })
})
