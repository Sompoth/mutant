import { MassArena } from './mass-arena.js'
import { describe, expect, it } from 'vitest'
import {
  arenaConfig,
  gameModes,
  counterToolIds,
  networkConfig,
  simulationConfig,
  speciesChoices,
} from '@mutant-io/game-config'
import {
  Arena,
  groupCenter,
  idleInput,
  moveCell,
  rewindTicks,
  type ArenaEvent,
  type Player,
  type PlayerInput,
} from '@mutant-io/simulation'
import { ARENA_PROTOCOL, type ArenaSnapshot, type InputFrame } from '@mutant-io/shared'
import { ArenaReplica } from '../../client/src/network/replica.js'
import { InterestView } from '../src/room-snapshot.js'

const right: PlayerInput = { steering: { mode: 'direction', x: 1, y: 0 } }

/**
 * A host and one predicting client joined by an ordered link that delivers each frame `lag`
 * ticks after it is produced. `host` overrides the input the host receives to model divergence.
 */
function link(
  arena: Arena,
  self: Player,
  lag = 6,
  fps: number = simulationConfig.ticksPerSecond,
  snapshotEvery = 1,
) {
  const view = new InterestView(),
    replica = new ArenaReplica(undefined, arena.mode)
  replica.apply(structuredClone(view.frame(arena, self, 0)))
  const queue: { due: number; frame: ArenaSnapshot }[] = []
  const predicted: ArenaEvent[] = []
  const delivered: ArenaEvent[] = []
  let seq = 0,
    rendered = 0
  return {
    replica,
    predicted,
    delivered,
    step(input: PlayerInput = idleInput, host: PlayerInput = input) {
      const frame: InputFrame = { v: ARENA_PROTOCOL, seq: ++seq, ...input }
      expect(replica.predict(frame)).toBe(true)
      predicted.push(...replica.takePredicted())
      arena.step(new Map([[self.id, { ...host }]]))
      view.collect(arena, self, arena.events, seq)
      if (seq % snapshotEvery === 0)
        queue.push({ due: arena.tick + lag, frame: structuredClone(view.frame(arena, self, seq)) })
      while (queue.length && queue[0]!.due <= arena.tick) {
        replica.apply(queue.shift()!.frame)
        delivered.push(...replica.dispatchable)
      }
      replica.stepPredictionTime()
      while ((rendered + 1) * simulationConfig.ticksPerSecond <= seq * fps) {
        rendered++
        replica.clock.advance(1000 / fps)
        const phase = ((rendered * simulationConfig.ticksPerSecond) % fps) / fps
        replica.present(1000 / fps, undefined, phase)
      }
    },
    drain(ticks = lag + 2) {
      for (let i = 0; i < ticks; i++) this.step()
    },
  }
}
function ownMass(replica: ArenaReplica) {
  let mass = 0
  for (const c of replica.displayCells()) mass += replica.visualBody(c).mass
  return mass
}

it('keeps duel predictions inside the selected arena and reconciles an edge split', () => {
  const mode = gameModes['ranked-duel'],
    arena = new MassArena(71, 0, undefined, mode)
  const owner = arena.addPlayer({ x: mode.arenaSize - 40, y: mode.arenaSize / 2 })
  const client = link(arena, owner, 4)
  client.step({ ...right, split: true })
  expect(client.replica.displayCells().size).toBe(2)
  for (let i = 0; i < 15; i++) {
    client.step(right)
    for (const cell of client.replica.displayCells())
      expect(cell.x + cell.radius).toBeLessThanOrEqual(mode.arenaSize + 0.00001)
  }
  client.drain(12)
  expect(client.replica.interactions.size).toBe(0)
  expect(owner.cells.size).toBe(2)
  expect(ownMass(client.replica)).toBeCloseTo(groupCenter(owner).mass, 0)
})

describe('predicted food and pellet absorption', () => {
  it('hides food and plays feedback at once, then confirms without a second effect or mass', () => {
    const arena = new MassArena(3, 0),
      self = arena.addPlayer({ x: 1000, y: 1000 })
    const food = arena.addFood({ x: 1045, y: 1000 })
    const c = link(arena, self)
    let predictedAt = -1,
      hostAt = -1
    for (let i = 0; i < 30 && hostAt < 0; i++) {
      c.step(right)
      if (predictedAt < 0 && c.predicted.some((e) => e.sourceId === food.id)) predictedAt = i
      if (hostAt < 0 && !arena.entities.has(food.id)) hostAt = i
      if (predictedAt >= 0) {
        // Never visible again while pending, even through older frames.
        const r = c.replica.displayCells().values().next().value!
        expect(
          c.replica.world.arena.index
            .query(r.x - 200, r.y - 200, r.x + 200, r.y + 200)
            .some((e) => e.id === food.id),
        ).toBe(false)
      }
    }
    expect(predictedAt).toBeGreaterThanOrEqual(0)
    expect(predictedAt).toBeLessThanOrEqual(hostAt)
    expect(ownMass(c.replica)).toBe(arenaConfig.startMass + food.mass)
    c.drain()
    expect(c.predicted.filter((e) => e.sourceId === food.id)).toHaveLength(1)
    expect(c.delivered.filter((e) => e.sourceId === food.id)).toHaveLength(0)
    expect(c.replica.interactions.size).toBe(0)
    expect(c.replica.interactions.stats.confirmed).toBe(1)
    expect(ownMass(c.replica)).toBeCloseTo(groupCenter(c.replica.world.player).mass, 8)
  })

  it('restores food the host never reached and removes the provisional growth', () => {
    const arena = new MassArena(3, 0),
      self = arena.addPlayer({ x: 1000, y: 1000 })
    const food = arena.addFood({ x: 1045, y: 1000 })
    const c = link(arena, self)
    for (let i = 0; i < 12; i++) c.step(right, idleInput)
    expect(c.predicted.some((e) => e.sourceId === food.id)).toBe(true)
    c.drain(20)
    expect(arena.entities.has(food.id)).toBe(true)
    expect(c.replica.interactions.stats.rejected).toBe(1)
    const shown = c.replica.world.arena.index.query(1000, 960, 1100, 1040)
    expect(shown.some((e) => e.id === food.id)).toBe(true)
    expect(ownMass(c.replica)).toBeCloseTo(groupCenter(c.replica.world.player).mass, 8)
  })
})

