import {
  arenaConfig as rules,
  simulationConfig,
  worldEventRules,
  speciesRules,
  isSpecies,
  isCounterTool,
  counterTools,
  counterToolStartingUses,
  type CounterTool,
  type Species,
} from '@mutant-io/game-config'
import {
  confine,
  groupCenter,
  rankingMass,
  idleInput,
  neutralEvolution,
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
import { moveCell, updateAim, separateSiblings, splitLaunch, mergeReadyAt } from './movement.js'
import {
  purchaseFailure,
  abilityPackFailure,
  packMassFailure,
  nextPurchased,
  activeForm,
  activeAbility,
  isPhased,
  abilityFailure,
} from './evolution.js'
import { castCounterTool } from './counter-tools.js'
import { absorptionVerdict, hazardAngle, hazardPieces } from './absorption.js'
import { WorldEvents } from './world-events.js'
import { SpatialHash } from './spatial-hash.js'
import { moveWithinWalls } from './walls.js'
import type { ArenaEvent, ArenaEventKind } from './events.js'

/** One host owns this world. Only step advances time; rendering reads it between steps. */
export class Arena {
  readonly worldEvents: WorldEvents
  tick = 0
  foodCount = 0
  readonly entities = new Map<number, Entity>()
  readonly players = new Map<number, Player>()
  readonly index = new SpatialHash<Entity>()
  readonly pellets = new Set<Pellet>()
  readonly hazards = new Set<Hazard>()
  private readonly pelletTurns: Point[] = []
  private relocated: Point[] = []
  private deathPoints = new Map<number, Point>()
  /** Receipts for the most recent step. Hosts read them before advancing again. */
  readonly events: ArenaEvent[] = []
  readonly actionFailures = new Map<number, string>()
  readonly massFlow = {
    abilitySpent: 0,
    toolSpent: 0,
    spawned: 0,
    adjusted: 0,
    decayed: 0,
    expired: 0,
    departed: 0,
  }
  private spikeContacts = new Map<number, Set<number>>()
  /** Ticks a rival pose may be rewound for an attacker's view. 0 disables compensation. */
  lagCompensationTicks = 0
  private nextId = 1
  private randomState: number

  constructor(
    readonly seed: number,
    readonly foodTarget: number = rules.foodTarget,
    eventFrequency: 'standard' | 'frequent' | 'off' = 'standard',
  ) {
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
      throw new RangeError('Seed must be an unsigned 32-bit integer')
    if (!Number.isSafeInteger(foodTarget) || foodTarget < 0)
      throw new RangeError('Invalid food population')
    this.randomState = seed
    this.worldEvents = new WorldEvents(seed, eventFrequency)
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
  addFood(point: Point = this.randomPoint(), eventId?: number) {
    const food = this.add<Food>({
      id: this.nextId++,
      kind: 'food',
      x: point.x,
      y: point.y,
      ...(eventId === undefined ? {} : { eventId }),
      mass:
        rules.foodMass *
        (eventId === undefined ? 1 : worldEventRules['golden-rain'].foodMultiplier),
      radius: rules.foodRadius,
    })
    if (eventId === undefined) this.foodCount++
    this.massFlow.spawned += food.mass
    return food
  }
  expireEventFood(id: number) {
    const food = this.entities.get(id)
    if (food?.kind === 'food' && food.eventId !== undefined) {
      this.massFlow.expired += food.mass
      this.remove(food)
    }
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
      ...neutralEvolution(counterToolStartingUses),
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
      opponentsDefeated: 0,
      partialLosses: 0,
      bestRank: null,
      lastSpecies: null,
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
      if (!this.worldEvents.blocksSpawn(point, radius) && this.clearForSpawn(point, radius))
        return point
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
    this.worldEvents.forgetOwner(id)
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
        ...neutralEvolution(counterToolStartingUses),
        bornAt: this.tick,
        diedAt: null,
        protectedUntil: 0,
        peakMass: rules.startMass,
        foodEaten: 0,
        cellsEaten: 0,
        opponentsDefeated: 0,
        partialLosses: 0,
        bestRank: null,
        lastSpecies: null,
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
    this.worldEvents.forget(body.id)
    this.entities.delete(body.id)
    this.index.remove(body)
    if (body.kind === 'cell') {
      const owner = this.players.get(body.owner)!
      owner.cells.delete(body)
      if (!owner.cells.size) {
        this.spikeContacts.delete(owner.id)
        Object.assign(owner, neutralEvolution())
        owner.diedAt = this.tick
        this.deathPoints.set(owner.id, { x: body.x, y: body.y })
      }
    } else if (body.kind === 'food' && body.eventId === undefined) this.foodCount--
    else if (body.kind === 'pellet') this.pellets.delete(body)
    else if (body.kind === 'hazard') this.hazards.delete(body)
  }
  private record(kind: ArenaEventKind, cell: Cell, from: Point = cell) {
    this.events.push({
      kind,
      ...((kind === 'evolve' || kind === 'ability-start' || kind === 'ability-end') &&
      this.players.get(cell.owner)?.species
        ? { species: this.players.get(cell.owner)!.species! }
        : {}),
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
  cancelAbility(player: Player) {
    if (!player.abilityUntil) return
    this.spikeContacts.delete(player.id)
    player.abilityUntil = 0
    player.revealedUntil = 0
    const first = player.cells.values().next().value
    if (first) this.record('ability-end', first)
  }
  private spendPackMass(player: Player, totalMass: number, cost: number) {
    const fraction = 1 - cost / totalMass
    for (const cell of player.cells) {
      setMass(cell, cell.mass * fraction)
      this.index.update(cell)
    }
  }
  private buyAbility(player: Player, id: Species, mass: number) {
    const failure = abilityPackFailure(player, id, mass)
    if (failure) {
      this.actionFailures.set(player.id, failure)
      return
    }
    const pack = speciesRules[id].ability
    this.spendPackMass(player, mass, pack.cost)
    this.massFlow.abilitySpent += pack.cost
    player.charges[id] = (player.charges[id] ?? 0) + pack.charges
  }
  private buyTool(player: Player, tool: CounterTool) {
    const { cost, uses } = counterTools[tool].pack
    const mass = groupCenter(player).mass
    const failure = packMassFailure(mass, cost)
    if (failure) {
      this.actionFailures.set(player.id, failure)
      return
    }
    this.spendPackMass(player, mass, cost)
    this.massFlow.toolSpent += cost
    player.toolCharges[tool] += uses
  }
  private evolutionInput(player: Player, input: PlayerInput, mass: number) {
    const first = player.cells.values().next().value!
    if (player.abilityUntil && this.tick >= player.abilityUntil) this.cancelAbility(player)
    const aggressive = input.split || input.eject
    if (aggressive && activeAbility(player, this.tick)?.cancelsOnAggression)
      this.cancelAbility(player)
    const equip = input.evolve ?? (input.cycle ? nextPurchased(player) : undefined)
    if (input.cycle && !equip)
      this.actionFailures.set(player.id, 'Buy a pack with available charges.')
    if (equip !== undefined) {
      if (!isSpecies(equip)) return
      const failure = purchaseFailure(player, equip, mass)
      if (failure || (equip !== player.species && activeAbility(player, this.tick))) {
        this.actionFailures.set(player.id, failure ?? 'Switch after the active ability ends.')
        return
      }
      if (player.charges[equip] === undefined) {
        this.buyAbility(player, equip, mass)
      }
      if (player.species !== equip) {
        player.species = player.lastSpecies = equip
        this.record('evolve', first)
      }
    }
    if (!input.ability) return
    const failure = abilityFailure(player, this.tick)
    if (failure) {
      this.actionFailures.set(player.id, failure)
      return
    }
    const equipped = player.species!
    const ability = speciesRules[equipped].ability
    if (aggressive && ability.cancelsOnAggression) {
      this.actionFailures.set(player.id, 'Release split and eject to use stealth.')
      return
    }
    player.charges[equipped] = player.charges[equipped]! - 1
    if (ability.effect === 'spikes') this.spikeContacts.set(player.id, new Set())
    player.protectedUntil = 0
    player.abilityAim = { ...player.aim }
    player.abilityStartedAt = this.tick
    player.abilityUntil = this.tick + ticksFor(ability.duration)
    player.abilityReadyAt = this.tick + ticksFor(ability.cooldown)
    this.record('ability-start', first)
  }
  private launchPiece(player: Player, parent: Cell, mass: number, angle: number, impulse: number) {
    const pose = splitLaunch(parent, angle, impulse)
    const child = this.newCell(player, pose, mass)
    child.birthX = pose.birthX
    child.birthY = pose.birthY
    child.vx = pose.vx
    child.vy = pose.vy
    child.impulseX = pose.impulseX
    child.impulseY = pose.impulseY
    child.mergeAt = parent.mergeAt
    return child
  }
  private divide(player: Player, cell: Cell, count: number, angle: number, voluntary = false) {
    const mass = cell.mass / count
    cell.mergeAt = mergeReadyAt(cell.mass, player, this.tick)
    setMass(cell, mass)
    this.index.update(cell)
    for (let i = 0; i < count - 1; i++)
      this.launchPiece(
        player,
        cell,
        mass,
        angle + (i * 2 * Math.PI) / (count - 1),
        rules.splitImpulse * (voluntary ? (activeForm(player, this.tick)?.splitImpulse ?? 1) : 1),
      )
  }
  private split(player: Player) {
    if (this.tick < player.splitAt) return
    const angle = Math.atan2(player.aim.y, player.aim.x)
    for (const cell of [...player.cells]) {
      if (player.cells.size >= rules.maxCells) break
      if (cell.mass < rules.minSplitMass) continue
      this.divide(player, cell, 2, angle, true)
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
      const bounce = moveWithinWalls(h, h.vx * dt, h.vy * dt)
      const drag = Math.exp(-rules.hazardDrag * dt)
      h.vx *= drag * bounce.x
      h.vy *= drag * bounce.y
      if (Math.hypot(h.vx, h.vy) < 1) h.vx = h.vy = 0
      this.index.update(h)
    }
  }
  private hitHazard(p: Pellet, from: Point, to: Point) {
    const hit = this.index.firstHit(
      from,
      to,
      p.radius,
      (body): body is Hazard => body.kind === 'hazard',
    )
    if (!hit) return false
    const hazard = hit.body
    const dx = to.x - from.x,
      dy = to.y - from.y
    const length = Math.hypot(dx, dy)
    if (length) {
      hazard.vx += (dx / length) * rules.hazardPush
      hazard.vy += (dy / length) * rules.hazardPush
      const scale = Math.max(1, Math.hypot(hazard.vx, hazard.vy) / rules.hazardMaxSpeed)
      hazard.vx /= scale
      hazard.vy /= scale
    }
    hazard.mass += p.mass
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
      const turns = this.pelletTurns
      turns.length = 0
      let from = { x: pellet.x, y: pellet.y }
      const bounce = moveWithinWalls(pellet, pellet.vx * dt, pellet.vy * dt, turns)
      pellet.vx *= drag * bounce.x
      pellet.vy *= drag * bounce.y
      if (this.worldEvents.pulling) {
        const beforePull = { x: pellet.x, y: pellet.y }
        this.worldEvents.pullPellet(pellet)
        if (beforePull.x !== pellet.x || beforePull.y !== pellet.y) turns.push(beforePull)
      }
      turns.push(pellet)
      let absorbed = false
      for (const to of turns) {
        if (this.hitHazard(pellet, from, to)) {
          absorbed = true
          break
        }
        from = to
      }
      if (!absorbed) this.index.update(pellet)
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
  private applySpikes() {
    for (const [owner, hit] of this.spikeContacts) {
      for (const cell of this.players.get(owner)!.cells) {
        const r = cell.radius
        for (const target of this.index.query(cell.x - r, cell.y - r, cell.x + r, cell.y + r)) {
          if (
            target.kind !== 'cell' ||
            target.owner === owner ||
            hit.has(target.owner) ||
            target.mass < rules.minSplitMass ||
            Math.hypot(cell.x - target.x, cell.y - target.y) > r + target.radius
          )
            continue
          const rival = this.players.get(target.owner)!
          if (
            rival.cells.size >= rules.maxCells ||
            rival.protectedUntil > this.tick ||
            activeAbility(rival, this.tick)?.blocksDueling
          )
            continue
          hit.add(rival.id)
          this.divide(rival, target, 2, Math.atan2(target.y - cell.y, target.x - cell.x))
          this.record('fracture', target, cell)
        }
      }
    }
  }
  /** Rival poses at the end of recent ticks, kept only while lag compensation is enabled. */
  private poseHistory = new Map<
    number,
    Map<number, { x: number; y: number; radius: number; guarded: boolean }>
  >()
  private views = new Map<number, number>()
  /** Rival absorptions that succeeded only against a recent historical pose. */
  lagCompensatedAbsorptions = 0
  private recordPoses() {
    const cap = this.lagCompensationTicks
    if (cap <= 0) {
      this.poseHistory.clear()
      return
    }
    const poses = new Map<number, { x: number; y: number; radius: number; guarded: boolean }>()
    for (const player of this.players.values()) {
      // A pose taken while shielded or defending can never justify a later absorption.
      const guarded =
        player.protectedUntil > this.tick ||
        isPhased(player, this.tick) ||
        !!activeAbility(player, this.tick)?.blocksDueling
      for (const c of player.cells) poses.set(c.id, { x: c.x, y: c.y, radius: c.radius, guarded })
    }
    this.poseHistory.set(this.tick, poses)
    this.poseHistory.delete(this.tick - cap - 1)
  }
  /**
   * The pose a lagging attacker saw. The view is clamped to the configured window, the target must
   * still touch the attacker now, and every current mass, protection and defense rule still applies.
   */
  private compensatedPose(cell: Cell, target: Cell) {
    const view = this.views.get(cell.owner)
    if (view === undefined || this.lagCompensationTicks <= 0) return undefined
    const tick = Math.max(this.tick - this.lagCompensationTicks, Math.min(this.tick - 1, view))
    const pose = this.poseHistory.get(tick)?.get(target.id)
    if (!pose || pose.guarded) return undefined
    if (Math.hypot(cell.x - target.x, cell.y - target.y) > cell.radius + target.radius)
      return undefined
    return pose
  }
  private interact(cell: Cell) {
    const player = this.players.get(cell.owner)!
    if (isPhased(player, this.tick)) return
    const r = cell.radius
    const nearby = this.index.query(cell.x - r, cell.y - r, cell.x + r, cell.y + r)
    for (const target of nearby) {
      if (target.kind === 'hazard') {
        const pieces = hazardPieces(player, cell, target, this.tick)
        if (!pieces) continue
        this.remove(target)
        this.relocated.push({ x: target.x, y: target.y })
        const angle = hazardAngle(cell, target)
        setMass(cell, cell.mass + target.mass)
        if (pieces > 1) this.divide(player, cell, pieces, angle)
        this.index.update(cell)
        this.record(pieces > 1 ? 'fracture' : 'feed', cell, target)
        continue
      }
      let verdict = absorptionVerdict(this, cell, target)
      if (verdict.reason === 'distance' && target.kind === 'cell') {
        const pose = this.compensatedPose(cell, target)
        // Use the larger of the historical and current radius so rewinding never widens the reach.
        if (pose) {
          verdict = absorptionVerdict(
            this,
            cell,
            target,
            pose,
            Math.max(pose.radius, target.radius),
          )
          if (!verdict.reason) this.lagCompensatedAbsorptions++
        }
      }
      if (verdict.reason) continue
      if (target.kind === 'food') this.worldEvents.collect(player.id, target)
      this.remove(target)
      setMass(cell, cell.mass + target.mass)
      this.record(target.kind === 'cell' ? 'consume' : 'feed', cell, target)
      if (target.kind === 'cell') {
        const rival = this.players.get(target.owner)!
        if (rival.cells.size) rival.partialLosses++
        else {
          player.opponentsDefeated++
          this.record('death', target)
        }
      }
      this.index.update(cell)
      if (target.kind === 'cell') player.cellsEaten++
      if (target.kind === 'food') player.foodEaten++
    }
  }
  step(inputs?: ReadonlyMap<number, PlayerInput>) {
    this.actionFailures.clear()
    this.events.length = 0
    this.tick++
    this.worldEvents.advance(this)
    const actors: Cell[] = []
    const casts: { player: Player; tool: CounterTool }[] = []
    for (const player of this.players.values()) {
      if (!player.cells.size) continue
      const input = inputs?.get(player.id) ?? idleInput
      if (input.view === undefined) this.views.delete(player.id)
      else this.views.set(player.id, input.view)
      const center = groupCenter(player)
      updateAim(player, input.steering, center)
      this.evolutionInput(player, input, center.mass)
      if (input.buyAbility && isSpecies(input.buyAbility))
        this.buyAbility(player, input.buyAbility, groupCenter(player).mass)
      if (input.buyTool && isCounterTool(input.buyTool)) this.buyTool(player, input.buyTool)
      if (input.tool && isCounterTool(input.tool)) casts.push({ player, tool: input.tool })
      if (input.split || input.eject) player.protectedUntil = 0
      if (input.split) this.split(player)
      if (input.eject) this.eject(player)
      for (const cell of player.cells) {
        cell.previousX = cell.x
        cell.previousY = cell.y
        moveCell(cell, input.steering, center, player, this.tick)
        this.worldEvents.pullCell(this, cell, player)
        if (cell.mass > rules.decayAboveMass) {
          const loss =
            (cell.mass - rules.decayAboveMass) *
            rules.decayPerSecond *
            dt *
            (activeForm(player, this.tick)?.excessDecay ?? 1)
          setMass(cell, cell.mass - loss)
          this.massFlow.decayed += loss
        }
        this.index.update(cell)
      }
      this.siblings(player)
      actors.push(...player.cells)
    }
    for (const cast of casts.sort((a, b) => a.player.id - b.player.id))
      castCounterTool(this, cast.player, cast.tool)
    this.worldEvents.moveFood(this)
    this.moveHazards()
    this.movePellets()
    this.applySpikes()
    actors.sort((a, b) => b.mass - a.mass || a.id - b.id)
    for (const cell of actors) if (this.entities.has(cell.id)) this.interact(cell)
    const ranked: { player: Player; mass: number }[] = []
    for (const player of this.players.values()) {
      if (!player.cells.size) continue
      const { mass } = groupCenter(player)
      player.peakMass = Math.max(player.peakMass, mass)
      let livingMass = mass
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
        livingMass -= loss
      }
      ranked.push({ player, mass: rankingMass(livingMass) })
    }
    ranked.sort((a, b) => b.mass - a.mass || a.player.id - b.player.id)
    ranked.forEach(({ player }, i) => {
      player.bestRank = Math.min(player.bestRank ?? Infinity, i + 1)
    })
    this.replaceHazards()
    const replenish = Math.min(rules.foodPerTick, this.foodTarget - this.foodCount)
    for (let i = 0; i < replenish; i++) this.addFood()
    this.recordPoses()
  }
}
