import { arenaConfig as rules } from '@mutant-io/game-config'
import {
  activeForm,
  confine,
  hazardAngle,
  hazardPieces,
  groupCenter,
  mergeReadyAt,
  moveCell,
  separateSiblings,
  setMass,
  splitLaunch,
  ticksFor,
  updateAim,
  type Cell,
  type Entity,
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
  private ordinals = new Map<number, number>()
  constructor(source: Player) {
    this.player = {
      ...source,
      aim: { ...source.aim },
      cells: new Set([...source.cells].map((c) => ({ ...c }))),
    }
    for (const c of this.player.cells) this.byId.set(c.id, c)
  }
  /** IDs encode the input sequence, so a replay of the same command yields the same descendants. */
  private launch(parent: Cell, angle: number, impulse: number, seq: number, tick: number) {
    const ordinal = this.ordinals.get(seq) ?? 0
    this.ordinals.set(seq, ordinal + 1)
    const pose = splitLaunch(parent, angle, impulse)
    const child = { ...parent, ...pose, id: -(seq * rules.maxCells + ordinal), bornAt: tick }
    confine(child)
    child.previousX = child.x
    child.previousY = child.y
    this.player.cells.add(child)
    this.byId.set(child.id, child)
    return child
  }
  divide(seq: number, tick: number) {
    const player = this.player
    if (tick < player.splitAt) return
    const angle = Math.atan2(player.aim.y, player.aim.x)
    for (const parent of [...player.cells]) {
      if (player.cells.size >= rules.maxCells) break
      if (parent.mass < rules.minSplitMass) continue
      parent.mergeAt = mergeReadyAt(parent.mass, player, tick)
      setMass(parent, parent.mass / 2)
      this.launch(
        parent,
        angle,
        rules.splitImpulse * (activeForm(player, tick)?.splitImpulse ?? 1),
        seq,
        tick,
      )
      player.splitAt = tick + ticksFor(rules.splitCooldown)
    }
  }
  /** Mirror of the host's hazard fracture: absorb the hazard, then divide into equal pieces. */
  fracture(cellId: number, hazard: Entity, seq: number, tick: number) {
    const parent = this.byId.get(cellId)
    if (!parent || !this.player.cells.has(parent)) return false
    const pieces = hazardPieces(this.player, parent, hazard, tick)
    if (!pieces) return false
    const angle = hazardAngle(parent, hazard)
    setMass(parent, parent.mass + hazard.mass)
    if (pieces > 1) {
      const mass = parent.mass / pieces
      parent.mergeAt = mergeReadyAt(parent.mass, this.player, tick)
      setMass(parent, mass)
      for (let i = 0; i < pieces - 1; i++)
        this.launch(parent, angle + (i * 2 * Math.PI) / (pieces - 1), rules.splitImpulse, seq, tick)
    }
    return true
  }
}
