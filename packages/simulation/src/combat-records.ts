import { combatRules as rule } from '@mutant-io/game-config'
import { ticksFor } from './fixed-step.js'
import { activeAbility, absorptionRatio, isPhased } from './evolution.js'
import { groupCenter, type Player } from './entities.js'
import type { Arena } from './arena.js'

type Pursuit = { owner: number; birth: number; seconds: number; clear: number; lost: number }
const initial = () => ({ bestMulti: 0, escapes: 0, lastEscape: -1 })
export class CombatRecords {
  private pursuers = new Map<number, Pursuit>()
  private killers = new Map<number, { id: number; birth: number }>()
  private chains = new Map<number, { tick: number; count: number }>()
  forget(id: number) {
    this.chains.delete(id)
    this.pursuers.delete(id)
    this.killers.delete(id)
    for (const [victim, k] of this.killers) if (k.id === id) this.killers.delete(victim)
  }
  defeat(tick: number, killer: Player, victim: Player) {
    const chain = this.chains.get(killer.id)
    const multi =
      chain && tick - chain.tick <= ticksFor(rule.multiKillSeconds) ? chain.count + 1 : 1
    this.chains.set(killer.id, { tick, count: multi })
    const previous = this.killers.get(killer.id)
    const revenge = previous?.id === victim.id && previous.birth === victim.bornAt
    if (revenge) this.killers.delete(killer.id)
    this.killers.set(victim.id, { id: killer.id, birth: killer.bornAt })
    this.chains.delete(victim.id)
    this.pursuers.delete(victim.id)
    const stats = killer.combat ?? initial()
    if (multi > stats.bestMulti) killer.combat = { ...stats, bestMulti: multi }
    return { multi, streak: killer.opponentsDefeated, revenge }
  }
  /** Sample credible approaches once a second. Only a sustained pursuit followed by separation counts. */
  observe(arena: Arena, p: Player, center = groupCenter(p)) {
    if (
      !p.cells.size ||
      p.protectedUntil > arena.tick ||
      isPhased(p, arena.tick) ||
      (p.combat &&
        p.combat.lastEscape >= 0 &&
        arena.tick - p.combat.lastEscape < ticksFor(rule.escapeCooldownSeconds))
    ) {
      this.pursuers.delete(p.id)
      return
    }
    const r = rule.escapeThreatRadius,
      ratio = absorptionRatio(p, arena.tick)
    let nearest = Infinity,
      attacker: Player | undefined
    for (const c of arena.index.query(center.x - r, center.y - r, center.x + r, center.y + r)) {
      if (
        c.kind !== 'cell' ||
        c.owner === p.id ||
        arena.teammates(c.owner, p.id) ||
        c.mass < center.mass * ratio
      )
        continue
      const d = Math.hypot(center.x - c.x, center.y - c.y)
      if (
        !d ||
        d > r ||
        d >= nearest ||
        ((center.x - c.x) * (c.vx + c.impulseX) + (center.y - c.y) * (c.vy + c.impulseY)) / d <
          rule.approachSpeed
      )
        continue
      const owner = arena.players.get(c.owner)!
      if (owner.protectedUntil > arena.tick || activeAbility(owner, arena.tick)?.blocksDueling)
        continue
      nearest = d
      attacker = owner
    }
    const pursuit = this.pursuers.get(p.id)
    if (attacker) {
      if (pursuit && pursuit.owner === attacker.id && pursuit.birth === attacker.bornAt) {
        pursuit.seconds++
        pursuit.clear = 0
        pursuit.lost = 0
      } else
        this.pursuers.set(p.id, {
          owner: attacker.id,
          birth: attacker.bornAt,
          seconds: 1,
          clear: 0,
          lost: 0,
        })
    } else if (pursuit) {
      const rival = arena.players.get(pursuit.owner)
      if (
        ++pursuit.lost > rule.escapeWindowSeconds ||
        pursuit.seconds < rule.pursuitSeconds ||
        !rival?.cells.size ||
        rival.bornAt !== pursuit.birth ||
        isPhased(rival, arena.tick)
      ) {
        this.pursuers.delete(p.id)
        return
      }
      if (
        [...rival.cells].some(
          (c) => Math.hypot(c.x - center.x, c.y - center.y) <= rule.escapeClearRadius,
        )
      ) {
        pursuit.clear = 0
        return
      }
      if (++pursuit.clear >= rule.escapeClearSeconds) {
        const stats = p.combat ?? initial()
        p.combat = { ...stats, escapes: stats.escapes + 1, lastEscape: arena.tick }
        this.pursuers.delete(p.id)
      }
    }
  }
}