describe('predicted rival absorption', () => {
  /**
   * A hunter of mass 160 and prey of mass 40 travel in parallel at the same speed. Every host
   * separation is `gap` units beyond reach but still touching, so only the hunter's view absorbs.
   * Like the session, each host input carries the tick of the rival poses presented on screen.
   */
  function chase(gap: number, lag = 6, hostSteering?: PlayerInput) {
    const arena = new MassArena(1701, 0, 'off')
    arena.lagCompensationTicks = rewindTicks(networkConfig.lagCompensationMs)
    const hunter = arena.addPlayer({ x: 3000, y: 3000 }, 160)
    const prey = arena.addPlayer({ x: 3200, y: 3000 }, 40)
    const a = [...hunter.cells][0]!,
      b = [...prey.cells][0]!
    b.x = b.previousX = a.x + a.radius - arenaConfig.consumeDepth * b.radius + gap
    arena.index.update(b)
    const steady = { ...a }
    for (let i = 0; i < simulationConfig.ticksPerSecond; i++)
      moveCell(steady, right.steering, steady)
    a.vx = b.vx = steady.vx
    const escape: PlayerInput = {
      steering: { mode: 'direction', x: a.vx / arenaConfig.speedAtStartMass, y: 0 },
    }
    const view = new InterestView(),
      replica = new ArenaReplica(undefined, arena.mode)
    replica.apply(structuredClone(view.frame(arena, hunter, 0)))
    const queue: { due: number; frame: ArenaSnapshot }[] = []
    const predicted: ArenaEvent[] = [],
      delivered: ArenaEvent[] = []
    let seq = 0
    return {
      arena,
      hunter,
      prey,
      a,
      b,
      replica,
      predicted,
      delivered,
      step(input: PlayerInput = right) {
        const frame: InputFrame = { v: ARENA_PROTOCOL, seq: ++seq, ...input }
        const seen = replica.presentedTick
        expect(replica.predict(frame)).toBe(true)
        predicted.push(...replica.takePredicted())
        const host = { ...(hostSteering ?? input), ...(seen === undefined ? {} : { view: seen }) }
        arena.step(
          new Map([
            [hunter.id, host],
            [prey.id, escape],
          ]),
        )
        view.collect(arena, hunter, arena.events, seq)
        queue.push({
          due: arena.tick + lag,
          frame: structuredClone(view.frame(arena, hunter, seq)),
        })
        while (queue.length && queue[0]!.due <= arena.tick) {
          replica.apply(queue.shift()!.frame)
          delivered.push(...replica.dispatchable)
        }
        replica.stepPredictionTime()
        replica.clock.advance(1000 / simulationConfig.ticksPerSecond)
        replica.present(1000 / simulationConfig.ticksPerSecond)
      },
    }
  }
  const shown = (c: ReturnType<typeof chase>, id: number) =>
    c.replica.world.arena.index.query(0, 0, 1e5, 1e5).some((e) => e.id === id)

  it.each([3, 6, 10])(
    'eats a fleeing rival as soon as it is covered on screen and confirms it once (%i-tick link)',
    (lag) => {
      const c = chase(12, lag)
      let predictedAt = -1,
        hostAt = -1
      for (let i = 0; i < 60 && hostAt < 0; i++) {
        c.step()
        if (predictedAt < 0 && c.predicted.some((e) => e.kind === 'consume')) predictedAt = i
        if (hostAt < 0 && !c.arena.entities.has(c.b.id)) hostAt = i
        if (predictedAt >= 0) expect(shown(c, c.b.id)).toBe(false)
      }
      expect(predictedAt).toBeGreaterThanOrEqual(0)
      expect(hostAt).toBeGreaterThanOrEqual(0)
      expect(predictedAt).toBeLessThanOrEqual(hostAt)
      expect(c.arena.lagCompensatedAbsorptions).toBe(1)
      expect(c.hunter.opponentsDefeated).toBe(1)
      for (let i = 0; i < lag + 4; i++) c.step()
      expect(c.predicted.filter((e) => e.kind === 'consume' && e.sourceId === c.b.id)).toHaveLength(
        1,
      )
      expect(c.delivered.filter((e) => e.kind === 'consume' && e.sourceId === c.b.id)).toHaveLength(
        0,
      )
      expect(c.replica.interactions.size).toBe(0)
      expect(c.replica.interactions.stats.rejected).toBe(0)
      expect(ownMass(c.replica)).toBeCloseTo(groupCenter(c.replica.world.player).mass, 8)
    },
  )

  it('restores a rival the host never let it reach and withdraws the provisional mass', () => {
    const c = chase(12, 6, idleInput)
    for (let i = 0; i < 40; i++) c.step()
    expect(c.predicted.some((e) => e.kind === 'consume' && e.sourceId === c.b.id)).toBe(true)
    expect(c.arena.entities.has(c.b.id)).toBe(true)
    expect(c.replica.interactions.stats.rejected).toBeGreaterThanOrEqual(1)
    expect(c.replica.interactions.size).toBe(0)
    expect(shown(c, c.b.id)).toBe(true)
    expect(ownMass(c.replica)).toBeCloseTo(groupCenter(c.replica.world.player).mass, 8)
  })

  it('never predicts eating a teammate', () => {
    const c = chase(12, 6)
    c.replica.world.arena.teams.set(c.hunter.id, 1)
    c.replica.world.arena.teams.set(c.prey.id, 1)
    for (let i = 0; i < 30; i++) c.step()
    expect(c.predicted.some((e) => e.kind === 'consume')).toBe(false)
  })
})

