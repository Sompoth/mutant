import { describe, expect, it } from 'vitest'
import { arenaConfig as rules } from '@mutant-io/game-config'
import {
  Arena,
  absorptionVerdict,
  hazardAngle,
  idleInput,
  radiusForMass,
  type Cell,
  type Player,
} from '../src/index.js'

const at = { x: 3000, y: 3000 }
function cell(player: Player) {
  const [c] = player.cells
  if (!c) throw new Error('Expected a living cell')
  return c
}
function place(arena: Arena, c: Cell, distance: number, from: Cell) {
  c.x = from.x + distance
  c.y = from.y
  c.vx = c.vy = c.impulseX = c.impulseY = 0
  arena.index.update(c)
}
function liveMass(arena: Arena) {
  let mass = 0
  for (const e of arena.entities.values()) mass += e.mass
  return mass
}
/** A world with a large attacker and a smaller rival, both unshielded. */
function duel(attackerMass = 400, targetMass = 100) {
  const arena = new Arena(5, 0)
  const hunter = arena.addPlayer(at, attackerMass)
  const prey = arena.addPlayer({ x: at.x + 600, y: at.y }, targetMass)
  hunter.protectedUntil = prey.protectedUntil = 0
  return { arena, hunter, prey, a: cell(hunter), b: cell(prey) }
}

describe('baseline absorption rule', () => {
  it('needs 1.25 × the individual cell mass and centre distance within R − 0.35 r', () => {
    const { arena, a, b } = duel(125, 100)
    const reach = a.radius - b.radius * rules.consumeDepth
    place(arena, b, reach, a)
    expect(absorptionVerdict(arena, a, b)).toMatchObject({ reason: undefined, requiredRatio: 1.25 })
    place(arena, b, reach + 0.01, a)
    expect(absorptionVerdict(arena, a, b).reason).toBe('distance')
    const lighter = duel(124.9, 100)
    place(lighter.arena, lighter.b, 1, lighter.a)
    expect(absorptionVerdict(lighter.arena, lighter.a, lighter.b).reason).toBe('mass-ratio')
  })

  it('compares single cells, not the combined mass of a split owner', () => {
    const { arena, hunter, a, b } = duel(220, 100)
    arena.step(new Map([[hunter.id, { ...idleInput, split: true }]]))
    expect(hunter.cells.size).toBe(2)
    for (const piece of hunter.cells) {
      place(arena, b, 1, piece)
      expect(absorptionVerdict(arena, piece, b).reason).toBe('mass-ratio')
    }
    expect(a.mass).toBeCloseTo(110)
  })

  it('respects spawn protection until it expires and defensive forms while active', () => {
    const { arena, prey, a, b } = duel()
    prey.protectedUntil = arena.tick + 2
    place(arena, b, 10, a)
    arena.step()
    expect(arena.entities.has(b.id)).toBe(true)
    arena.step()
    expect(arena.entities.has(b.id)).toBe(false)
    const guarded = duel()
    guarded.prey.species = 'titan'
    guarded.prey.abilityUntil = guarded.arena.tick + 100
    place(guarded.arena, guarded.b, 10, guarded.a)
    expect(absorptionVerdict(guarded.arena, guarded.a, guarded.b).reason).toBe('target-defending')
  })

  it('launches hazard pieces along the travel direction so clients can predict them', () => {
    const { a } = duel()
    a.vx = 0
    a.vy = 50
    expect(hazardAngle(a, { x: 0, y: 0 })).toBeCloseTo(Math.PI / 2)
    a.vy = 0
    expect(hazardAngle(a, { x: a.x - 10, y: a.y })).toBeCloseTo(0)
  })
})

describe('bounded lag compensation for rival absorption', () => {
  /** Tick 1 records the prey inside reach while the hunter is shielded; tick 2 is the test. */
  function rewind(cap: number, now: number, view: number | undefined) {
    const d = duel()
    d.arena.lagCompensationTicks = cap
    d.hunter.protectedUntil = 2
    place(d.arena, d.b, 40, d.a)
    d.arena.step()
    expect(d.arena.entities.has(d.b.id)).toBe(true)
    place(d.arena, d.b, now, d.a)
    const before = liveMass(d.arena) + d.arena.massFlow.decayed
    d.arena.step(
      new Map([[d.hunter.id, { ...idleInput, ...(view === undefined ? {} : { view }) }]]),
    )
    return { ...d, eaten: !d.arena.entities.has(d.b.id), before }
  }

  it('absorbs against the pose the attacker saw while the rival still touches it now', () => {
    const r = rewind(7, 110, 1)
    expect(r.eaten).toBe(true)
    expect(r.arena.lagCompensatedAbsorptions).toBe(1)
    // Exactly one rival transfer; only ordinary excess-mass decay leaves the world.
    expect(r.a.mass).toBeCloseTo(500, 0)
    expect(liveMass(r.arena) + r.arena.massFlow.decayed).toBeCloseTo(r.before, 8)
    expect(r.arena.events.filter((e) => e.kind === 'consume')).toHaveLength(1)
  })

  it('ignores the view without a window, without a reported view, or after an escape', () => {
    expect(rewind(0, 110, 1).eaten).toBe(false)
    expect(rewind(7, 110, undefined).eaten).toBe(false)
    const touching = radiusForMass(400) + radiusForMass(100)
    expect(rewind(7, touching + 1, 1).eaten).toBe(false)
  })

  it('clamps an old view to the window instead of reaching further back', () => {
    const d = duel()
    d.arena.lagCompensationTicks = 2
    d.hunter.protectedUntil = 2
    place(d.arena, d.b, 40, d.a)
    d.arena.step()
    place(d.arena, d.b, 110, d.a)
    for (let i = 0; i < 3; i++) d.arena.step()
    d.arena.step(new Map([[d.hunter.id, { ...idleInput, view: 1 }]]))
    expect(d.arena.entities.has(d.b.id)).toBe(true)
  })

  it('never rewinds into a shielded pose or past a defense raised since', () => {
    const shielded = duel()
    shielded.arena.lagCompensationTicks = 7
    shielded.prey.protectedUntil = 2
    // Inside reach at tick 1 only while the prey is shielded; merely touching afterwards.
    place(shielded.arena, shielded.b, 40, shielded.a)
    shielded.arena.step()
    expect(shielded.arena.entities.has(shielded.b.id)).toBe(true)
    place(shielded.arena, shielded.b, 110, shielded.a)
    shielded.arena.step(new Map([[shielded.hunter.id, { ...idleInput, view: 1 }]]))
    expect(shielded.arena.entities.has(shielded.b.id)).toBe(true)

    const defended = duel()
    defended.arena.lagCompensationTicks = 7
    defended.hunter.protectedUntil = 2
    place(defended.arena, defended.b, 40, defended.a)
    defended.arena.step()
    defended.prey.species = 'titan'
    defended.prey.abilityUntil = defended.arena.tick + 50
    place(defended.arena, defended.b, 110, defended.a)
    defended.arena.step(new Map([[defended.hunter.id, { ...idleInput, view: 1 }]]))
    expect(defended.arena.entities.has(defended.b.id)).toBe(true)
  })
})
