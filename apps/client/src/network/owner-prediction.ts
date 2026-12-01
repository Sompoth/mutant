import { arenaConfig as rules } from '@mutant-io/game-config'
import {
  activeForm,
  confine,
  groupCenter,
  mergeReadyAt,
  moveCell,
  separateSiblings,
  setMass,
  splitLaunch,
  ticksFor,
  updateAim,
  type Cell,
  type Player,
  type Point,
  type Steering,
} from '@mutant-io/simulation'

export function moveGroup(
  player: Player,
  steering: Steering,
  tick: number,
  center: Point = groupCenter(player),
) {
  updateAim(player, steering, center)
  for (const cell of player.cells) {
    cell.previousX = cell.x
    cell.previousY = cell.y
    moveCell(cell, steering, center, player, tick)
  }
  const cells = [...player.cells]
  for (const [i, a] of cells.entries())
    for (let j = i + 1; j < cells.length; j++) {
      const b = cells[j]!
      if (tick >= Math.max(a.mergeAt, b.mergeAt)) continue
      const dx = b.x - a.x,
        dy = b.y - a.y,
        d = Math.hypot(dx, dy)
      if (d < a.radius + b.radius) separateSiblings(a, b, dx, dy, d)
    }
}

/** Draw-only descendants have stable negative IDs. No preview enters the world, spatial index, inventory or HUD. */
export class SplitPreview {
  readonly player: Player
  readonly byId = new Map<number, Cell>()
  constructor(source: Player) {
    this.player = {
      ...source,
      aim: { ...source.aim },
      cells: new Set([...source.cells].map((c) => ({ ...c }))),
    }
    for (const c of this.player.cells) this.byId.set(c.id, c)
  }
  divide(seq: number, tick: number) {
    const player = this.player
    if (tick < player.splitAt) return
    const angle = Math.atan2(player.aim.y, player.aim.x)
    let ordinal = 0
    for (const parent of [...player.cells]) {
      if (player.cells.size >= rules.maxCells) break
      if (parent.mass < rules.minSplitMass) continue
      parent.mergeAt = mergeReadyAt(parent.mass, player, tick)
      setMass(parent, parent.mass / 2)
      const pose = splitLaunch(
        parent,
        angle,
        rules.splitImpulse * (activeForm(player, tick)?.splitImpulse ?? 1),
      )
      const child = { ...parent, ...pose, id: -(seq * rules.maxCells + ordinal++), bornAt: tick }
      confine(child)
      child.previousX = child.x
      child.previousY = child.y
      player.cells.add(child)
      this.byId.set(child.id, child)
      player.splitAt = tick + ticksFor(rules.splitCooldown)
    }
  }
}