describe('predicted ejection', () => {
  it.each(['cursor steering', 'independent cursor', 'direction only', 'cursor on cell'] as const)(
    'matches each separated cell launch on host and predictor with %s',
    (mode) => {
      const arena = new MassArena(6, 0),
        owner = arena.addPlayer({ x: 1800, y: 1800 }, 200)
      arena.step(new Map([[owner.id, { ...right, split: true }]]))
      const origins = [...owner.cells].sort((a, b) => a.id - b.id)
      for (const [i, c] of origins.entries()) {
        c.x = c.previousX = 1700 + i * 200
        c.y = c.previousY = 1800
        c.vx = c.vy = c.impulseX = c.impulseY = 0
        arena.index.update(c)
      }
      const points = origins.map((c) => ({ x: c.x, y: c.y }))
      const cursor = mode === 'cursor on cell' ? points[0]! : { x: 1800, y: 1500 }
      const input: PlayerInput =
        mode === 'cursor steering'
          ? { steering: { mode: 'target', ...cursor }, eject: true }
          : { ...right, eject: true, ...(mode === 'direction only' ? {} : { ejectTarget: cursor }) }
      const conn = link(arena, owner)
      conn.step(input)
      const hosts = [...arena.pellets],
        previews = conn.replica.previewCells().filter((p) => p.kind === 'pellet')
      expect(hosts).toHaveLength(2)
      expect(previews).toHaveLength(2)
      for (const [i, p] of points.entries()) {
        const angle =
          mode === 'direction only' || (p.x === cursor.x && p.y === cursor.y)
            ? 0
            : Math.atan2(cursor.y - p.y, cursor.x - p.x)
        for (const shot of [hosts[i]!, previews[i]!]) {
          expect(Math.cos(Math.atan2(shot.vy, shot.vx))).toBeCloseTo(Math.cos(angle), 8)
          expect(Math.sin(Math.atan2(shot.vy, shot.vx))).toBeCloseTo(Math.sin(angle), 8)
        }
      }
      conn.drain()
      expect(conn.replica.interactions.stats).toMatchObject({ confirmed: 2, rejected: 0 })
    },
  )

  it('shows the projectile and mass loss immediately and hands it to the host pellet once', () => {
    const arena = new MassArena(4, 0),
      self = arena.addPlayer({ x: 2000, y: 2000 }, 100)
    const c = link(arena, self)
    c.step({ ...right, eject: true })
    expect(c.predicted.filter((e) => e.kind === 'eject')).toHaveLength(1)
    const projectiles = c.replica.previewCells().filter((e) => e.kind === 'pellet')
    expect(projectiles).toHaveLength(1)
    expect(ownMass(c.replica)).toBe(100 - arenaConfig.ejectMass)
    c.drain()
    expect(c.delivered.filter((e) => e.kind === 'eject')).toHaveLength(0)
    expect(c.replica.previewCells().filter((e) => e.kind === 'pellet')).toHaveLength(0)
    expect(c.replica.world.arena.pellets.size).toBe(1)
    expect(ownMass(c.replica)).toBeCloseTo(groupCenter(c.replica.world.player).mass, 8)
    expect(c.replica.interactions.stats).toMatchObject({ confirmed: 1, rejected: 0 })
  })

  it.each([6, 11, 15])(
    'keeps a free shot on its flight through a %i-tick acknowledgement delay',
    (lag) => {
      const arena = new MassArena(4, 0)
      const self = arena.addPlayer({ x: 2000, y: 2000 }, 100)
      const c = link(arena, self, lag)
      let previous = 0
      for (let tick = 0; tick < 165; tick++) {
        c.step(tick === 0 ? { ...idleInput, eject: true } : idleInput)
        const pellet =
          c.replica.previewCells().find((e) => e.kind === 'pellet') ??
          [...c.replica.world.arena.pellets][0]!
        const shown = c.replica.position(pellet, 1).x
        const host = [...arena.pellets][0]!
        expect(shown).toBeGreaterThanOrEqual(previous - 0.001)
        expect(shown).toBeCloseTo(host.x, 4)
        previous = shown
      }
    },
  )

  it('shows a hazard push on contact before the host update arrives', () => {
    const arena = new MassArena(4, 0)
    const self = arena.addPlayer({ x: 2000, y: 2000 }, 100)
    const hazard = arena.addHazard({ x: 2150, y: 2000 })
    const c = link(arena, self, 11)
    for (let tick = 0; tick < 9; tick++)
      c.step(tick === 0 ? { ...idleInput, eject: true } : idleInput)
    const raw = c.replica.world.arena.entities.get(hazard.id)!
    expect(raw.x).toBe(2150)
    expect(raw.mass).toBe(arenaConfig.hazardMass)
    expect(c.replica.bodiesIn(hazard.x, hazard.y, hazard.x, hazard.y)).toContain(raw)
    expect(c.replica.position(raw, 1).x).toBeCloseTo(hazard.x, 4)
    expect(c.replica.previewCells().filter((p) => p.kind === 'pellet')).toHaveLength(0)
    for (let tick = 0; tick < 180; tick++) {
      c.step()
      expect(c.replica.position(raw, 1).x).toBeCloseTo(hazard.x, 4)
    }
    expect(raw.mass).toBe(arenaConfig.hazardMass + arenaConfig.ejectMass)
  })

  it.each([15, 60, 144])('reaches the same resting spot at %i render frames per second', (fps) => {
    const arena = new MassArena(4, 0)
    const self = arena.addPlayer({ x: 2000, y: 2000 }, 100)
    const c = link(arena, self, 15, fps, 2)
    let previous = 0
    for (let i = 0; i < 210; i++) {
      c.step(i === 0 ? { ...idleInput, eject: true } : idleInput)
      const pellet =
        c.replica.previewCells().find((e) => e.kind === 'pellet') ??
        [...c.replica.world.arena.pellets][0]!
      const x = c.replica.position(pellet, 1).x
      expect(x).toBeGreaterThanOrEqual(previous - 0.001)
      previous = x
    }
    expect(previous).toBeCloseTo([...arena.pellets][0]!.x, 3)
  })

  it('keeps a real wall ricochet and transfers the reflected impulse', () => {
    const arena = new MassArena(4, 0),
      y = 2000
    const self = arena.addPlayer({ x: arenaConfig.size - 90, y }, 50)
    const target = arena.addHazard({ x: arenaConfig.size - 200, y })
    const c = link(arena, self, 11, 60, 2)
    let peak = 0,
      reflected = false
    for (let i = 0; i < 75; i++) {
      c.step(i === 0 ? { ...idleInput, eject: true } : idleInput)
      const pellet =
        c.replica.previewCells().find((e) => e.kind === 'pellet') ??
        [...c.replica.world.arena.pellets][0]
      if (pellet && !c.replica.hiddenPellet(pellet.id)) {
        const x = c.replica.position(pellet, 1).x
        if (x < peak - 1) reflected = true
        peak = Math.max(peak, x)
      }
    }
    expect(reflected).toBe(true)
    expect(target.vx).toBeLessThan(0)
    expect(c.replica.position(c.replica.world.arena.entities.get(target.id)!, 1).x).toBeCloseTo(
      target.x,
      4,
    )
  })

  it('preserves the accumulated black-hole pull through delayed snapshot replay', () => {
    const arena = new MassArena(4, 0)
    const self = arena.addPlayer({ x: 2000, y: 2000 }, 100)
    arena.worldEvents.state = {
      ...arena.worldEvents.state,
      kind: 'black-hole',
      phase: 'active',
      center: { x: 2250, y: 2240 },
      until: 9999,
      activeUntil: 9999,
    }
    const c = link(arena, self, 11, 60, 2)
    for (let i = 0; i < 50; i++) {
      c.step(i === 0 ? { ...idleInput, eject: true } : idleInput)
      const host = [...arena.pellets][0]!
      const pellet =
        c.replica.previewCells().find((e) => e.kind === 'pellet') ??
        [...c.replica.world.arena.pellets][0]!
      const at = c.replica.position(pellet, 1)
      expect(at.x).toBeCloseTo(host.x, 4)
      expect(at.y).toBeCloseTo(host.y, 4)
    }
    expect([...arena.pellets][0]!.y).toBeGreaterThan(2000)
  })

  it('withdraws a provisional push on rejection and retains the original hazard mass', () => {
    const arena = new MassArena(4, 0)
    const self = arena.addPlayer({ x: 2000, y: 2000 }, 100)
    const target = arena.addHazard({ x: 2130, y: 2000 })
    const c = link(arena, self, 11)
    self.ejectAt = 1000
    c.step({ ...idleInput, eject: true })
    c.drain(5)
    const raw = c.replica.world.arena.entities.get(target.id)!
    expect(c.replica.position(raw, 1).x).toBeGreaterThan(raw.x)
    c.drain(12)
    expect(c.replica.position(raw, 1).x).toEqual(target.x)
    expect(target.mass).toEqual(arenaConfig.hazardMass)
    expect(c.replica.previewCells()).toHaveLength(0)
  })

  it('replays successive hits once, including a launch absorbed before its first snapshot', () => {
    const arena = new MassArena(4, 0)
    const self = arena.addPlayer({ x: 2000, y: 2000 }, 150)
    const target = arena.addHazard({ x: 2115, y: 2000 })
    const c = link(arena, self, 11, 60, 3)
    let hiddenWhileInFlight = false
    for (let i = 0; i < 160; i++) {
      c.step(i === 0 || i === 9 ? { ...idleInput, eject: true } : idleInput)
      const raw = c.replica.world.arena.entities.get(target.id)!
      expect(c.replica.position(raw, 1).x).toBeCloseTo(target.x, 4)
      for (const pellet of c.replica.world.arena.pellets) {
        if (!arena.entities.has(pellet.id) && c.replica.hiddenPellet(pellet.id))
          hiddenWhileInFlight = true
      }
    }
    expect(target.mass).toBe(arenaConfig.hazardMass + 2 * arenaConfig.ejectMass)
    expect(hiddenWhileInFlight).toBe(true)
  })

  it('corrects an apparent impact when another cell intercepted the pellet on the host', () => {
    const arena = new MassArena(4, 0)
    const self = arena.addPlayer({ x: 2000, y: 2000 }, 100)
    const target = arena.addHazard({ x: 2180, y: 2000 })
    const c = link(arena, self, 15)
    arena.addPlayer({ x: 2110, y: 2000 }, 40)
    c.step({ ...idleInput, eject: true })
    c.drain(8)
    const raw = c.replica.world.arena.entities.get(target.id)!
    expect(c.replica.position(raw, 1).x).toBeGreaterThan(target.x)
    c.drain(15)
    expect(c.replica.position(raw, 1).x).toBeCloseTo(target.x, 4)
    expect(raw.mass).toBe(arenaConfig.hazardMass)
    expect(c.replica.world.arena.pellets.size).toBe(0)
  })

  it('withdraws a projectile the host refused and keeps held ejection on its cooldown', () => {
    const arena = new MassArena(4, 0),
      self = arena.addPlayer({ x: 2000, y: 2000 }, 100)
    const c = link(arena, self)
    self.ejectAt = arena.tick + 1000
    c.step({ ...right, eject: true })
    c.step({ ...right, eject: true })
    expect(c.predicted.filter((e) => e.kind === 'eject')).toHaveLength(1)
    c.drain()
    expect(c.replica.previewCells()).toHaveLength(0)
    expect(c.replica.interactions.stats.rejected).toBe(1)
    expect(ownMass(c.replica)).toBe(100)
  })
})

