import { describe, expect, it } from 'vitest'
import { arenaConfig as rules, networkConfig } from '@mutant-io/game-config'
import {
  Arena,
  absorptionVerdict,
  hazardAngle,
  idleInput,
  maxTravel,
  radiusForMass,
  rewindTicks,
  type Cell,
  type Player,
  type RivalDecision,
  type PlayerInput,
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

  it.each([
    { mass: 180, protection: 0, eaten: true },
    { mass: 110, protection: 0, eaten: false },
    { mass: 180, protection: 10, eaten: false },
  ])(
    'resolves split launch contact with mass $mass and protection $protection',
    ({ mass, protection, eaten }) => {
      const { arena, hunter, prey, b } = duel(mass, 50)
      const radius = radiusForMass(mass / 2)
      // Both endpoints miss. The launched child crosses the edge of the absorption circle mid-step.
      b.x = at.x + radius + 8
      b.y = at.y + radius - b.radius * rules.consumeDepth - 0.2
      arena.index.update(b)
      prey.protectedUntil = protection
      const before = liveMass(arena)
      arena.step(new Map([[hunter.id, { ...idleInput, split: true }]]))
      const child = [...hunter.cells][1]!
      const reach = radius - b.radius * rules.consumeDepth
      expect(Math.hypot(b.x - child.previousX, b.y - child.previousY)).toBeGreaterThan(reach)
      expect(Math.hypot(b.x - child.x, b.y - child.y)).toBeGreaterThan(reach)
      expect(arena.entities.has(b.id)).toBe(!eaten)
      expect(arena.events.filter((event) => event.kind === 'consume')).toHaveLength(eaten ? 1 : 0)
      expect(hunter.opponentsDefeated).toBe(eaten ? 1 : 0)
      expect(liveMass(arena) + arena.massFlow.decayed).toBeCloseTo(before, 8)
    },
  )

  it('absorbs a grazing rival between two ordinary movement samples', () => {
    const { arena, hunter, prey, a, b } = duel(160, 40)
    const reach = a.radius - b.radius * rules.consumeDepth
    a.vx = 150
    b.x = a.x + 2.5
    b.y = a.y + reach - 0.02
    arena.index.update(b)
    const start = absorptionVerdict(arena, a, b)
    arena.step(new Map([[hunter.id, { steering: { mode: 'direction', x: 1, y: 0 } }]]))
    expect(start.reason).toBe('distance')
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(reach)
    expect(prey.diedAt).toBe(arena.tick)
    expect(hunter.opponentsDefeated).toBe(1)
  })

  it('keeps an already eligible sweep when the attacker picks up food earlier in ID order', () => {
    const arena = new Arena(5, 0, 'off')
    const hunter = arena.addPlayer(at, 160),
      a = cell(hunter)
    arena.addFood({ x: a.x + 20, y: a.y })
    const prey = arena.addPlayer(
      { x: a.x + 10, y: a.y + a.radius - radiusForMass(40) * rules.consumeDepth - 0.1 },
      40,
    )
    a.impulseX = 600
    const decisions: RivalDecision[] = []
    arena.onRivalDecision = (e) => decisions.push(e)
    arena.step()
    expect(decisions[0]).toMatchObject({
      outcome: 'swept',
      current: { reason: 'distance' },
      attacker: { mass: 162 },
    })
    expect(prey.diedAt).toBe(1)
    expect(hunter.cellsEaten).toBe(1)
  })

  it('does not apply food growth retroactively to the flight before collection', () => {
    const arena = new Arena(5, 0, 'off')
    const hunter = arena.addPlayer(at, 180)
    const radius = radiusForMass(90)
    const food = arena.addFood({ x: at.x + radius + 15, y: at.y })
    // The child only meets the 1.25 ratio after it has already passed the rival.
    const prey = arena.addPlayer(
      {
        x: at.x + radius + 8,
        y: at.y + radiusForMass(90 + food.mass) - radiusForMass(73) * rules.consumeDepth - 0.2,
      },
      73,
    )
    arena.step(new Map([[hunter.id, { ...idleInput, split: true }]]))
    expect(arena.entities.has(food.id)).toBe(false)
    expect([...hunter.cells][1]!.mass).toBe(92)
    expect(prey.cells.size).toBe(1)
    expect(hunter.opponentsDefeated).toBe(0)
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
    const decisions: RivalDecision[] = []
    d.arena.onRivalDecision = (e) => {
      if (e.attacker.id === d.a.id) decisions.push(e)
    }
    const before = liveMass(d.arena) + d.arena.massFlow.decayed
    d.arena.step(
      new Map([[d.hunter.id, { ...idleInput, ...(view === undefined ? {} : { view }) }]]),
    )
    return { ...d, eaten: !d.arena.entities.has(d.b.id), before, decisions }
  }

  it('requires a historically eligible attacker even when the current mass and shields allow a duel', () => {
    const r = rewind(7, 110, 1)
    expect(r.eaten).toBe(false)
    expect(r.arena.lagCompensatedAbsorptions).toBe(0)
    expect(liveMass(r.arena) + r.arena.massFlow.decayed).toBeCloseTo(r.before, 8)
    expect(r.decisions[0]).toMatchObject({
      tick: 2,
      endpointCandidate: true,
      outcome: 'rejected',
      current: { reason: 'distance' },
      rewind: { tick: 1, reason: 'attacker-protected' },
    })
  })

  it('ignores the view without a window, without a reported view, or after an escape', () => {
    expect(rewind(0, 110, 1).eaten).toBe(false)
    expect(rewind(7, 110, undefined).eaten).toBe(false)
    const touching = radiusForMass(400) + radiusForMass(100)
    expect(rewind(7, touching + 1, 1).eaten).toBe(false)
  })

  it('rejects an out-of-window view without substituting a newer sample', () => {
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

describe('continuous cell contact and contested prey', () => {
  it('finds a full crossing of two moving discs outside both endpoint buckets', () => {
    const { arena, hunter, prey, a, b } = duel(100, 30)
    a.x = 3130
    b.x = 3270
    arena.index.update(a)
    arena.index.update(b)
    a.impulseX = 4200
    b.impulseX = -4200
    const rows: RivalDecision[] = []
    arena.onRivalDecision = (e) => rows.push(e)
    arena.step()
    expect(rows[0]).toMatchObject({
      outcome: 'swept',
      endpointCandidate: false,
      sweptCandidate: true,
      current: { reason: 'distance' },
    })
    expect(rows[0]!.sweep!.distance).toBeCloseTo(0, 8)
    expect(prey.diedAt).toBe(1)
    expect(hunter.cellsEaten).toBe(1)
  })

  it('uses the time of a reflected wall leg when both endpoints miss a rival', () => {
    const { arena, a, b, hunter } = duel(160, 40)
    a.x = a.radius + 24
    b.x = a.radius
    b.y = a.y + a.radius - b.radius * rules.consumeDepth - 1
    arena.index.update(a)
    arena.index.update(b)
    a.impulseX = -48 * 30
    const rows: RivalDecision[] = []
    arena.onRivalDecision = (e) => rows.push(e)
    arena.step()
    expect(rows[0]).toMatchObject({ outcome: 'swept', current: { reason: 'distance' } })
    expect(a.impulseX).toBeGreaterThan(0)
    expect(hunter.cellsEaten).toBe(1)
  })

  it('does not treat intersecting geometric paths at different times as contact', () => {
    const { arena, a, b, prey } = duel(100, 30)
    place(arena, b, 80, a)
    a.impulseX = b.impulseX = 4200
    arena.step()
    expect(a.x).toBeGreaterThan(b.previousX)
    expect(prey.diedAt).toBeNull()
  })

  it.each(['titan', 'spiky', 'phantom'] as const)(
    'honors %s until the exact expiry tick on either side',
    (species) => {
      for (const guarding of ['hunter', 'prey'] as const) {
        const d = duel(160, 40),
          owner = d[guarding]
        owner.species = species
        owner.abilityUntil = 3
        place(d.arena, d.b, 2, d.a)
        const before = absorptionVerdict(d.arena, d.a, d.b)
        expect(before.requiredRatio).toBe(guarding === 'prey' && species === 'titan' ? 1.5 : 1.25)
        for (let n = 1; n <= 3; n++) {
          d.arena.step()
          expect(d.arena.entities.has(d.b.id)).toBe(n < 3)
        }
      }
    },
  )

  it.each([0, 1, 3, 4, 7])(
    'uses mass then cell ID for competing attacks with %i history ticks',
    (cap) => {
      for (const firstMass of [100, 101]) {
        const d = duel(firstMass, 40)
        d.arena.lagCompensationTicks = cap
        const other = d.arena.addPlayer({ x: d.a.x + 70, y: d.a.y }, 100)
        place(d.arena, d.b, 35, d.a)
        d.arena.step(
          new Map([
            [other.id, { ...idleInput, view: 0 }],
            [d.hunter.id, idleInput],
          ]),
        )
        expect(
          d.arena.events.filter((e) => e.sourceId === d.b.id && e.kind === 'consume'),
        ).toHaveLength(1)
        expect(d.hunter.opponentsDefeated).toBe(1)
        expect(other.opponentsDefeated).toBe(0)
      }
    },
  )
})

/** A pickup made the host discs eligible at the end of tick one after the rival's turn
 * in ID order. Ejection shrinks the hunter before both cells start moving on tick two. */
function witnessedContact(cap: number) {
  const d = duel(100, 40)
  d.arena.lagCompensationTicks = cap
  place(d.arena, d.b, 41.5, d.a)
  for (let n = 0; n < 10; n++) d.arena.addFood(at)
  d.arena.step()
  expect(d.a.mass).toBe(120)
  expect(d.prey.diedAt).toBeNull()
  expect(absorptionVerdict(d.arena, d.a, d.b).reason).toBeUndefined()
  return d
}
function endOfTickContact(cap: number, view: number, contest = false) {
  const d = witnessedContact(cap)
  const moving: PlayerInput = { steering: { mode: 'direction', x: 1, y: 0 } }
  const other = contest ? d.arena.addPlayer({ x: d.b.x + 20, y: d.b.y }, 90) : undefined
  const rows: RivalDecision[] = []
  d.arena.onRivalDecision = (e) => {
    if (e.attacker.id === d.a.id && e.target.id === d.b.id) rows.push(e)
  }
  d.arena.step(
    new Map([
      [d.hunter.id, { ...moving, eject: true, view }],
      [d.prey.id, moving],
    ]),
  )
  return { ...d, other, rows }
}
describe('rewind evidence and fairness', () => {
  it.each([0, 1, 3, 4, 7])(
    'recovers only a genuine same-tick historical contact inside %i ticks',
    (cap) => {
      const d = endOfTickContact(cap, 1)
      expect(d.hunter.opponentsDefeated).toBe(cap ? 1 : 0)
      expect(d.arena.lagCompensatedAbsorptions).toBe(cap ? 1 : 0)
      expect(d.rows[0]).toMatchObject({
        outcome: cap ? 'historical' : 'rejected',
        current: { reason: 'distance' },
      })
      if (cap) expect(d.rows[0]!.rewind!.historical!.reason).toBeUndefined()
    },
  )
  it('resolves a deferred pair as a current contact when later food growth brings it into reach', () => {
    const d = witnessedContact(3)
    for (let n = 0; n < 12; n++) d.arena.addFood(at)
    const rows: RivalDecision[] = []
    d.arena.onRivalDecision = (e) => {
      if (e.target.id === d.b.id) rows.push(e)
    }
    const moving: PlayerInput = { steering: { mode: 'direction', x: 1, y: 0 } }
    d.arena.step(
      new Map([
        [d.hunter.id, { ...moving, eject: true, view: 1 }],
        [d.prey.id, moving],
      ]),
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ outcome: 'endpoint', current: { reason: undefined } })
    expect(rows[0]?.rewind).toBeUndefined()
    expect(d.arena.lagCompensatedAbsorptions).toBe(0)
    expect(d.hunter.cellsEaten).toBe(1)
  })
  it('gives a competing live contact priority over a valid older one', () => {
    const d = endOfTickContact(7, 1, true)
    expect(d.rows[0]?.outcome).toBe('superseded')
    expect(d.other?.opponentsDefeated).toBe(1)
    expect(d.hunter.opponentsDefeated).toBe(0)
    expect(d.arena.lagCompensatedAbsorptions).toBe(0)
    expect(
      d.arena.events.filter((e) => e.sourceId === d.b.id && e.kind === 'consume'),
    ).toHaveLength(1)
  })
  it.each([-1, 0, 2, 3, 1.5])(
    'does not round or clamp an unearned view %s into a valid contact',
    (view) => {
      const d = endOfTickContact(1, view)
      expect(d.prey.diedAt).toBeNull()
      expect(d.rows[0]?.rewind?.reason).toBe('outside-window')
    },
  )
  it.each([
    [400, 400],
    [400, 330],
  ])(
    'rejects a rival viewed at mass %i against %i even if current cells qualify',
    (hunterMass, viewed) => {
      const d = duel(hunterMass, viewed)
      d.arena.lagCompensationTicks = 7
      place(d.arena, d.b, 5, d.a)
      d.arena.step()
      expect(d.prey.diedAt).toBeNull()
      d.arena.setPlayerMass(d.prey.id, 100)
      place(d.arena, d.b, 110, d.a)
      const rows: RivalDecision[] = []
      d.arena.onRivalDecision = (e) => rows.push(e)
      d.arena.step(new Map([[d.hunter.id, { ...idleInput, view: 1 }]]))
      expect(d.prey.diedAt).toBeNull()
      expect(rows.find((e) => e.attacker.id === d.a.id)?.rewind?.reason).toBe('mass-ratio')
    },
  )
  it('uses the attacker mass on its own screen, not its mass at the viewed tick', () => {
    const d = duel(90, 100)
    d.arena.lagCompensationTicks = 7
    place(d.arena, d.b, 5, d.a)
    d.arena.step()
    d.arena.setPlayerMass(d.hunter.id, 400)
    place(d.arena, d.b, 110, d.a)
    const rows: RivalDecision[] = []
    d.arena.onRivalDecision = (e) => rows.push(e)
    d.arena.step(new Map([[d.hunter.id, { ...idleInput, view: 1 }]]))
    expect(rows.find((e) => e.attacker.id === d.a.id)?.outcome).toBe('historical')
    expect(d.prey.diedAt).not.toBeNull()
    expect(d.arena.lagCompensatedAbsorptions).toBe(1)
  })
})

describe('escape, protection and entity continuity across the history window', () => {
  function useHistory(d: ReturnType<typeof witnessedContact>) {
    const rows: RivalDecision[] = []
    d.arena.onRivalDecision = (e) => {
      if (e.attacker.owner === d.hunter.id && e.target.owner === d.prey.id) rows.push(e)
    }
    d.arena.step(new Map([[d.hunter.id, { ...idleInput, view: 1 }]]))
    return rows
  }
  it('absorbs a defender pulling away while it still touches the attacker', () => {
    const d = witnessedContact(7)
    place(d.arena, d.b, 45, d.a)
    const row = useHistory(d)[0]!
    expect(row.current.reason).toBe('distance')
    expect(row).toMatchObject({ outcome: 'historical', rewind: { tick: 1 } })
    expect(row.rewind?.reason).toBeUndefined()
    expect(d.prey.diedAt).not.toBeNull()
    expect(d.arena.lagCompensatedAbsorptions).toBe(1)
  })
  it('absorbs a defender that broke contact by ordinary travel since the attacker saw it covered', () => {
    const d = witnessedContact(7)
    // Outside the present broad phase: only the attacker's view tick finds it.
    place(d.arena, d.b, d.a.radius + d.b.radius + 1, d.a)
    const row = useHistory(d)[0]!
    expect(row).toMatchObject({ outcome: 'historical', rewind: { tick: 1 } })
    expect(d.prey.diedAt).not.toBeNull()
    expect(d.arena.lagCompensatedAbsorptions).toBe(1)
  })
  it('takes the attacker from its own recent host poses when the host ran it past its prediction', () => {
    const d = duel()
    d.arena.lagCompensationTicks = 30
    const reach = d.a.radius - d.b.radius * rules.consumeDepth
    const origin = { x: d.a.x, y: d.a.y }
    const put = (c: Cell, x: number, y: number) => {
      c.x = c.previousX = origin.x + x
      c.y = c.previousY = origin.y + y
      c.vx = c.vy = c.impulseX = c.impulseY = 0
      d.arena.index.update(c)
    }
    // Tick 1, the attacker's view: the rival is just outside reach.
    put(d.b, reach + 15, 0)
    d.arena.step()
    // Tick 2: the host's attacker covers where the rival was seen; the rival has moved on.
    put(d.a, 20, 0)
    put(d.b, reach + 60, 0)
    d.arena.step()
    // Tick 3: repeated steering carried the attacker past that pose.
    put(d.a, 20, 70)
    const rows: RivalDecision[] = []
    d.arena.onRivalDecision = (e) => {
      if (e.attacker.id === d.a.id && e.target.id === d.b.id) rows.push(e)
    }
    d.arena.step(new Map([[d.hunter.id, { ...idleInput, view: 1 }]]))
    expect(rows[0]).toMatchObject({ outcome: 'historical', rewind: { tick: 1 } })
    expect(d.prey.diedAt).not.toBeNull()
    expect(rewindTicks(networkConfig.attackerPoseToleranceMs)).toBeGreaterThanOrEqual(2)
  })
  it.each([
    ['judges the view of a command retired against a held step', [1], 'historical'],
    ['refuses the same claim without the retired view', [], 'rejected'],
  ] as const)('%s', (_, lateViews, outcome) => {
    const d = duel()
    d.arena.lagCompensationTicks = 30
    const reach = d.a.radius - d.b.radius * rules.consumeDepth
    const origin = { x: d.a.x, y: d.a.y }
    const put = (c: Cell, x: number, y: number) => {
      c.x = c.previousX = origin.x + x
      c.y = c.previousY = origin.y + y
      c.vx = c.vy = c.impulseX = c.impulseY = 0
      d.arena.index.update(c)
    }
    // Tick 1, the view of the retired command: the rival is just outside reach.
    put(d.b, reach + 15, 0)
    d.arena.step()
    // Tick 2, the next command's view: the attacker covers the seen pose, the rival has fled.
    put(d.a, 20, 0)
    put(d.b, reach + 60, 0)
    d.arena.step()
    put(d.a, 20, 30)
    const rows: RivalDecision[] = []
    d.arena.onRivalDecision = (e) => {
      if (e.attacker.id === d.a.id && e.target.id === d.b.id) rows.push(e)
    }
    d.arena.step(new Map([[d.hunter.id, { ...idleInput, view: 2, lateViews }]]))
    expect(rows[0]?.outcome).toBe(outcome)
    expect(d.prey.diedAt === null).toBe(outcome === 'rejected')
  })
  it('refuses a defender that moved farther than ordinary travel allows since the view', () => {
    const d = witnessedContact(7)
    const now = d.arena.tick + 1
    place(d.arena, d.b, d.a.radius + d.b.radius + maxTravel(now - 1) + 5, d.a)
    for (const row of useHistory(d)) expect(row.rewind?.reason).toBe('escaped')
    expect(d.prey.diedAt).toBeNull()
    expect(d.arena.lagCompensatedAbsorptions).toBe(0)
  })
  it('refuses a view taken in an earlier life of the attacker', () => {
    const d = witnessedContact(7)
    d.hunter.bornAt = d.arena.tick
    place(d.arena, d.b, 45, d.a)
    expect(useHistory(d)[0]?.rewind?.reason).toBe('lifecycle')
    expect(d.prey.diedAt).toBeNull()
  })
  it.each(['shield', 'titan', 'phantom'] as const)(
    'refuses an intervening %s that has since expired',
    (kind) => {
      const d = witnessedContact(7)
      place(d.arena, d.b, 50, d.a)
      if (kind === 'shield') d.prey.protectedUntil = 3
      else {
        d.prey.species = kind
        d.prey.abilityUntil = 3
      }
      d.arena.step()
      place(d.arena, d.b, 45, d.a)
      const row = useHistory(d)[0]!
      expect(row.rewind?.reason).toBe(
        kind === 'shield'
          ? 'target-protected'
          : kind === 'phantom'
            ? 'target-phased'
            : 'target-defending',
      )
      expect(d.prey.diedAt).toBeNull()
    },
  )
  it('judges a parent that split since the view by its current mass and pose', () => {
    const d = witnessedContact(7)
    place(d.arena, d.b, 150, d.a)
    d.arena.step(
      new Map([[d.hunter.id, { steering: { mode: 'direction', x: -1, y: 0 }, split: true }]]),
    )
    d.arena.setPlayerMass(d.hunter.id, 240)
    d.a.vx = d.a.vy = 0
    place(d.arena, d.b, 50, d.a)
    const row = useHistory(d).find((e) => e.attacker.id === d.a.id)
    const { x, y, mass } = row!.attacker
    expect(mass).toBeLessThan(240)
    expect(row?.rewind?.samples?.attacker).toMatchObject({ x, y, mass })
    expect(row?.rewind?.historical?.distance).toBeCloseTo(
      Math.hypot(x - row!.rewind!.samples!.target.x, y - row!.rewind!.samples!.target.y),
      8,
    )
  })
  it('cannot transfer a contact to a respawned rival with the same owner', () => {
    const d = witnessedContact(7)
    d.arena.step()
    expect(d.prey.diedAt).toBe(2)
    expect(d.arena.respawn(d.prey.id)).toBe(true)
    const next = cell(d.prey)
    expect(next.id).toBeGreaterThan(d.b.id)
    place(d.arena, next, 60, d.a)
    expect(useHistory(d)[0]?.rewind?.reason).toBe('lifecycle')
    expect(d.prey.diedAt).toBeNull()
    expect(d.hunter.opponentsDefeated).toBe(1)
  })
})
