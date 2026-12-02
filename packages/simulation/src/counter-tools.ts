import { counterTools, type CounterTool } from '@mutant-io/game-config'
import type { Arena } from './arena.js'
import type { Cell, Entity, Player, Point } from './entities.js'
import type { SpatialHash } from './spatial-hash.js'
import { moveWithinWalls } from './walls.js'
import { activeAbility, isPhased } from './evolution.js'
import { ticksFor } from './fixed-step.js'

export interface ToolWorld {
  readonly index: SpatialHash<Entity>
  readonly players: ReadonlyMap<number, Player>
}
/** The Disruptor's banked path and first eligible rival hit. Pure: it changes nothing. */
export function traceDisruptor(world: ToolWorld, caster: Player, origin: Cell, tick: number) {
  const rule = counterTools.disruptor
  const reach = origin.radius + rule.range
  const end = { x: origin.x, y: origin.y, radius: 0 }
  const turns: Point[] = []
  moveWithinWalls(end, caster.aim.x * reach, caster.aim.y * reach, turns)
  const ricochets: Point[] = []
  let from: Point = origin
  for (const to of [...turns, end]) {
    const hit = world.index.firstHit(from, to, rule.beamRadius, (body): body is Cell => {
      if (body.kind !== 'cell' || body.owner === caster.id) return false
      const target = world.players.get(body.owner)
      return !!target && !isPhased(target, tick) && target.protectedUntil <= tick
    })
    if (hit) return { x: hit.x, y: hit.y, ricochets, hit: hit.body }
    if (to !== end) ricochets.push(to)
    from = to
  }
  return { x: end.x, y: end.y, ricochets, hit: undefined }
}
/** The largest owned cell, lowest ID on ties, is the origin of every counter-tool. */
export function toolOrigin(cells: Iterable<Cell>) {
  let origin: Cell | undefined
  for (const cell of cells)
    if (!origin || cell.mass > origin.mass || (cell.mass === origin.mass && cell.id < origin.id))
      origin = cell
  return origin
}
function disrupt(
  arena: Arena,
  caster: Player,
  origin: Cell,
): { x: number; y: number; ricochets: Point[]; disrupted?: 'shield' | 'spikes' } {
  const { hit, ...path } = traceDisruptor(arena, caster, origin, arena.tick)
  if (!hit) return path
  const rival = arena.players.get(hit.owner)!
  const effect = activeAbility(rival, arena.tick)?.effect
  const disrupted = effect === 'shield' || effect === 'spikes' ? effect : undefined
  if (disrupted) arena.cancelAbility(rival, 'disruptor')
  return disrupted ? { ...path, disrupted } : path
}

function pulse(arena: Arena, caster: Player, origin: Cell, tool: 'dust' | 'wave') {
  let interrupted = false
  const reach = origin.radius + counterTools[tool].range
  for (const cell of arena.index.query(
    origin.x - reach,
    origin.y - reach,
    origin.x + reach,
    origin.y + reach,
  )) {
    if (cell.kind !== 'cell' || cell.owner === caster.id) continue
    const rival = arena.players.get(cell.owner)!
    const dx = cell.x - origin.x,
      dy = cell.y - origin.y,
      distance = Math.hypot(dx, dy)
    if (distance > reach + cell.radius || rival.protectedUntil > arena.tick) continue
    if (tool === 'dust') {
      if (isPhased(rival, arena.tick))
        rival.revealedUntil = Math.min(
          rival.abilityUntil,
          arena.tick + ticksFor(counterTools.dust.revealSeconds),
        )
    } else if (!isPhased(rival, arena.tick)) {
      if (activeAbility(rival, arena.tick)?.effect === 'dash') {
        arena.cancelAbility(rival, 'wave')
        interrupted = true
      }
      const rule = counterTools.wave
      const gap = Math.max(0, distance - origin.radius - cell.radius)
      const push = rule.impulse * (1 - (0.5 * gap) / rule.range)
      const x = cell.impulseX + push * (distance ? dx / distance : caster.aim.x)
      const y = cell.impulseY + push * (distance ? dy / distance : caster.aim.y)
      const scale = Math.max(1, Math.hypot(x, y) / rule.maxImpulse)
      cell.impulseX = x / scale
      cell.impulseY = y / scale
    }
  }
  return interrupted
}

export function counterToolFailure(player: Player, tool: CounterTool, tick: number) {
  if (!player.cells.size) return 'Respawn to use a counter-tool.'
  if (!player.toolCharges[tool]) return counterTools[tool].name + ' is empty. Open Refill tools.'
  if ((player.toolReadyAt[tool] ?? 0) > tick) return counterTools[tool].name + ' is cooling down.'
  return undefined
}

/** Resolve one host-validated edge, after all players' movement and ability activations. */
export function castCounterTool(arena: Arena, caster: Player, tool: CounterTool) {
  const failure = counterToolFailure(caster, tool, arena.tick)
  if (failure) {
    arena.actionFailures.set(caster.id, failure)
    return
  }
  const origin = toolOrigin(caster.cells)
  if (!origin) return
  caster.toolCharges[tool]--
  caster.toolReadyAt[tool] = arena.tick + ticksFor(counterTools[tool].cooldown)
  caster.protectedUntil = 0
  if (isPhased(caster, arena.tick)) arena.cancelAbility(caster, 'aggression')
  const hit = tool === 'disruptor' ? disrupt(arena, caster, origin) : undefined
  const end = hit ?? origin
  const interrupted = tool !== 'disruptor' && pulse(arena, caster, origin, tool)
  arena.events.push({
    kind: 'tool',
    tool,
    ...(hit?.disrupted
      ? { disrupted: hit.disrupted }
      : interrupted
        ? { disrupted: 'dash' as const }
        : {}),
    ...(hit?.ricochets.length ? { ricochets: hit.ricochets } : {}),
    owner: caster.id,
    cellId: origin.id,
    x: end.x,
    y: end.y,
    fromX: origin.x,
    fromY: origin.y,
    radius:
      tool === 'disruptor'
        ? counterTools.disruptor.beamRadius
        : origin.radius + counterTools[tool].range,
  })
}