describe('predicted hazard fracture', () => {
  it('divides at once with the host rule and settles to the same pieces without duplicates', () => {
    const arena = new MassArena(6, 0),
      self = arena.addPlayer({ x: 3000, y: 3000 }, 200)
    const hazard = arena.addHazard({ x: 3110, y: 3000 })
    const c = link(arena, self)
    let shownAt = -1,
      hostAt = -1
    for (let i = 0; i < 30 && hostAt < 0; i++) {
      c.step(right)
      if (shownAt < 0 && c.replica.displayCells().size === 4) shownAt = i
      if (hostAt < 0 && self.cells.size === 4) hostAt = i
    }
    expect(shownAt).toBeGreaterThanOrEqual(0)
    expect(shownAt).toBeLessThanOrEqual(hostAt)
    expect(
      c.predicted.filter((e) => e.kind === 'fracture' && e.sourceId === hazard.id),
    ).toHaveLength(1)
    c.drain()
    expect(c.delivered.filter((e) => e.kind === 'fracture')).toHaveLength(0)
    expect(c.replica.world.player.cells.size).toBe(4)
    expect(c.replica.displayCells().size).toBe(4)
    expect(c.replica.previewCells()).toHaveLength(0)
    expect(groupCenter(c.replica.world.player).mass).toBeCloseTo(groupCenter(self).mass, 8)
  })
})

