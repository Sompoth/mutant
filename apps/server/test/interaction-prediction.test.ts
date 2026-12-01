import { describe, expect, it } from 'vitest'
import { arenaConfig } from '@mutant-io/game-config'
import {
  Arena,
  groupCenter,
  idleInput,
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
function link(arena: Arena, self: Player, lag = 6) {
  const view = new InterestView(),
    replica = new ArenaReplica()
  replica.apply(structuredClone(view.frame(arena, self, 0)))
  const queue: { due: number; frame: ArenaSnapshot }[] = []
  const predicted: ArenaEvent[] = []
  const delivered: ArenaEvent[] = []
  let seq = 0
  return {
    replica,
    predicted,
    delivered,
    step(input: PlayerInput = idleInput, host: PlayerInput = input) {
      const frame: InputFrame = { v: ARENA_PROTOCOL, seq: ++seq, ...input }
      expect(replica.predict(frame)).toBe(true)
      predicted.push(...replica.takePredicted())
      arena.step(new Map([[self.id, { ...host }]]))
      view.collect(arena, self, arena.events)
      queue.push({ due: arena.tick + lag, frame: structuredClone(view.frame(arena, self, seq)) })
      while (queue.length && queue[0]!.due <= arena.tick) {
        replica.apply(queue.shift()!.frame)
        delivered.push(...replica.dispatchable)
      }
      replica.present(1000 / 30)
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

describe('predicted food and pellet absorption', () => {
  it('hides food and plays feedback at once, then confirms without a second effect or mass', () => {
    const arena = new Arena(3, 0),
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
    const arena = new Arena(3, 0),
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

describe('predicted ejection', () => {
  it('shows the projectile and mass loss immediately and hands it to the host pellet once', () => {
    const arena = new Arena(4, 0),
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

  it('withdraws a projectile the host refused and keeps held ejection on its cooldown', () => {
    const arena = new Arena(4, 0),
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
    const arena = new Arena(6, 0),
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
    const arena = new Arena(7, 0),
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
    const arena = new Arena(8, 0),
      self = arena.addPlayer({ x: 2500, y: 2500 }, 200)
    const c = link(arena, self)
    c.step({ ...right, tool: 'wave' })
    expect(c.predicted.filter((e) => e.kind === 'tool' && e.tool === 'wave')).toHaveLength(1)
    expect(c.replica.world.player.toolCharges.wave).toBe(0)
    c.drain()
    expect(c.delivered.filter((e) => e.kind === 'tool')).toHaveLength(0)
    expect(c.replica.world.player.toolCharges.wave).toBe(0)
  })

  it('drops every pending prediction on a fresh baseline', () => {
    const arena = new Arena(4, 0),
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
