import { arenaConfig as rules } from '@mutant-io/game-config'
import {
  activeForm,
  confine,
  hazardAngle,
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
  size: number = rules.size,
) {
  updateAim(player, steering, center)
  for (const cell of player.cells) {
    cell.previousX = cell.x
    cell.previousY = cell.y
    moveCell(cell, steering, center, player, tick, undefined, size)
  }
  const cells = [...player.cells]
  for (const [i, a] of cells.entries())
    for (let j = i + 1; j < cells.length; j++) {
      const b = cells[j]!
      if (tick >= Math.max(a.mergeAt, b.mergeAt)) continue
      const dx = b.x - a.x,
        dy = b.y - a.y,
        d = Math.hypot(dx, dy)
      if (d < a.radius + b.radius) separateSiblings(a, b, dx, dy, d, size)
    }
}

/** Detached owned cells replay spending and divisions. Positive provisional growth is visual only. */
export class PredictedGroup {
  readonly player: Player
  readonly byId = new Map<number, Cell>()
  readonly growth = new Map<number, number>()
  private ordinals = new Map<number, number>()
  constructor(
    source: Player,
    private readonly size: number = rules.size,
  ) {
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
    confine(child, this.size)
    child.previousX = child.x
    child.previousY = child.y
    this.player.cells.add(child)
    this.byId.set(child.id, child)
    return child
  }
  private shareGrowth(parent: Cell, pieces: number) {
    const growth = this.growth.get(parent.id)
    if (growth === undefined) return 0
    const share = growth / pieces
    this.growth.set(parent.id, share)
    return share
  }
  divide(
    seq: number,
    tick: number,
    allow: (parent: Cell) => boolean,
    onSplit?: (parent: Cell, child: Cell) => void,
  ) {
    const player = this.player
    if (tick < player.splitAt) return
    const angle = Math.atan2(player.aim.y, player.aim.x)
    for (const parent of [...player.cells]) {
      if (player.cells.size >= rules.maxCells) break
      if (parent.mass < rules.minSplitMass || !allow(parent)) continue
      parent.mergeAt = mergeReadyAt(parent.mass, player, tick)
      setMass(parent, parent.mass / 2, this.size)
      const child = this.launch(
        parent,
        angle,
        rules.splitImpulse * (activeForm(player, tick)?.splitImpulse ?? 1),
        seq,
        tick,
      )
      const share = this.shareGrowth(parent, 2)
      if (share) this.growth.set(child.id, share)
      onSplit?.(parent, child)
      player.splitAt = tick + ticksFor(rules.splitCooldown)
    }
  }
  /** Mirror of the host's hazard fracture: absorb the hazard, then divide into equal pieces. */
  fracture(cellId: number, hazard: Entity, seq: number, tick: number, count: number) {
    const parent = this.byId.get(cellId)
    if (!parent || !this.player.cells.has(parent)) return false
    const pieces = Math.min(count, 1 + rules.maxCells - this.player.cells.size)
    const angle = hazardAngle(parent, hazard)
    setMass(parent, parent.mass + hazard.mass, this.size)
    if (pieces > 1) {
      const mass = parent.mass / pieces
      parent.mergeAt = mergeReadyAt(parent.mass, this.player, tick)
      setMass(parent, mass, this.size)
      const share = this.shareGrowth(parent, pieces)
      for (let i = 0; i < pieces - 1; i++) {
        const child = this.launch(
          parent,
          angle + (i * 2 * Math.PI) / (pieces - 1),
          rules.splitImpulse,
          seq,
          tick,
        )
        if (share) this.growth.set(child.id, share)
      }
    }
    return true
  }
}