describe('predicted abilities and counter-tools', () => {
  it('starts an ability and its cooldown locally, then confirms without double-spending', () => {
    const arena = new MassArena(7, 0),
      self = arena.addPlayer({ x: 2500, y: 2500 }, 400)
    Object.assign(self, { species: 'predator', peakMass: 400, charges: { predator: 3 } })
    const c = link(arena, self)
    c.step({ ...right, ability: true })
    expect(c.predicted.filter((e) => e.kind === 'ability-start')).toHaveLength(1)
    expect(c.replica.world.player.abilityUntil).toBeGreaterThan(c.replica.world.arena.tick)
    expect(c.replica.world.player.charges.predator).toBe(2)
    c.drain()
    expect(c.delivered.filter((e) => e.kind === 'ability-start')).toHaveLength(0)
    expect(c.replica.world.player.charges.predator).toBe(2)
    expect(self.charges.predator).toBe(2)
  })

  it('casts a counter-tool locally and reports only the host outcome afterwards', () => {
    const arena = new MassArena(8, 0),
      self = arena.addPlayer({ x: 2500, y: 2500 }, 200)
    const c = link(arena, self)
    c.step({ ...right, tool: 'wave' })
    expect(c.predicted.filter((e) => e.kind === 'tool' && e.tool === 'wave')).toHaveLength(1)
    expect(c.replica.world.player.toolCharges.wave).toBe(0)
    c.drain()
    expect(c.delivered.filter((e) => e.kind === 'tool')).toHaveLength(0)
    expect(c.replica.world.player.toolCharges.wave).toBe(0)
  })

  it('draws two reserved counter-tools immediately without advancing movement or replaying either cast', () => {
    const arena = new MassArena(181, 0)
    const self = arena.addPlayer({ x: 2200, y: 2200 }, 180)
    const view = new InterestView(),
      replica = new ArenaReplica()
    replica.apply(structuredClone(view.frame(arena, self, 0)))
    const run: InputFrame = { ...right, v: ARENA_PROTOCOL, seq: 1 }
    const dust: InputFrame = { ...run, seq: 2, tool: 'dust' }
    const wave: InputFrame = { ...run, seq: 3, tool: 'wave' }
    expect(replica.predict(run)).toBe(true)
    const position = groupCenter(replica.world.player)
    replica.previewQueuedTool(dust, 1)
    replica.previewQueuedTool(wave, 2)
    expect(replica.takePredicted().map((e) => e.tool)).toEqual(['dust', 'wave'])
    expect(groupCenter(replica.world.player)).toEqual(position)
    expect(replica.pending).toBe(1)
    arena.step()
    replica.apply(structuredClone(view.frame(arena, self, 0)), performance.now(), [dust, wave])
    expect(replica.world.player.toolCharges).toMatchObject({ dust: 0, wave: 0 })
    for (const frame of [run, dust, wave]) {
      if (frame !== run) expect(replica.predict(frame)).toBe(true)
      if (frame === wave) self.toolReadyAt.wave = arena.tick + 60
      arena.step(new Map([[self.id, frame]]))
      view.collect(arena, self, arena.events, frame.seq)
      replica.apply(structuredClone(view.frame(arena, self, frame.seq)))
      expect(replica.takePredicted()).toEqual([])
      expect(replica.dispatchable.filter((e) => e.tool)).toEqual([])
    }
    expect(replica.world.player.toolCharges).toEqual(self.toolCharges)
    expect(self.toolCharges).toMatchObject({ dust: 0, wave: 1 })
    expect(replica.interactions.stats).toMatchObject({ confirmed: 1, rejected: 1 })
  })

  it('drops every pending prediction on a fresh baseline', () => {
    const arena = new MassArena(4, 0),
      self = arena.addPlayer({ x: 2000, y: 2000 }, 100)
    const c = link(arena, self, 30)
    c.step({ ...right, eject: true })
    expect(c.replica.interactions.size).toBe(1)
    const view = new InterestView()
    c.replica.apply(structuredClone(view.frame(arena, self, 1)))
    expect(c.replica.interactions.size).toBe(0)
    expect(c.replica.previewCells()).toHaveLength(0)
  })
})

