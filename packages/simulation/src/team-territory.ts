import { teamRules } from '@mutant-io/game-config'
import type { Arena } from './arena.js'
import { ticksFor } from './fixed-step.js'
import { activeAbility, isPhased } from './evolution.js'
import type { Entity, Point } from './entities.js'

export function teamSpawn(
  size: number,
  side: number,
  teams: number,
  slot: number,
  capacity: number,
): Point {
  const angle = Math.PI + ((side - 1) * 2 * Math.PI) / teams
  const offset = (slot - (capacity - 1) / 2) * teamRules.seatSpacing
  return {
    x: size / 2 + size * teamRules.baseFraction * Math.cos(angle) - offset * Math.sin(angle),
    y: size / 2 + size * teamRules.baseFraction * Math.sin(angle) + offset * Math.cos(angle),
  }
}
export function nextTeamWave(deathTick: number) {
  const wave = ticksFor(teamRules.waveSeconds)
  return Math.ceil((deathTick + ticksFor(teamRules.respawnDelaySeconds)) / wave) * wave
}
export interface TerritoryZone extends Point {
  id: number
  owner: number
  challenger: number
  progress: number
  contested: boolean
}
/** One vote per living owner, regardless of splits. All zones settle before victory is evaluated. */
export class TeamTerritory {
  private readonly nearby = new Map<number, Entity>()
  private readonly owners = new Set<number>()
  private readonly presentSides = new Set<number>()
  readonly zones: TerritoryZone[]
  readonly scores: { side: number; points: number }[]
  constructor(size: number, teamCount: number) {
    this.scores = Array.from({ length: teamCount }, (_, i) => ({ side: i + 1, points: 0 }))
    // A central objective plus one approach per side. For two sides, outer zones flank the center.
    this.zones = Array.from({ length: teamCount + 1 }, (_, id) => {
      const angle = Math.PI / 2 + ((id - 1) * 2 * Math.PI) / teamCount
      const offset = id ? size * teamRules.zoneOffsetFraction : 0
      return {
        id,
        x: size / 2 + offset * Math.cos(angle),
        y: size / 2 + offset * Math.sin(angle),
        owner: 0,
        challenger: 0,
        progress: 0,
        contested: false,
      }
    })
  }
  step(arena: Arena, connected?: ReadonlySet<number>) {
    const radius = teamRules.zoneRadius,
      duration = ticksFor(teamRules.captureSeconds)
    this.presentSides.clear()
    for (const side of arena.teams.values()) this.presentSides.add(side)
    for (const z of this.zones) {
      if (z.owner && !this.presentSides.has(z.owner)) z.owner = 0
      if (z.challenger && !this.presentSides.has(z.challenger)) z.challenger = z.progress = 0
      this.owners.clear()
      this.nearby.clear()
      let side = 0,
        shield = false
      z.contested = false
      arena.index.queryInto(this.nearby, z.x - radius, z.y - radius, z.x + radius, z.y + radius)
      for (const body of this.nearby.values()) {
        if (
          body.kind !== 'cell' ||
          this.owners.has(body.owner) ||
          (connected && !connected.has(body.owner)) ||
          (body.x - z.x) ** 2 + (body.y - z.y) ** 2 > radius ** 2
        )
          continue
        const player = arena.players.get(body.owner),
          team = arena.teams.get(body.owner)
        if (!player || !team || player.protectedUntil > arena.tick || isPhased(player, arena.tick))
          continue
        if (side && side !== team) {
          z.contested = true
          break
        }
        side = team
        this.owners.add(player.id)
        shield ||= activeAbility(player, arena.tick)?.effect === 'shield'
      }
      if (z.contested) continue
      if (side && side !== z.owner) {
        if (z.challenger !== side) {
          z.challenger = side
          z.progress = 0
        }
        const bonus =
          this.owners.size > 1
            ? teamRules.assistedCaptureBonus + (shield ? teamRules.shieldSupportBonus : 0)
            : 0
        z.progress += 1 + bonus
        if (z.progress >= duration) {
          z.owner = side
          z.challenger = z.progress = 0
        }
      } else {
        z.progress = Math.max(0, z.progress - 1)
        if (!z.progress) z.challenger = 0
      }
      if (z.owner && !z.challenger && arena.tick % ticksFor(teamRules.incomeSeconds) === 0)
        this.scores[z.owner - 1]!.points++
    }
  }
}
