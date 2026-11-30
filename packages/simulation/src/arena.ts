import { arenaConfig as rules, simulationConfig } from '@mutant-io/game-config'
import {
  confine,
  groupCenter,
  idleInput,
  largestFittingMass,
  radiusForMass,
  setMass,
  type Cell,
  type Entity,
  type Food,
  type Hazard,
  type Pellet,
  type Player,
  type PlayerInput,
  type Point,
} from './entities.js'
import { stepSeconds as dt, ticksFor } from './fixed-step.js'
import { moveCell, updateAim, separateSiblings } from './movement.js'
import { SpatialHash } from './spatial-hash.js'
import type { ArenaEvent, ArenaEventKind } from './events.js'

/** One host owns this world. Only step advances time; rendering reads it between steps. */
export class Arena {
  tick = 0
  foodCount = 0
  readonly entities = new Map<number, Entity>()
  readonly players = new Map<number, Player>()
  readonly index = new SpatialHash<Entity>()
  readonly pellets = new Set<Pellet>()
  readonly hazards = new Set<Hazard>()
  private relocated: Point[] = []
  private deathPoints = new Map<number, Point>()
  /** Receipts for the most recent step. Hosts read them before advancing again. */
  readonly events: ArenaEvent[] = []
  readonly massFlow = { spawned: 0, adjusted: 0, decayed: 0, expired: 0, departed: 0 }
  private nextId = 1
  private randomState: number