describe.each([20, 100, 200, 350, 500])('ability settlement with a %i ms receipt delay', (rtt) => {
  // Fixed-step link rounds delays up to the next host tick. The browser profile uses wall time.
  const lag = Math.ceil((rtt * simulationConfig.ticksPerSecond) / 1000)
  it.each(counterToolIds)(
    'a denied %s cast restores inventory and leaves rivals to the host',
    (tool) => {
      const arena = new MassArena(8, 0)
      const self = arena.addPlayer({ x: 2000, y: 2000 }, 100)
      const rival = arena.addPlayer({ x: 2140, y: 2000 }, 100)
      rival.species = tool === 'dust' ? 'phantom' : 'titan'
      rival.abilityUntil = 1000
      const c = link(arena, self, lag, 60)
      self.toolReadyAt[tool] = 500
      c.step({ ...idleInput, tool })
      expect(c.predicted.filter((e) => e.kind === 'tool')).toHaveLength(1)
      expect(c.replica.world.player.toolCharges[tool]).toBe(0)
      expect(c.replica.world.arena.players.get(rival.id)?.abilityUntil).toBe(
        tool === 'dust' ? undefined : 1000,
      )
      c.drain()
      expect(c.replica.interactions.stats).toMatchObject({ confirmed: 0, rejected: 1 })
      expect(c.replica.world.player.toolCharges[tool]).toBe(1)
      expect(rival.abilityUntil).toBe(1000)
      expect(rival.revealedUntil).toBe(0)
      expect([...rival.cells][0]!.impulseX).toBe(0)
    },
  )
  it.each(speciesChoices)('confirms %s feedback once and spends exactly one charge', (species) => {
    const arena = new MassArena(7, 0)
    const self = arena.addPlayer({ x: 2000, y: 2000 }, 600)
    self.species = species
    self.charges[species] = 2
    const c = link(arena, self, lag, 60)
    c.step({ ...right, ability: true })
    expect(c.predicted.map((e) => e.kind)).toEqual(['ability-start'])
    expect(c.replica.world.player.charges[species]).toBe(1)
    c.drain()
    expect(c.replica.interactions.stats).toMatchObject({ confirmed: 1, rejected: 0 })
    expect(c.delivered.some((e) => e.kind === 'ability-start')).toBe(false)
    expect(self.charges[species]).toBe(1)
  })

  it.each(speciesChoices)(
    'a denied %s activation cannot protect the owner from absorption',
    (species) => {
      const arena = new MassArena(7, 0)
      const point = { x: 2000, y: 2000 }
      const self = arena.addPlayer(point, 60)
      self.species = species
      self.charges[species] = 1
      const c = link(arena, self, lag, 60)
      self.abilityReadyAt = { [species]: 1000 }
      const rival = arena.addPlayer(point, 200)
      c.step({ ...idleInput, ability: true })
      expect(c.predicted.map((e) => e.kind)).toEqual(['ability-start'])
      expect(self.cells.size).toBe(0)
      expect(rival.opponentsDefeated).toBe(1)
      c.drain()
      expect(c.replica.world.player.cells.size).toBe(0)
      expect(c.replica.world.player.abilityUntil).toBe(self.abilityUntil)
      expect(c.replica.interactions.size).toBe(0)
      expect(c.replica.world.player.opponentsDefeated).toBe(0)
    },
  )
})

describe('interaction identity and idle prediction', () => {
  it.each([20, 100, 200, 350, 500])(
    'confirms a split and both ejections at %i ms RTT without duplicate feedback',
    (rtt) => {
      const arena = new MassArena(7, 0)
      const self = arena.addPlayer({ x: 2500, y: 2500 }, 120)
      const lag = Math.ceil((rtt * simulationConfig.ticksPerSecond) / 1000)
      const c = link(arena, self, lag, 60)
      c.step({ ...right, split: true, eject: true })
      expect(c.predicted.map((e) => e.kind)).toEqual(['split', 'eject', 'eject'])
      expect(new Set(c.predicted.filter((e) => e.kind === 'eject').map((e) => e.cellId)).size).toBe(
        2,
      )
      expect(c.replica.displayCells().size).toBe(2)
      expect(c.replica.world.player.cells.size).toBe(1)
      c.drain()
      expect(c.replica.interactions.stats).toMatchObject({ confirmed: 3, rejected: 0 })
      expect(c.delivered.filter((e) => e.kind === 'split' || e.kind === 'eject')).toEqual([])
      expect(c.replica.world.player.cells.size).toBe(2)
      expect(c.replica.previewCells()).toHaveLength(0)
      expect(ownMass(c.replica)).toBeCloseTo(groupCenter(self).mass)
    },
  )

  it('binds an accepted second shot to its own sequence when one snapshot acknowledges both', () => {
    const arena = new MassArena(4, 0)
    const self = arena.addPlayer({ x: 2000, y: 2000 }, 100)
    const replica = new ArenaReplica()
    const view = new InterestView()
    replica.apply(structuredClone(view.frame(arena, self, 0)))
    for (let seq = 1; seq <= 6; seq++) {
      const input = { ...idleInput, eject: seq === 1 || seq === 6 }
      replica.predict({ ...input, seq, v: ARENA_PROTOCOL })
      arena.step(new Map([[self.id, seq === 1 ? idleInput : input]]))
      view.collect(arena, self, arena.events, seq)
    }
    const shots = [...replica.interactions.values()].filter((p) => p.kind === 'eject')
    expect(shots.map((p) => p.seq)).toEqual([1, 6])
    const before = replica.takePredicted().filter((e) => e.kind === 'eject')
    expect(before).toHaveLength(2)
    const f = structuredClone(view.frame(arena, self, 6))
    expect(f.events.find((e) => e.kind === 'eject')?.inputSeq).toBe(6)
    // The manager's settlement identifies the projectile to hand off to the host body.
    const result = replica.interactions.reconcile(f, performance.now())
    expect(result.confirmed.map((p) => p.prediction.projectile?.id)).toEqual([
      shots[1]!.projectile!.id,
    ])
    expect(result.rejected.map((p) => p.projectile?.id)).toEqual([shots[0]!.projectile!.id])
    expect(replica.interactions.reconcile(f, performance.now()).dispatchable).toEqual([])
  })

  it('keeps idle claims moving toward a receipt and detects food entering a stationary owner', () => {
    const arena = new MassArena(4, 0)
    const point = { x: 2000, y: 2000 }
    const self = arena.addPlayer(point, 100)
    const view = new InterestView(),
      replica = new ArenaReplica()
    replica.apply(structuredClone(view.frame(arena, self, 0)))
    expect(replica.needsInteractionStep()).toBe(false)
    const food = arena.addFood(point)
    arena.tick++
    replica.apply(structuredClone(view.frame(arena, self, 0)))
    expect(replica.needsInteractionStep()).toBe(true)
    replica.predict({ ...idleInput, seq: 1, v: ARENA_PROTOCOL })
    expect(replica.takePredicted().map((e) => e.sourceId)).toEqual([food.id])
    expect(replica.needsInteractionStep()).toBe(true)
    arena.step(new Map([[self.id, idleInput]]))
    view.collect(arena, self, arena.events, 1)
    replica.apply(structuredClone(view.frame(arena, self, 1)))
    expect(replica.needsInteractionStep()).toBe(false)
  })

  it('restores split, stock and active state on timeout and suppresses a late authoritative echo', () => {
    let now = 0
    const arena = new MassArena(7, 0)
    const self = arena.addPlayer({ x: 2500, y: 2500 }, 450)
    self.species = 'predator'
    self.charges.predator = 2
    const view = new InterestView(),
      replica = new ArenaReplica(() => now)
    const baseline = structuredClone(view.frame(arena, self, 0))
    replica.apply(baseline)
    const input = { ...right, split: true, ability: true, tool: 'wave' as const }
    replica.predict({ ...input, seq: 1, v: ARENA_PROTOCOL })
    const shown = replica.takePredicted().map((e) => e.kind)
    expect(shown).toEqual(['ability-start', 'split', 'tool'])
    expect(replica.displayCells().size).toBe(2)
    expect(replica.world.player.toolCharges.wave).toBe(0)
    expect(replica.apply(baseline)).toBe(false)
    expect(replica.displayCells().size).toBe(2)
    now += 4000
    replica.stepPredictionTime()
    expect(replica.interactions.size).toBe(0)
    expect(replica.displayCells().size).toBe(1)
    expect(replica.world.player).toMatchObject({
      abilityUntil: 0,
      charges: { predator: 2 },
      toolCharges: { wave: 1 },
    })
    arena.step(new Map([[self.id, input]]))
    view.collect(arena, self, arena.events, 1)
    replica.apply(structuredClone(view.frame(arena, self, 1)))
    expect(replica.dispatchable.filter((e) => shown.includes(e.kind))).toEqual([])
    expect(replica.displayCells().size).toBe(2)
    expect(replica.world.player.charges.predator).toBe(1)
  })
})

