import { counterTools, type CounterTool } from '@mutant-io/game-config'
import type { Arena } from './arena.js'
import type { Cell, Player } from './entities.js'
import { activeAbility, isPhased } from './evolution.js'
import { ticksFor } from './fixed-step.js'

function disrupt(arena: Arena, caster: Player, origin: Cell) {
  const rule = counterTools.disruptor,
    aim = caster.aim
  const reach = origin.radius + rule.range,
    pad = rule.beamRadius
  const endX = origin.x + aim.x * reach,
    endY = origin.y + aim.y * reach
  let first: Cell | undefined,
    travel = reach
  for (const cell of arena.index.query(
    Math.min(origin.x, endX) - pad,
    Math.min(origin.y, endY) - pad,
    Math.max(origin.x, endX) + pad,
    Math.max(origin.y, endY) + pad,
  )) {
    if (cell.kind !== 'cell' || cell.owner === caster.id) continue
    const target = arena.players.get(cell.owner)!
    if (isPhased(target, arena.tick) || target.protectedUntil > arena.tick) continue
    const dx = cell.x - origin.x,
      dy = cell.y - origin.y
    const along = dx * aim.x + dy * aim.y,
      side = dx * aim.y - dy * aim.x
    const chord = (cell.radius + pad) ** 2 - side ** 2
    if (chord < 0) continue
    const half = Math.sqrt(chord),
      entry = Math.max(0, along - half)
    if (along + half < 0 || entry > travel || (entry === travel && first && first.id < cell.id))
      continue
    first = cell
    travel = entry
  }
  let disrupted: 'shield' | 'spikes' | undefined
  if (first) {
    const rival = arena.players.get(first.owner)!,
      effect = activeAbility(rival, arena.tick)?.effect
    if (effect === 'shield' || effect === 'spikes') {
      arena.cancelAbility(rival)
      disrupted = effect
    }
  }
  return { x: origin.x + aim.x * travel, y: origin.y + aim.y * travel, disrupted }
}

function pulse(arena: Arena, caster: Player, origin: Cell, tool: 'dust' | 'wave') {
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
}

/** Resolve one host-validated edge, after all players' movement and ability activations. */
export function castCounterTool(arena: Arena, caster: Player, tool: CounterTool) {
  if (!caster.cells.size) return
  if ((caster.toolReadyAt[tool] ?? 0) > arena.tick) {
    arena.actionFailures.set(caster.id, counterTools[tool].name + ' is cooling down.')
    return
  }
  let origin: Cell | undefined
  for (const cell of caster.cells)
    if (!origin || cell.mass > origin.mass || (cell.mass === origin.mass && cell.id < origin.id))
      origin = cell
  if (!origin) return
  caster.toolReadyAt[tool] = arena.tick + ticksFor(counterTools[tool].cooldown)
  caster.protectedUntil = 0
  if (isPhased(caster, arena.tick)) arena.cancelAbility(caster)
  const hit = tool === 'disruptor' ? disrupt(arena, caster, origin) : undefined
  const end = hit ?? origin
  if (tool !== 'disruptor') pulse(arena, caster, origin, tool)
  arena.events.push({
    kind: 'tool',
    tool,
    ...(hit?.disrupted ? { disrupted: hit.disrupted } : {}),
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
