import { counterTools, type CounterTool } from '@mutant-io/game-config'
import type { Arena } from './arena.js'
import { groupCenter, type Cell, type Entity, type Player, type Point } from './entities.js'
import type { SpatialHash } from './spatial-hash.js'
import { moveWithinWalls } from './walls.js'
import { activeAbility, isPhased } from './evolution.js'
import type { ArenaEvent, ToolPulse } from './events.js'
import { ticksFor } from './fixed-step.js'

export interface ToolWorld {
  readonly size?: number
  teammates?(a: number, b: number): boolean
  readonly index: SpatialHash<Entity>
  readonly players: ReadonlyMap<number, Player>
}
/** The Disruptor's banked path and first eligible rival hit. Pure: it changes nothing. */
export function traceDisruptor(
  world: ToolWorld,
  caster: Player,
  origin: Point & { radius: number },
  tick: number,
  target?: Point,
) {
  const rule = counterTools.disruptor
  const reach = origin.radius + rule.range
  const end = { x: origin.x, y: origin.y, radius: 0 }
  const turns: Point[] = []
  const dx = target ? target.x - origin.x : 0,
    dy = target ? target.y - origin.y : 0
  const length = Math.hypot(dx, dy)
  const aim = length ? { x: dx / length, y: dy / length } : caster.aim
  moveWithinWalls(end, aim.x * reach, aim.y * reach, turns, world.size)
  const ricochets: Point[] = []
  let from: Point = origin
  for (const to of [...turns, end]) {
    const hit = world.index.firstHit(from, to, rule.beamRadius, (body): body is Cell => {
      if (
        body.kind !== 'cell' ||
        body.owner === caster.id ||
        world.teammates?.(caster.id, body.owner)
      )
        return false
      const target = world.players.get(body.owner)
      return !!target && !isPhased(target, tick) && target.protectedUntil <= tick
    })
    if (hit) return { x: hit.x, y: hit.y, ricochets, hit: hit.body }
    if (to !== end) ricochets.push(to)
    from = to
  }
  return { x: end.x, y: end.y, ricochets, hit: undefined }
}
/** The largest owned cell, lowest ID on ties, provides a stable receipt ID and Disruptor range. */
export function toolOrigin(cells: Iterable<Cell>) {
  let origin: Cell | undefined
  for (const cell of cells)
    if (!origin || cell.mass > origin.mass || (cell.mass === origin.mass && cell.id < origin.id))
      origin = cell
  return origin
}
/** One receipt per charge. The host and the preview use identical world-space geometry. */
export function counterCast(
  world: ToolWorld,
  owner: Player,
  tool: CounterTool,
  tick: number,
  target?: Point,
) {
  const anchor = toolOrigin(owner.cells)
  if (!anchor) return
  const event: ArenaEvent = {
    kind: 'tool',
    tool,
    owner: owner.id,
    cellId: anchor.id,
    x: anchor.x,
    y: anchor.y,
    fromX: anchor.x,
    fromY: anchor.y,
    radius: anchor.radius + counterTools[tool].range,
  }
  if (tool === 'disruptor') {
    const center = groupCenter(owner)
    const path = traceDisruptor(world, owner, { ...center, radius: anchor.radius }, tick, target)
    event.fromX = center.x
    event.fromY = center.y
    event.x = path.x
    event.y = path.y
    event.radius = counterTools.disruptor.beamRadius
    if (path.ricochets.length) event.ricochets = path.ricochets
    return { event, hit: path.hit }
  }
  if (owner.cells.size > 1)
    event.pulses = Array.from(owner.cells, (cell) => ({
      cellId: cell.id,
      x: cell.x,
      y: cell.y,
      radius: cell.radius + counterTools[tool].range,
    }))
  return { event, hit: undefined }
}

function pulse(arena: Arena, caster: Player, event: ArenaEvent, tool: 'dust' | 'wave') {
  // Select the strongest incident pulse per rival cell. Overlapping siblings cannot stack impulses.
  const hits = new Map<Cell, { pulse: ToolPulse; gap: number; distance: number }>()
  for (const origin of event.pulses ?? [event]) {
    const reach = origin.radius
    for (const cell of arena.index.query(
      origin.x - reach,
      origin.y - reach,
      origin.x + reach,
      origin.y + reach,
    )) {
      if (
        cell.kind !== 'cell' ||
        cell.owner === caster.id ||
        arena.teammates(caster.id, cell.owner)
      )
        continue
      const rival = arena.players.get(cell.owner)!
      if (rival.protectedUntil > arena.tick) continue
      const distance = Math.hypot(cell.x - origin.x, cell.y - origin.y)
      if (distance > reach + cell.radius) continue
      if (tool === 'dust') {
        if (isPhased(rival, arena.tick))
          rival.revealedUntil = Math.min(
            rival.abilityUntil,
            arena.tick + ticksFor(counterTools.dust.revealSeconds),
          )
        continue
      }
      if (isPhased(rival, arena.tick)) continue
      const gap = Math.max(0, distance - (reach - counterTools.wave.range) - cell.radius)
      const old = hits.get(cell)
      if (!old || gap < old.gap || (gap === old.gap && origin.cellId < old.pulse.cellId))
        hits.set(cell, { pulse: origin, gap, distance })
    }
  }
  for (const [cell, { pulse: origin, gap, distance }] of hits) {
    const rival = arena.players.get(cell.owner)!
    if (activeAbility(rival, arena.tick)?.effect === 'dash') {
      arena.cancelAbility(rival, 'wave')
      event.disrupted = 'dash'
    }
    const rule = counterTools.wave
    const push = rule.impulse * (1 - (0.5 * gap) / rule.range)
    const x = cell.impulseX + push * (distance ? (cell.x - origin.x) / distance : caster.aim.x)
    const y = cell.impulseY + push * (distance ? (cell.y - origin.y) / distance : caster.aim.y)
    const scale = Math.max(1, Math.hypot(x, y) / rule.maxImpulse)
    cell.impulseX = x / scale
    cell.impulseY = y / scale
  }
}

export function counterToolFailure(player: Player, tool: CounterTool, tick: number) {
  if (!player.cells.size) return 'Respawn to use a counter-tool.'
  if (!player.toolCharges[tool]) return counterTools[tool].name + ' is empty. Open Refill tools.'
  if ((player.toolReadyAt[tool] ?? 0) > tick) return counterTools[tool].name + ' is cooling down.'
  return undefined
}

/** Resolve one host-validated edge, after all players' movement and ability activations. */
export function castCounterTool(arena: Arena, caster: Player, tool: CounterTool, target?: Point) {
  const failure = counterToolFailure(caster, tool, arena.tick)
  if (failure) {
    arena.actionFailures.set(caster.id, failure)
    return
  }
  const cast = counterCast(arena, caster, tool, arena.tick, target)
  if (!cast) return
  caster.toolCharges[tool]--
  caster.toolReadyAt[tool] = arena.tick + ticksFor(counterTools[tool].cooldown)
  caster.protectedUntil = 0
  if (isPhased(caster, arena.tick)) arena.cancelAbility(caster, 'aggression')
  const { event, hit } = cast
  if (tool !== 'disruptor') pulse(arena, caster, event, tool)
  else if (hit) {
    const rival = arena.players.get(hit.owner)!
    const effect = activeAbility(rival, arena.tick)?.effect
    if (effect === 'shield' || effect === 'spikes') {
      event.disrupted = effect
      arena.cancelAbility(rival, 'disruptor')
    }
  }
  arena.events.push(event)
}