describe('bounded speculative mass accounting', () => {
  it('keeps claims hidden and reserves manual split feedback during a dense food pickup', () => {
    const arena = new MassArena(5, 0)
    const point = { x: 2500, y: 2500 }
    const self = arena.addPlayer(point, 120)
    for (let i = 0; i < 90; i++) arena.addFood(point)
    const c = link(arena, self, 15)
    c.step()
    const count = c.predicted.filter((event) => event.kind === 'feed').length
    expect(count).toBeGreaterThan(0)
    expect(count).toBeLessThan(90)
    c.step({ ...idleInput, split: true })
    expect(c.predicted.filter((event) => event.kind === 'feed')).toHaveLength(count)
    expect(c.predicted.filter((event) => event.kind === 'split')).toHaveLength(1)
    expect(c.replica.displayCells().size).toBe(2)
    const masses = [...c.replica.displayCells()].map((cell) => c.replica.visualBody(cell).mass)
    expect(masses[0]).toBe(masses[1])
    c.drain()
    expect(
      c.predicted.filter((event) => event.kind === 'feed').length +
        c.delivered.filter((event) => event.kind === 'feed').length,
    ).toBe(90)
  })

  it('subtracts a shot before testing the 64-mass hazard threshold', () => {
    const arena = new MassArena(4, 0)
    const point = { x: 2000, y: 2000 }
    const self = arena.addPlayer(point, arenaConfig.hazardMinMass)
    const hazard = arena.addHazard({ x: point.x - 20, y: point.y })
    const c = link(arena, self)
    c.step({ ...right, eject: true })
    expect(c.predicted.map((event) => event.kind)).toEqual(['eject'])
    expect(c.replica.displayCells().size).toBe(1)
    expect(ownMass(c.replica)).toBe(arenaConfig.hazardMinMass - arenaConfig.ejectMass)
    expect(c.replica.world.arena.index.query(hazard.x, hazard.y, hazard.x, hazard.y)).toContain(
      c.replica.world.arena.entities.get(hazard.id),
    )
    c.drain()
    expect(self.cells.size).toBe(1)
    expect(c.replica.interactions.stats.rejected).toBe(0)
  })

  it('tests manual split against mass remaining after a still-unacknowledged ejection', () => {
    const arena = new MassArena(4, 0)
    const self = arena.addPlayer({ x: 2500, y: 2500 }, arenaConfig.minSplitMass)
    const c = link(arena, self)
    c.step({ ...right, eject: true })
    c.step({ ...right, split: true })
    expect(c.predicted.map((e) => e.kind)).toEqual(['eject'])
    expect(c.replica.displayCells().size).toBe(1)
    c.drain()
    expect(self.cells.size).toBe(1)
  })

  it('rechecks the fractured parent before claiming a second nearby hazard', () => {
    const arena = new MassArena(4, 0)
    const point = { x: 2500, y: 2500 }
    const self = arena.addPlayer(point, 120)
    const first = arena.addHazard(point)
    const second = arena.addHazard(point)
    const c = link(arena, self)
    c.step()
    expect(c.predicted.filter((e) => e.kind === 'fracture').map((e) => e.sourceId)).toEqual([
      first.id,
    ])
    expect(c.replica.interactions.claimed(second.id)).toBe(false)
    c.drain()
    expect(self.cells.size).toBe(c.replica.displayCells().size)
  })
})

it('keeps predicted shields out of host collision diagnostics and honors visible rival guards', () => {
  const arena = new MassArena(31, 0, 'off')
  const self = arena.addPlayer({ x: 3000, y: 3000 }, 400)
  const rival = arena.addPlayer({ x: 3250, y: 3000 }, 80)
  self.species = 'titan'
  self.charges.titan = 1
  rival.protectedUntil = 2
  const replica = new ArenaReplica(),
    view = new InterestView()
  replica.apply(structuredClone(view.frame(arena, self, 0)))
  expect(replica.duelOwner(rival.id)!.protectedUntil).toBeGreaterThan(0)
  expect(replica.predict({ ...idleInput, v: ARENA_PROTOCOL, seq: 1, ability: true })).toBe(true)
  expect(replica.world.player.abilityUntil).toBeGreaterThan(0)
  expect(replica.duelOwner(self.id)!.abilityUntil).toBe(0)
  arena.step()
  arena.step()
  replica.apply(structuredClone(view.frame(arena, self, 1)))
  expect(replica.duelOwner(rival.id)!.protectedUntil).toBe(0)
})