  constructor(
    readonly seed: number,
    readonly foodTarget: number = rules.foodTarget,
  ) {
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
      throw new RangeError('Seed must be an unsigned 32-bit integer')
    if (!Number.isSafeInteger(foodTarget) || foodTarget < 0)
      throw new RangeError('Invalid food population')
    this.randomState = seed
  }
  random() {
    this.randomState = (Math.imul(1664525, this.randomState) + 1013904223) >>> 0
    return this.randomState / 4294967296
  }
  randomPoint(): Point {
    return { x: this.random() * rules.size, y: this.random() * rules.size }
  }
  private add<T extends Entity>(body: T): T {
    if (!Number.isFinite(body.x) || !Number.isFinite(body.y))
      throw new RangeError('Invalid spawn position')
    confine(body)
    this.entities.set(body.id, body)
    this.index.update(body)
    return body
  }
  addFood(point: Point = this.randomPoint()) {
    const food = this.add<Food>({
      id: this.nextId++,
      kind: 'food',
      x: point.x,
      y: point.y,
      mass: rules.foodMass,
      radius: rules.foodRadius,
    })
    this.foodCount++
    this.massFlow.spawned += food.mass
    return food
  }
  addHazard(point: Point) {
    const hazard = this.add<Hazard>({
      id: this.nextId++,
      kind: 'hazard',
      x: point.x,
      y: point.y,
      radius: rules.hazardRadius,
      previousX: point.x,
      previousY: point.y,
      vx: 0,
      vy: 0,
      mass: rules.hazardMass,
    })
    hazard.previousX = hazard.x
    hazard.previousY = hazard.y
    this.hazards.add(hazard)
    this.massFlow.spawned += hazard.mass
    return hazard
  }
  private newCell(owner: Player, position: Point, mass: number): Cell {
    const cell = this.add<Cell>({
      id: this.nextId++,
      kind: 'cell',
      owner: owner.id,
      x: position.x,
      y: position.y,
      previousX: position.x,
      previousY: position.y,
      vx: 0,
      vy: 0,
      impulseX: 0,
      impulseY: 0,
      mass,
      radius: radiusForMass(mass),
      mergeAt: this.tick,
      birthX: position.x,
      birthY: position.y,
      bornAt: this.tick,
    })
    cell.previousX = cell.x
    cell.previousY = cell.y
    owner.cells.add(cell)
    return cell
  }
  addPlayer(position: Point, mass: number = rules.startMass): Player {
    if (radiusForMass(mass) > rules.size / 2) throw new RangeError('Spawn mass exceeds arena size')
    const player: Player = {
      id: this.nextId++,
      cells: new Set(),
      aim: { x: 1, y: 0 },
      splitAt: this.tick,
      ejectAt: this.tick,
      bornAt: this.tick,
      diedAt: null,
      protectedUntil: 0,
      peakMass: mass,
      foodEaten: 0,
      cellsEaten: 0,
    }
    this.newCell(player, position, mass)
    this.players.set(player.id, player)
    this.massFlow.spawned += mass
    return player
  }
  private clearForSpawn(point: Point, radius: number) {
    const reach = radius + rules.spawnClearance
    if (
      point.x < radius ||
      point.x > rules.size - radius ||
      point.y < radius ||
      point.y > rules.size - radius
    )
      return false
    return this.index
      .query(point.x - reach, point.y - reach, point.x + reach, point.y + reach)
      .every(
        (body) =>
          (body.kind !== 'cell' && body.kind !== 'hazard') ||
          Math.hypot(body.x - point.x, body.y - point.y) > reach + body.radius,
      )
  }
  findSpawn(preferred?: Point, range = 0, awayFrom?: Point) {
    const radius = radiusForMass(rules.startMass)
    for (let i = 0; i < rules.spawnAttempts; i++) {
      let point: Point
      if (preferred && i < rules.spawnAttempts / 2) {
        const angle = this.random() * Math.PI * 2,
          distance = i === 0 ? 0 : range * (0.45 + 0.55 * this.random())
        point = {
          x: preferred.x + Math.cos(angle) * distance,
          y: preferred.y + Math.sin(angle) * distance,
        }
      } else point = this.randomPoint()
      if (
        awayFrom &&
        Math.hypot(point.x - awayFrom.x, point.y - awayFrom.y) < rules.respawnMinDistance
      )
        continue
      if (this.clearForSpawn(point, radius)) return point
    }
    return undefined
  }
  removePlayer(id: number) {
    const player = this.players.get(id)
    if (!player) return
    for (const cell of player.cells) {
      this.massFlow.departed += cell.mass
      this.remove(cell)
    }
    this.players.delete(id)
    this.deathPoints.delete(id)
  }
  respawn(id: number): boolean {
    const player = this.players.get(id)
    if (!player || player.diedAt === null) return false
    const point = this.findSpawn(undefined, 0, this.deathPoints.get(id))
    if (point) {
      this.deathPoints.delete(id)
      this.newCell(player, point, rules.startMass)
      Object.assign(player, {
        bornAt: this.tick,
        diedAt: null,
        protectedUntil: 0,
        peakMass: rules.startMass,
        foodEaten: 0,
        cellsEaten: 0,
        splitAt: this.tick,
        ejectAt: this.tick,
        aim: { x: 1, y: 0 },
      })
      this.massFlow.spawned += rules.startMass
      return true
    }
    return false
  }
  /** Explicit sandbox adjustment. Normal transfers never pass through this method. */
  setPlayerMass(id: number, total: number) {
    const player = this.players.get(id)
    if (
      !player?.cells.size ||
      !Number.isFinite(total) ||
      total < 1 ||
      radiusForMass(total) > rules.size / 2
    )
      return false
    const previous = groupCenter(player).mass
    for (const cell of player.cells) {
      setMass(cell, (cell.mass / previous) * total)
      this.index.update(cell)
    }
    this.massFlow.adjusted += total - previous
    player.peakMass = Math.max(player.peakMass, total)
    return true
  }
  private remove(body: Entity) {
    this.entities.delete(body.id)
    this.index.remove(body)
    if (body.kind === 'cell') {
      const owner = this.players.get(body.owner)!
      owner.cells.delete(body)
      if (!owner.cells.size) {
        owner.diedAt = this.tick
        this.deathPoints.set(owner.id, { x: body.x, y: body.y })
      }
    } else if (body.kind === 'food') this.foodCount--
    else if (body.kind === 'pellet') this.pellets.delete(body)
    else if (body.kind === 'hazard') this.hazards.delete(body)
  }
  private record(kind: ArenaEventKind, cell: Cell, from: Point = cell) {
    this.events.push({
      kind,
      owner: cell.owner,
      cellId: cell.id,
      x: cell.x,
      y: cell.y,
      radius: cell.radius,
      ...('id' in from && typeof from.id === 'number' ? { sourceId: from.id } : {}),
      ...(kind === 'consume' && 'owner' in from && typeof from.owner === 'number'
        ? { victimOwner: from.owner }
        : {}),
      fromX: from.x,
      fromY: from.y,
    })
  }
  private launchPiece(player: Player, parent: Cell, mass: number, angle: number) {
    const dx = Math.cos(angle),
      dy = Math.sin(angle)
    const child = this.newCell(
      player,
      { x: parent.x + dx * parent.radius, y: parent.y + dy * parent.radius },
      mass,
    )
    child.birthX = parent.x
    child.birthY = parent.y
    child.vx = parent.vx
    child.vy = parent.vy
    child.impulseX = dx * rules.splitImpulse
    child.impulseY = dy * rules.splitImpulse
    child.mergeAt = parent.mergeAt
    return child
  }
  private divide(player: Player, cell: Cell, count: number, angle: number) {
    const mass = cell.mass / count
    cell.mergeAt =
      this.tick + ticksFor(rules.mergeBase + Math.sqrt(cell.mass) * rules.mergePerSqrtMass)
    setMass(cell, mass)
    this.index.update(cell)
    for (let i = 0; i < count - 1; i++)
      this.launchPiece(player, cell, mass, angle + (i * 2 * Math.PI) / (count - 1))
  }
  private split(player: Player) {
    if (this.tick < player.splitAt) return
    const angle = Math.atan2(player.aim.y, player.aim.x)
    for (const cell of [...player.cells]) {
      if (player.cells.size >= rules.maxCells) break
      if (cell.mass < rules.minSplitMass) continue
      this.divide(player, cell, 2, angle)
      this.record('split', cell)
      player.splitAt = this.tick + ticksFor(rules.splitCooldown)
    }
  }
  private eject(player: Player) {
    if (this.tick < player.ejectAt) return
    for (const cell of player.cells) {
      if (cell.mass < rules.ejectMass + rules.ejectMinRemaining) continue
      setMass(cell, cell.mass - rules.ejectMass)
      this.index.update(cell)
      const radius = radiusForMass(rules.ejectMass)
      const distance = cell.radius + radius + rules.ejectClearance
      const x = cell.x + player.aim.x * distance,
        y = cell.y + player.aim.y * distance
      const pellet = this.add<Pellet>({
        kind: 'pellet',
        id: this.nextId++,
        owner: player.id,
        x,
        y,
        previousX: x,
        previousY: y,
        mass: rules.ejectMass,
        radius,
        vx: player.aim.x * rules.ejectImpulse,
        vy: player.aim.y * rules.ejectImpulse,
        edibleByOwnerAt: this.tick + ticksFor(rules.ejectOwnerGrace),
        expiresAt: this.tick + ticksFor(rules.ejectLifetime),
      })
      this.pellets.add(pellet)
      this.record('eject', cell, pellet)
      player.ejectAt = this.tick + ticksFor(rules.ejectCooldown)
    }
  }
  private moveHazards() {
    for (const h of this.hazards) {
      h.previousX = h.x
      h.previousY = h.y
      if (!h.vx && !h.vy) continue
      h.x += h.vx * dt
      h.y += h.vy * dt
      confine(h)
      const drag = Math.exp(-rules.hazardDrag * dt)
      h.vx = h.x <= h.radius || h.x >= rules.size - h.radius ? 0 : h.vx * drag
      h.vy = h.y <= h.radius || h.y >= rules.size - h.radius ? 0 : h.vy * drag
      if (Math.hypot(h.vx, h.vy) < 1) h.vx = h.vy = 0
      this.index.update(h)
    }
  }
  private hitHazard(p: Pellet) {
    const dx = p.x - p.previousX,
      dy = p.y - p.previousY,
      a = dx * dx + dy * dy
    let first: Hazard | undefined,
      firstTime = Infinity
    for (const h of this.index.query(
      Math.min(p.previousX, p.x) - p.radius,
      Math.min(p.previousY, p.y) - p.radius,
      Math.max(p.previousX, p.x) + p.radius,
      Math.max(p.previousY, p.y) + p.radius,
    )) {
      if (h.kind !== 'hazard') continue
      const ox = p.previousX - h.x,
        oy = p.previousY - h.y,
        c = ox * ox + oy * oy - (p.radius + h.radius) ** 2,
        b = ox * dx + oy * dy
      const disc = b * b - a * c
      const t = c <= 0 ? 0 : a > 0 && disc >= 0 ? (-b - Math.sqrt(disc)) / a : Infinity
      if (t >= 0 && t <= 1 && t < firstTime) {
        first = h
        firstTime = t
      }
    }
    if (!first) return false
    const speed = Math.hypot(p.vx, p.vy)
    if (speed > 0) {
      first.vx += (p.vx / speed) * Math.min(speed, rules.hazardPush)
      first.vy += (p.vy / speed) * Math.min(speed, rules.hazardPush)
      const scale = Math.max(1, Math.hypot(first.vx, first.vy) / rules.hazardMaxSpeed)
      first.vx /= scale
      first.vy /= scale
    }
    first.mass += p.mass
    this.remove(p)
    return true
  }
  private replaceHazards() {
    for (const old of this.relocated) {
      const r = rules.hazardRadius,
        span = rules.size - 2 * r
      // The opposite half of the arena is a bounded fallback even in a packed world.
      let destination = {
        x: r + ((old.x - r + span / 2) % span),
        y: r + ((old.y - r + span / 2) % span),
      }
      for (let i = 0; i < rules.spawnAttempts; i++) {
        const point = { x: r + this.random() * span, y: r + this.random() * span }
        if (Math.hypot(point.x - old.x, point.y - old.y) < rules.hazardRelocationDistance) continue
        destination = point
        if (this.clearForSpawn(point, r)) break
      }
      this.addHazard(destination)
    }
    this.relocated.length = 0
  }
  private movePellets() {
    const drag = Math.exp(-rules.ejectDrag * dt)
    for (const pellet of this.pellets) {
      if (this.tick >= pellet.expiresAt) {
        this.massFlow.expired += pellet.mass
        this.remove(pellet)
        continue
      }
      pellet.previousX = pellet.x
      pellet.previousY = pellet.y
      pellet.x += pellet.vx * dt
      pellet.y += pellet.vy * dt
      pellet.vx *= drag
      pellet.vy *= drag
      confine(pellet)
      if (!this.hitHazard(pellet)) this.index.update(pellet)
    }
  }
  private siblings(player: Player) {
    // The ownership cap bounds this pass to 120 pairs. Sets retain ascending birth ID.
    for (const a of player.cells)
      for (const b of player.cells) {
        if (b.id <= a.id) continue
        const dx = b.x - a.x,
          dy = b.y - a.y,
          distance = Math.hypot(dx, dy),
          radii = a.radius + b.radius
        if (distance >= radii) continue
        const ready = this.tick >= Math.max(a.mergeAt, b.mergeAt)
        const mass = a.mass + b.mass,
          fraction = b.mass / mass
        if (ready) {
          if (distance > radii * rules.mergeOverlap || mass > largestFittingMass) continue
          a.x += dx * fraction
          a.y += dy * fraction
          a.vx += (b.vx - a.vx) * fraction
          a.vy += (b.vy - a.vy) * fraction
          a.impulseX += (b.impulseX - a.impulseX) * fraction
          a.impulseY += (b.impulseY - a.impulseY) * fraction
          this.remove(b)
          setMass(a, mass)
          this.record('merge', a, b)
        } else {
          separateSiblings(a, b, dx, dy, distance)
          this.index.update(b)
        }
        this.index.update(a)
      }
  }
  private interact(cell: Cell) {
    const player = this.players.get(cell.owner)!
    const r = cell.radius
    const protectedPlayer = player.protectedUntil > this.tick
    const nearby = this.index.query(cell.x - r, cell.y - r, cell.x + r, cell.y + r)
    for (const target of nearby) {
      const distance = Math.hypot(cell.x - target.x, cell.y - target.y)
      if (target.kind === 'hazard') {
        if (distance > cell.radius + target.radius) continue
        if (
          protectedPlayer ||
          cell.mass < rules.hazardMinMass ||
          cell.mass + target.mass > largestFittingMass
        )
          continue
        this.remove(target)
        this.relocated.push({ x: target.x, y: target.y })
        setMass(cell, cell.mass + target.mass)
        const pieces = Math.min(rules.hazardPieces, 1 + rules.maxCells - player.cells.size)
        if (pieces > 1) this.divide(player, cell, pieces, this.random() * 2 * Math.PI)
        this.index.update(cell)
        this.record(pieces > 1 ? 'fracture' : 'feed', cell, target)
        continue
      }
      if (
        target.kind === 'cell' &&
        (target.owner === cell.owner ||
          protectedPlayer ||
          this.players.get(target.owner)!.protectedUntil > this.tick ||
          cell.mass < target.mass * rules.consumeRatio)
      )
        continue
      if (
        target.kind === 'pellet' &&
        target.owner === cell.owner &&
        this.tick < target.edibleByOwnerAt
      )
        continue
      if (
        distance > cell.radius - target.radius * rules.consumeDepth ||
        cell.mass + target.mass > largestFittingMass
      )
        continue
      this.remove(target)
      setMass(cell, cell.mass + target.mass)
      this.record(target.kind === 'cell' ? 'consume' : 'feed', cell, target)
      if (target.kind === 'cell' && !this.players.get(target.owner)!.cells.size)
        this.record('death', target)
      this.index.update(cell)
      if (target.kind === 'cell') player.cellsEaten++
      if (target.kind === 'food') player.foodEaten++
    }
  }
  step(inputs?: ReadonlyMap<number, PlayerInput>) {
    this.events.length = 0
    this.tick++
    const actors: Cell[] = []
    for (const player of this.players.values()) {
      if (!player.cells.size) continue
      const input = inputs?.get(player.id) ?? idleInput
      const center = groupCenter(player)
      updateAim(player, input.steering, center)
      if (input.split || input.eject) player.protectedUntil = 0
      if (input.split) this.split(player)
      if (input.eject) this.eject(player)
      for (const cell of player.cells) {
        cell.previousX = cell.x
        cell.previousY = cell.y
        moveCell(cell, input.steering, center)
        if (cell.mass > rules.decayAboveMass) {
          const loss = (cell.mass - rules.decayAboveMass) * rules.decayPerSecond * dt
          setMass(cell, cell.mass - loss)
          this.massFlow.decayed += loss
        }
        this.index.update(cell)
      }
      this.siblings(player)
      actors.push(...player.cells)
    }
    this.moveHazards()
    this.movePellets()
    actors.sort((a, b) => b.mass - a.mass || a.id - b.id)
    for (const cell of actors) if (this.entities.has(cell.id)) this.interact(cell)
    for (const player of this.players.values()) {
      if (!player.cells.size) continue
      const { mass } = groupCenter(player)
      player.peakMass = Math.max(player.peakMass, mass)
      if (
        (this.tick - player.bornAt) % simulationConfig.ticksPerSecond === 0 &&
        mass > rules.metabolicFloor
      ) {
        // Charge the living group once, so splitting cannot protect mass from decay.
        const loss = Math.min(mass - rules.metabolicFloor, mass * rules.metabolicRatePerSecond)
        for (const cell of player.cells) {
          setMass(cell, cell.mass * (1 - loss / mass))
          this.index.update(cell)
        }
        this.massFlow.decayed += loss
      }
    }
    this.replaceHazards()
    const replenish = Math.min(rules.foodPerTick, this.foodTarget - this.foodCount)
    for (let i = 0; i < replenish; i++) this.addFood()
  }
}