describe('form selection and gate anticipation', () => {
  it.each([20, 50, 100, 200, 350, 500])(
    'keeps local selection and gate anticipation cosmetic under %d ms RTT',
    (rtt) => {
      const lag = Math.max(1, Math.ceil((rtt * simulationConfig.ticksPerSecond) / 2000))
      const arena = new MassArena(32, 0),
        center = { x: 5200, y: 5200 }
      arena.worldEvents.trigger(arena, 'portals', center)
      while (arena.worldEvents.state.phase === 'announced') arena.step()
      const p = arena.addPlayer(center, 650)
      p.species = 'predator'
      p.charges = { predator: 1 }
      const exit = arena.worldEvents.state.exit!
      arena.addPlayer(exit, 650)
      const client = link(arena, p, lag)
      client.step({ ...idleInput, evolve: 'titan' }, idleInput)
      expect(client.predicted.filter((e) => e.kind === 'evolve')).toHaveLength(1)
      expect(client.predicted.filter((e) => e.kind === 'transit')).toHaveLength(1)
      expect(groupCenter(p).x).toBe(center.x)
      expect(client.replica.world.player.species).toBe('predator')
      client.drain(lag + 30)
      expect(client.replica.interactions.size).toBe(0)
      expect(arena.massFlow.abilitySpent).toBe(0)
      expect(client.delivered.some((e) => e.kind === 'transit')).toBe(false)
      client.step({ ...idleInput, evolve: 'titan' })
      client.drain()
      expect(client.replica.world.player.species).toBe('titan')
      expect(client.delivered.filter((e) => e.kind === 'evolve')).toHaveLength(0)
    },
  )
  it('confirms a predicted gate once and snaps the group to the host exit', () => {
    const arena = new MassArena(24, 0),
      center = { x: 4000, y: 4000 }
    arena.worldEvents.trigger(arena, 'portals', center)
    while (arena.worldEvents.state.phase === 'announced') arena.step()
    const p = arena.addPlayer(center)
    const client = link(arena, p)
    client.step()
    client.drain(18)
    expect(client.predicted.filter((e) => e.kind === 'transit')).toHaveLength(1)
    expect(client.delivered.filter((e) => e.kind === 'transit')).toHaveLength(0)
    expect(groupCenter(client.replica.world.player).x).toBeCloseTo(arena.worldEvents.state.exit!.x)

    const resumed = new ArenaReplica()
    const baseline = new InterestView().frame(arena, p, 0)
    expect(baseline.participation?.gateReadyAt).toBeGreaterThan(arena.tick)
    expect(resumed.apply(baseline)).toBe(true)
    expect(resumed.predict({ v: ARENA_PROTOCOL, seq: 1, ...idleInput })).toBe(true)
    expect(resumed.takePredicted().filter((e) => e.kind === 'transit')).toHaveLength(0)
  })
})

describe('arena pickups', () => {
  it.each(['titan', 'wave'] as const)(
    'reconciles a predicted %s once through old snapshots and a rejection',
    (pickup) => {
      for (const accept of [true, false]) {
        const a = new MassArena(9, 0),
          p = a.addPlayer({ x: 1100, y: 1100 }),
          item = a.addPickup({ x: 1151, y: 1100 }, pickup)
        const c = link(a, p, 8)
        for (let i = 0; i < 16; i++) c.step(right, accept ? right : idleInput)
        const effects = c.predicted.filter((e) => e.pickup === pickup)
        expect(effects).toHaveLength(1)
        expect(effects[0]!.sourceId).toBe(item.id)
        c.drain(36)
        expect(c.replica.interactions.size).toBe(0)
        expect(c.delivered.filter((e) => e.pickup)).toHaveLength(0)
        expect(a.entities.has(item.id)).toBe(!accept)
        expect(c.replica.world.player.toolCharges.wave).toBe(p.toolCharges.wave)
        expect(c.replica.world.player.fieldSpecies).toBe(p.fieldSpecies)
        expect(
          accept ? c.replica.interactions.stats.confirmed : c.replica.interactions.stats.rejected,
        ).toBeGreaterThan(0)
      }
    },
  )
})

it.each(counterToolIds)(
  'predicts a split %s on the input frame with one charge and one reconciled cast',
  (tool) => {
    const w = new MassArena(9, 0),
      p = w.addPlayer({ x: 3200, y: 3100 }, 200),
      c = link(w, p, 10)
    c.step({ ...right, split: true })
    c.step({
      ...idleInput,
      tool,
      ...(tool === 'disruptor' ? { toolTarget: { x: 3000, y: 3650 } } : {}),
    })
    const pred = c.predicted.filter((e) => e.tool === tool),
      host = w.events.find((e) => e.tool === tool)!
    expect(pred).toHaveLength(1)
    expect(c.replica.world.player.toolCharges[tool]).toBe(0)
    expect(host).toBeDefined()
    if (tool === 'disruptor') {
      expect(pred[0]!.fromX).toBeCloseTo(host.fromX, 1)
      expect(pred[0]!.x).toBeCloseTo(host.x, 0)
      expect(pred[0]!.y).toBeCloseTo(host.y, 0)
    } else {
      expect(pred[0]!.pulses).toHaveLength(2)
      expect(host.pulses).toHaveLength(2)
      expect(pred[0]!.pulses!.map((s) => s.radius)).toEqual(host.pulses!.map((s) => s.radius))
    }
    c.drain()
    expect(c.delivered.filter((e) => e.tool === tool)).toHaveLength(0)
    expect(c.replica.interactions.size).toBe(0)
    expect(c.replica.world.player.toolCharges[tool]).toBe(p.toolCharges[tool])
  },
)
