import { survivalZone, survivalDrain, survivalFoodRing, SurvivalSupplies } from './survival.js'
import {
  arenaConfig as rules,
  duelConfig,
  gameModes,
  modeFoodTarget,
  type GameModeRules,
  simulationConfig,
  networkConfig,
  worldEventRules,
  speciesRules,
  isSpecies,
  arenaPickupConfig,
  counterToolIds,
  speciesChoices,
  type ArenaPickup,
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
  fittingMass,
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
  beginAbility,
  purchaseFailure,
  abilityPackFailure,
  packGrantFailure,
  packMassFailure,
  activeForm,
  activeAbility,
  isPhased,
  abilityFailure,
  castFailure,
} from './evolution.js'
import { castCounterTool } from './counter-tools.js'
import {
  absorptionVerdict,
  hazardAngle,
  hazardPieces,
  type AbsorptionVerdict,
} from './absorption.js'
import { AbsorptionHistory, rewindTicks, type RewindDecision } from './absorption-history.js'
import { RivalMotion, type SweptContact } from './rival-motion.js'
import { CombatRecords } from './combat-records.js'
import { WorldEvents } from './world-events.js'
import { SpatialHash } from './spatial-hash.js'
import { launchPellet, pelletImpact, pushHazard, stepHazard, stepPellet } from './ejection.js'
import type { ArenaEvent, ArenaEventKind } from './events.js'

import { duelFood, duelPickup, duelSpawn, seedDuelField } from './duel-field.js'

interface DeferredContact {
  cell: Cell
  target: Cell
  current: AbsorptionVerdict
  rewind: RewindDecision
  endpointCandidate: boolean
  sweptCandidate: boolean
}
/** One-time boosts for a single life. The host has already charged them. */
export interface LifeBoost {
  /** Starting mass when larger than the owner's usual start. */
  startMass?: number
  /** Multiplies the mass gained from food for this life. */
  foodGrowth?: number
}
export interface RivalDecision {
  tick: number
  attacker: Cell
  target: Cell
  attackerState: Pick<Player, 'bornAt' | 'species' | 'abilityUntil' | 'protectedUntil'>
  targetState: RivalDecision['attackerState']
  endpointCandidate: boolean
  sweptCandidate: boolean
  current: AbsorptionVerdict
  sweep?: SweptContact
  rewind?: RewindDecision
  outcome: 'endpoint' | 'swept' | 'historical' | 'rejected' | 'superseded'
}
/** One host owns this world. Only step advances time; rendering reads it between steps. */
export class Arena {
  private readonly survivalSupplies: SurvivalSupplies | undefined
  private readonly combat = new CombatRecords()
  readonly worldEvents: WorldEvents
  tick = 0
  foodCount = 0
  readonly entities = new Map<number, Entity>()
  readonly players = new Map<number, Player>()
  readonly index: SpatialHash<Entity>
  readonly foodTarget: number
  readonly pellets = new Set<Pellet>()
  readonly hazards = new Set<Hazard>()
  private readonly pelletTurns: Point[] = []
  private relocated: Point[] = []
  private deathPoints = new Map<number, Point>()
  /** Receipts for the most recent step. Hosts read them before advancing again. */
  readonly events: ArenaEvent[] = []
  readonly survivalDeaths = new Set<number>()
  readonly actionFailures = new Map<number, string>()
  readonly massFlow = {
    abilitySpent: 0,
    toolSpent: 0,
    spawned: 0,
    adjusted: 0,
    decayed: 0,
    expired: 0,
    departed: 0,
    /** Mass removed from cells above their owner's `cellMassLimit`. */
    capped: 0,
    /** Extra food mass from a life's growth multiplier. */
    boosted: 0,
  }
  private spikeContacts = new Map<number, Set<number>>()
  /** Ticks a rival pose may be rewound for an attacker's view. 0 disables compensation. */
  private rewindWindow = 0
  get lagCompensationTicks() {
    return this.rewindWindow
  }
  set lagCompensationTicks(ticks: number) {
    this.rewindWindow = Number.isFinite(ticks)
      ? Math.max(0, Math.min(Math.floor(ticks), rewindTicks(networkConfig.maxLagCompensationMs)))
      : 0
  }
  /** Optional host-local collision trace. Never sent to a player or stored by the simulation. */
  onRivalDecision?: (decision: RivalDecision) => void
  private readonly rivalMotion: RivalMotion
  private readonly rewindHistory = new AbsorptionHistory()
  private readonly cellTurns: Point[] = []
  lagCompensatedAbsorptions = 0
  private pickupCounts = { abilities: 0, counters: 0 }
  private nextId = 1
  private randomState: number

  constructor(
    readonly seed: number,
    foodTarget?: number,
    eventFrequency?: 'standard' | 'frequent' | 'off',
    readonly mode: GameModeRules = gameModes.endless,
  ) {
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
      throw new RangeError('Seed must be an unsigned 32-bit integer')
    this.foodTarget = foodTarget ?? modeFoodTarget(mode)
    if (!Number.isSafeInteger(this.foodTarget) || this.foodTarget < 0)
      throw new RangeError('Invalid food population')
    this.index = new SpatialHash<Entity>(this.size)
    this.rivalMotion = new RivalMotion(this.size)
    this.maxCellMass = fittingMass(this.size)
    this.randomState = seed
    this.survivalSupplies = mode.survival ? new SurvivalSupplies() : undefined
    this.worldEvents = new WorldEvents(seed, eventFrequency ?? mode.events, this.size)
  }
  readonly maxCellMass: number
  get size() {
    return this.mode.arenaSize
  }
  readonly teams = new Map<number, number>()
  teammates(a: number, b: number) {
    return this.teams.size > 0 && this.teams.has(a) && this.teams.get(a) === this.teams.get(b)
  }
  random() {
    this.randomState = (Math.imul(1664525, this.randomState) + 1013904223) >>> 0
    return this.randomState / 4294967296
  }
  randomPoint(): Point {
    return { x: this.random() * this.size, y: this.random() * this.size }
  }
  private add<T extends Entity>(body: T): T {
    if (!Number.isFinite(body.x) || !Number.isFinite(body.y))
      throw new RangeError('Invalid spawn position')
    confine(body, this.size)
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
  addPickup(point: Point, pickup: ArenaPickup) {
    if (!this.mode.abilities) return this.addFood(point)
    const food = this.add<Food>({
      id: this.nextId++,
      kind: 'food',
      x: point.x,
      y: point.y,
      radius: arenaPickupConfig.radius,
      mass: rules.foodMass,
      pickup,
    })
    this.pickupCounts[isCounterTool(pickup) ? 'counters' : 'abilities']++
    this.massFlow.spawned += food.mass
    return food
  }
  private replenishPickups() {
    if (!this.mode.abilities || this.mode.survival) return
    for (const group of ['abilities', 'counters'] as const) {
      if (this.mode.symmetricField) {
        const pairs = group === 'counters' ? duelConfig.counterPairs : duelConfig.abilityPairs
        if (pairs * 2 - this.pickupCounts[group] >= 2) duelPickup(this, group === 'counters')
        continue
      }
      const target = Math.floor((this.foodTarget * arenaPickupConfig[group]) / rules.foodTarget)
      if (this.pickupCounts[group] >= target) continue
      const pool = group === 'counters' ? counterToolIds : speciesChoices
      const pickup = pool[Math.floor(this.random() * pool.length)]!
      this.addPickup(this.randomPoint(), pickup)
    }
  }
  expireEventFood(id: number) {
    const food = this.entities.get(id)
    if (food?.kind === 'food' && food.eventId !== undefined) {
      this.massFlow.expired += food.mass
      this.remove(food)
    }
  }
  expireObjectivePellet(pellet: Pellet) {
    if (this.entities.get(pellet.id) !== pellet) return false
    this.massFlow.expired += pellet.mass
    this.remove(pellet)
    return true
  }
  transferThroughGate(player: Player, entry: Point, exit: Point) {
    const dx = exit.x - entry.x,
      dy = exit.y - entry.y
    for (const cell of player.cells) {
      const x = cell.x + dx,
        y = cell.y + dy,
        r = cell.radius
      if (x < r || y < r || x > this.size - r || y > this.size - r) return false
      if (
        this.index
          .query(
            x - r - rules.spawnClearance,
            y - r - rules.spawnClearance,
            x + r + rules.spawnClearance,
            y + r + rules.spawnClearance,
          )
          .some(
            (e) =>
              (e.kind === 'hazard' || (e.kind === 'cell' && e.owner !== player.id)) &&
              Math.hypot(x - e.x, y - e.y) <= r + e.radius + rules.spawnClearance,
          )
      )
        return false
    }
    for (const cell of player.cells) {
      cell.x += dx
      cell.y += dy
      cell.previousX = cell.x
      cell.previousY = cell.y
      this.breakCellHistory(cell.id)
      this.index.update(cell)
    }
    return true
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
  /**
   * Adds an owner with a host-granted growth boost. Modes without growth boosts ignore it, so every
   * owner there starts with the mode's mass and has no cell limit.
   */
  addBoostedPlayer(
    position: Point,
    boost: { startMass: number; cellMassLimit: number },
    life?: LifeBoost,
  ) {
    if (!this.mode.growthBoosts) return this.addPlayer(position)
    const player = this.addPlayer(
      position,
      this.lifeStart(boost.startMass, boost.cellMassLimit, life),
    )
    player.startMass = boost.startMass
    player.cellMassLimit = boost.cellMassLimit
    if (life?.foodGrowth && life.foodGrowth > 1) player.foodGrowth = life.foodGrowth
    return player
  }
  /** A one-time boost's starting mass, when larger, held under the owner's cell limit. */
  private lifeStart(base: number, limit: number | undefined, life: LifeBoost | undefined) {
    const start = Math.max(base, life?.startMass ?? 0)
    return limit === undefined ? start : Math.min(start, limit)
  }
  addPlayer(position: Point, mass: number = this.mode.startingMass): Player {
    if (radiusForMass(mass) > this.size / 2) throw new RangeError('Spawn mass exceeds arena size')
    const player: Player = {
      ...neutralEvolution(this.mode.abilities ? counterToolStartingUses : 0),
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
      combat: null,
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
      point.x > this.size - radius ||
      point.y < radius ||
      point.y > this.size - radius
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
  findSpawn(preferred?: Point, range = 0, awayFrom?: Point, stayNear = false) {
    const radius = radiusForMass(this.mode.startingMass)
    for (let i = 0; i < rules.spawnAttempts; i++) {
      let point: Point
      if (preferred && (stayNear || i < rules.spawnAttempts / 2)) {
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
    this.combat.forget(id)
    this.teams.delete(id)
    this.players.delete(id)
    this.deathPoints.delete(id)
  }
  dispose() {
    this.worldEvents.cancel(this)
    this.survivalSupplies?.clear(this)
    for (const id of this.players.keys()) this.removePlayer(id)
    for (const body of this.entities.values()) {
      this.massFlow.departed += body.mass
      this.remove(body)
    }
    this.events.length = 0
    this.actionFailures.clear()
    this.rivalMotion.clear()
    this.rewindHistory.clear()
    this.relocated.length = this.pelletTurns.length = this.cellTurns.length = 0
  }
  /** `life` applies one-time boosts to this life in modes with growth boosts. */
  respawn(id: number, base?: Point, life?: LifeBoost): boolean {
    if (this.mode.respawn === 'eliminated') return false
    const player = this.players.get(id)
    if (!player || player.diedAt === null) return false
    const point = this.findSpawn(
      base,
      networkConfig.nearSpawnRange,
      base ? undefined : this.deathPoints.get(id),
      !!base,
    )
    if (point) {
      this.deathPoints.delete(id)
      this.worldEvents.respawn(id)
      this.startLife(player, point, this.mode.growthBoosts ? life : undefined)
      return true
    }
    return false
  }
  private startLife(player: Player, point: Point, life?: LifeBoost) {
    const start = this.lifeStart(
      player.startMass ?? this.mode.startingMass,
      player.cellMassLimit,
      life,
    )
    this.newCell(player, point, start)
    if (life?.foodGrowth && life.foodGrowth > 1) player.foodGrowth = life.foodGrowth
    else delete player.foodGrowth
    Object.assign(player, {
      ...neutralEvolution(this.mode.abilities ? counterToolStartingUses : 0),
      bornAt: this.tick,
      diedAt: null,
      protectedUntil: 0,
      peakMass: start,
      foodEaten: 0,
      cellsEaten: 0,
      opponentsDefeated: 0,
      combat: null,
      partialLosses: 0,
      bestRank: null,
      lastSpecies: null,
      splitAt: this.tick,
      ejectAt: this.tick,
      aim: { x: 1, y: 0 },
    })
    this.massFlow.spawned += start
  }
  startDuelRound(owners: readonly [number, number], round: number, shieldSeconds: number) {
    const first = this.players.get(owners[0]),
      second = this.players.get(owners[1])
    if (!this.mode.duel || !first || !second || first === second)
      throw Error('Duel requires two admitted owners')
    this.dispose()
    seedDuelField(this)
    for (const [index, player] of [first, second].entries()) {
      const right = (index + round) % 2 === 0
      this.players.set(player.id, player)
      this.startLife(player, duelSpawn(this.size, right))
      player.aim = { x: right ? -1 : 1, y: 0 }
      player.abilityAim = { ...player.aim }
      player.protectedUntil = this.tick + ticksFor(shieldSeconds)
    }
  }
  /** Explicit sandbox adjustment. Normal transfers never pass through this method. */
  setPlayerMass(id: number, total: number) {
    const player = this.players.get(id)
    if (
      !player?.cells.size ||
      !Number.isFinite(total) ||
      total < 1 ||
      radiusForMass(total) > this.size / 2
    )
      return false
    const previous = groupCenter(player).mass
    for (const cell of player.cells) {
      setMass(cell, (cell.mass / previous) * total, this.size)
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
      this.breakCellHistory(body.id)
      const owner = this.players.get(body.owner)!
      owner.cells.delete(body)
      if (!owner.cells.size) {
        this.spikeContacts.delete(owner.id)
        Object.assign(owner, neutralEvolution())
        owner.diedAt = this.tick
        this.deathPoints.set(owner.id, { x: body.x, y: body.y })
      }
    } else if (body.kind === 'food' && body.pickup)
      this.pickupCounts[isCounterTool(body.pickup) ? 'counters' : 'abilities']--
    else if (body.kind === 'food' && body.eventId === undefined) this.foodCount--
    else if (body.kind === 'pellet') this.pellets.delete(body)
    else if (body.kind === 'hazard') this.hazards.delete(body)
  }
  private record(kind: ArenaEventKind, cell: Cell, from: Point = cell) {
    const player = this.players.get(cell.owner)
    const species =
      kind === 'evolve'
        ? player?.species
        : kind === 'ability-start' || kind === 'ability-end'
          ? (player?.fieldSpecies ?? player?.species)
          : undefined
    this.events.push({
      kind,
      ...(kind === 'eject' ? { ejectedAt: this.tick } : {}),
      ...(species ? { species } : {}),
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
  cancelAbility(player: Player, cause?: ArenaEvent['cancelledBy']) {
    if (!player.abilityUntil) return
    this.spikeContacts.delete(player.id)
    player.abilityUntil = 0
    player.revealedUntil = 0
    const first = player.cells.values().next().value
    if (first) {
      this.record('ability-end', first)
      if (cause) this.events[this.events.length - 1]!.cancelledBy = cause
    }
    player.fieldSpecies = null
  }
  private spendPackMass(player: Player, totalMass: number, cost: number) {
    const fraction = 1 - cost / totalMass
    for (const cell of player.cells) {
      setMass(cell, cell.mass * fraction, this.size)
      this.index.update(cell)
    }
  }
  /** A replica adopts the pack currency its host announces, which an operator may configure. */
  adoptPackCurrency(currency: GameModeRules['packCurrency']) {
    if (this.mode.packCurrency !== currency)
      (this as { mode: GameModeRules }).mode = { ...this.mode, packCurrency: currency }
  }
  /** Packs cost crystals here: the host grants them, and mass never buys one. */
  private get crystalPacks() {
    return this.mode.packCurrency === 'crystals'
  }
  /**
   * Adds one pack the host charged to the owner's account (crystals or a free credit). Returns
   * why it cannot, before the host charges anything.
   */
  grantPack(id: number, pack: Species | CounterTool): string | undefined {
    const failure = this.packFailure(id, pack)
    if (failure) return failure
    const player = this.players.get(id)!
    if (isSpecies(pack))
      player.charges[pack] = (player.charges[pack] ?? 0) + speciesRules[pack].ability.charges
    else player.toolCharges[pack] += counterTools[pack].pack.uses
    return undefined
  }
  /** Why `grantPack` would refuse now. Hosts check before charging the account. */
  packFailure(id: number, pack: Species | CounterTool): string | undefined {
    const player = this.players.get(id)
    if (!player || !this.mode.abilities) return 'Packs are unavailable here.'
    if (isSpecies(pack) && !this.mode.evolution) return 'Abilities are unavailable here.'
    return packGrantFailure(player, pack)
  }
  private buyAbility(player: Player, id: Species, mass: number) {
    if (this.crystalPacks) {
      this.actionFailures.set(player.id, 'Ability packs here cost crystals.')
      return
    }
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
    if (this.crystalPacks) {
      this.actionFailures.set(player.id, 'Counter-tool packs here cost crystals.')
      return
    }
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
      this.cancelAbility(player, 'aggression')
    // An ability key sends `evolve` and `ability` together: equip that form and cast it at once.
    const equip = this.mode.evolution ? input.evolve : undefined
    if (equip !== undefined) {
      if (!isSpecies(equip)) return
      const failure =
        input.ability && this.mode.abilities
          ? castFailure(player, this.tick, equip, mass, this.crystalPacks)
          : purchaseFailure(player, equip, mass, this.crystalPacks)
      if (failure || (equip !== player.species && activeAbility(player, this.tick))) {
        this.actionFailures.set(player.id, failure ?? 'Switch after the active ability ends.')
        return
      }
      if (!player.charges[equip]) this.buyAbility(player, equip, mass)
      if (player.species !== equip) {
        player.species = player.lastSpecies = equip
        this.record('evolve', first)
      }
    }
    if (!this.mode.abilities || !input.ability) return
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
    player.charges = { ...player.charges, [equipped]: player.charges[equipped]! - 1 }
    this.startAbility(player, equipped, first)
  }
  private startAbility(player: Player, species: Species, cell: Cell, pickup?: Food) {
    if (pickup && player.abilityUntil) this.cancelAbility(player)
    beginAbility(player, species, this.tick, !!pickup)
    const ability = speciesRules[species].ability
    if (ability.effect === 'spikes') this.spikeContacts.set(player.id, new Set())
    if (ability.blocksDueling) for (const c of player.cells) this.rewindHistory.forget(c.id)
    this.record('ability-start', cell, pickup ?? cell)
    if (pickup) this.events[this.events.length - 1]!.pickup = species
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
  private breakCellHistory(id: number) {
    this.rewindHistory.forget(id)
    this.rivalMotion.forget(id)
  }
  private divide(player: Player, cell: Cell, count: number, angle: number, voluntary = false) {
    this.breakCellHistory(cell.id)
    const mass = cell.mass / count
    cell.mergeAt = mergeReadyAt(cell.mass, player, this.tick)
    setMass(cell, mass, this.size)
    this.index.update(cell)
    for (let i = 0; i < count - 1; i++) {
      const child = this.launchPiece(
        player,
        cell,
        mass,
        angle + (i * 2 * Math.PI) / (count - 1),
        rules.splitImpulse * (voluntary ? (activeForm(player, this.tick)?.splitImpulse ?? 1) : 1),
      )
      if (voluntary) this.record('split', cell, child)
    }
  }
  private split(player: Player) {
    if (this.tick < player.splitAt) return
    const angle = Math.atan2(player.aim.y, player.aim.x)
    for (const cell of [...player.cells]) {
      if (player.cells.size >= rules.maxCells) break
      if (cell.mass < rules.minSplitMass) continue
      this.divide(player, cell, 2, angle, true)
      player.splitAt = this.tick + ticksFor(rules.splitCooldown)
    }
  }
  private eject(player: Player, input: PlayerInput) {
    if (this.tick < player.ejectAt) return
    for (const cell of player.cells) {
      if (cell.mass < rules.ejectMass + rules.ejectMinRemaining) continue
      setMass(cell, cell.mass - rules.ejectMass, this.size)
      this.index.update(cell)
      const pellet = this.add(
        launchPellet(
          this.nextId++,
          player.id,
          this.tick,
          cell,
          cell.radius,
          player.aim,
          input,
          this.size,
        ),
      )
      this.pellets.add(pellet)
      this.record('eject', cell, pellet)
      player.ejectAt = this.tick + ticksFor(rules.ejectCooldown)
    }
  }
  private moveHazards() {
    for (const h of this.hazards) {
      const moving = h.vx || h.vy
      stepHazard(h, this.size)
      if (moving) this.index.update(h)
    }
  }
  private replaceHazards() {
    for (const old of this.relocated) {
      const r = rules.hazardRadius,
        span = this.size - 2 * r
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
    for (const pellet of this.pellets) {
      if (this.tick >= pellet.expiresAt) {
        this.massFlow.expired += pellet.mass
        this.remove(pellet)
        continue
      }
      stepPellet(pellet, this.pelletTurns, this.worldEvents)
      const hit = pelletImpact(pellet, this.pelletTurns, this.index)
      if (hit) {
        pushHazard(hit.hazard, hit.dx, hit.dy)
        hit.hazard.mass += pellet.mass
        this.remove(pellet)
      } else this.index.update(pellet)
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
          if (distance > radii * rules.mergeOverlap || mass > this.maxCellMass) continue
          this.breakCellHistory(a.id)
          a.x += dx * fraction
          a.y += dy * fraction
          a.vx += (b.vx - a.vx) * fraction
          a.vy += (b.vy - a.vy) * fraction
          a.impulseX += (b.impulseX - a.impulseX) * fraction
          a.impulseY += (b.impulseY - a.impulseY) * fraction
          this.remove(b)
          setMass(a, mass, this.size)
          this.record('merge', a, b)
        } else {
          separateSiblings(a, b, dx, dy, distance, this.size)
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
            this.teammates(owner, target.owner) ||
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
  private traceRival(
    cell: Cell,
    target: Cell,
    current: AbsorptionVerdict,
    endpointCandidate: boolean,
    sweptCandidate: boolean,
    outcome: RivalDecision['outcome'],
    sweep?: RivalDecision['sweep'],
    rewind?: RewindDecision,
  ) {
    if (!this.onRivalDecision) return
    const state = (id: number) => {
      const { bornAt, protectedUntil, species, abilityUntil } = this.players.get(id)!
      return { bornAt, protectedUntil, species, abilityUntil }
    }
    this.onRivalDecision({
      tick: this.tick,
      attacker: { ...cell },
      target: { ...target },
      attackerState: state(cell.owner),
      targetState: state(target.owner),
      endpointCandidate,
      sweptCandidate,
      current,
      outcome,
      ...(sweep ? { sweep } : {}),
      ...(rewind ? { rewind } : {}),
    })
  }
  private interact(cell: Cell, input: PlayerInput | undefined, deferred: DeferredContact[]) {
    const player = this.players.get(cell.owner)!
    const phased = isPhased(player, this.tick)
    if (phased && !this.onRivalDecision) return
    const r = cell.radius
    const nearby = this.index.query(cell.x - r, cell.y - r, cell.x + r, cell.y + r)
    const paths = this.rivalMotion.candidates(cell)
    const extra = paths.filter((p) => p.owner !== cell.owner && !nearby.includes(p))
    // The input's own view, then that of a command the host retired against a held tick.
    const views = [input?.view, ...(input?.lateViews ?? [])].filter(
      (v, i, all): v is number => v !== undefined && all.indexOf(v) === i,
    )
    // Rivals the attacker saw within reach at a view tick, even if they have moved on since.
    for (const view of views)
      if (this.rewindWindow && view < this.tick && view >= this.tick - this.rewindWindow)
        for (const id of this.rewindHistory.near(view, this.tick, cell)) {
          const seen = this.entities.get(id)
          if (seen?.kind === 'cell' && !nearby.includes(seen) && !extra.includes(seen))
            extra.push(seen)
        }
    const candidates = extra.length ? nearby.concat(extra).sort((a, b) => a.id - b.id) : nearby
    for (const target of candidates) {
      if (phased && target.kind !== 'cell') continue
      if (target.kind === 'hazard') {
        const pieces = hazardPieces(player, cell, target, this.tick, this.maxCellMass)
        if (!pieces) continue
        this.remove(target)
        this.relocated.push({ x: target.x, y: target.y })
        const angle = hazardAngle(cell, target)
        setMass(cell, cell.mass + target.mass, this.size)
        if (pieces > 1) this.divide(player, cell, pieces, angle)
        this.index.update(cell)
        this.record(pieces > 1 ? 'fracture' : 'feed', cell, target)
        continue
      }
      if (
        target.kind === 'cell' &&
        (target.owner === cell.owner || this.teammates(cell.owner, target.owner))
      )
        continue
      const verdict = absorptionVerdict(this, cell, target)
      if (target.kind === 'cell') {
        const sweep =
          verdict.reason === 'distance'
            ? this.rivalMotion.contact(cell, target, verdict.requiredRatio, this.maxCellMass)
            : undefined
        const swept = !!sweep && !sweep.reason
        let rewind: RewindDecision | undefined
        if (!swept && verdict.reason === 'distance' && (this.rewindWindow || this.onRivalDecision))
          for (const view of views) {
            rewind = this.rewindHistory.check(
              this.tick,
              this.rewindWindow,
              view,
              cell,
              target,
              verdict,
              player.bornAt,
              !!this.onRivalDecision,
            )
            if (!rewind.reason) break
          }
        if (rewind && !rewind.reason) {
          deferred.push({
            cell,
            target,
            current: verdict,
            rewind,
            endpointCandidate: nearby.includes(target),
            sweptCandidate: paths.includes(target),
          })
          continue
        }
        if (this.onRivalDecision)
          this.traceRival(
            cell,
            target,
            verdict,
            nearby.includes(target),
            paths.includes(target),
            !verdict.reason ? 'endpoint' : swept ? 'swept' : 'rejected',
            sweep,
            rewind,
          )
        if (verdict.reason && !swept) continue
      } else if (verdict.reason) continue
      this.absorb(player, cell, target)
    }
  }
  private absorb(player: Player, cell: Cell, target: Exclude<Entity, { kind: 'hazard' }>) {
    if (target.kind === 'food') this.worldEvents.collect(player.id, target)
    this.remove(target)
    // A life's growth multiplier adds mass for food only, never for pellets or cells.
    const extra =
      target.kind === 'food' && player.foodGrowth ? target.mass * (player.foodGrowth - 1) : 0
    this.massFlow.boosted += extra
    setMass(cell, cell.mass + target.mass + extra, this.size)
    const pickup = target.kind === 'food' ? target.pickup : undefined
    if (target.kind === 'food' && this.mode.abilities && pickup && isSpecies(pickup))
      this.startAbility(player, pickup, cell, target)
    else {
      this.record(target.kind === 'cell' ? 'consume' : 'feed', cell, target)
      if (this.mode.abilities && pickup && isCounterTool(pickup)) {
        player.toolCharges[pickup]++
        this.events[this.events.length - 1]!.pickup = pickup
      }
    }
    if (target.kind === 'cell') {
      const rival = this.players.get(target.owner)!
      if (rival.cells.size) rival.partialLosses++
      else {
        player.opponentsDefeated++
        this.events[this.events.length - 1]!.finish = this.combat.defeat(this.tick, player, rival)
        this.record('death', target)
      }
    }
    this.index.update(cell)
    if (target.kind === 'cell') player.cellsEaten++
    if (target.kind === 'food') player.foodEaten++
  }
  private resolveHistoricalContacts(deferred: DeferredContact[]) {
    // Every live claim gets first priority, even if its attacker was lighter than a historical claimant.
    for (const claim of deferred) {
      const { cell, target } = claim
      if (!this.entities.has(cell.id) || !this.entities.has(target.id)) {
        this.traceRival(
          cell,
          target,
          claim.current,
          claim.endpointCandidate,
          claim.sweptCandidate,
          'superseded',
          undefined,
          claim.rewind,
        )
        continue
      }
      const current = absorptionVerdict(this, cell, target)
      if (current.reason !== 'distance') {
        this.traceRival(
          cell,
          target,
          current,
          claim.endpointCandidate,
          claim.sweptCandidate,
          current.reason ? 'rejected' : 'endpoint',
        )
        if (!current.reason) this.absorb(this.players.get(cell.owner)!, cell, target)
        continue
      }
      const rewind = this.rewindHistory.check(
        this.tick,
        this.rewindWindow,
        claim.rewind.tick,
        cell,
        target,
        current,
        this.players.get(cell.owner)!.bornAt,
        !!this.onRivalDecision,
      )
      if (this.onRivalDecision)
        this.traceRival(
          cell,
          target,
          current,
          claim.endpointCandidate,
          claim.sweptCandidate,
          rewind.reason ? 'rejected' : 'historical',
          undefined,
          rewind,
        )
      if (rewind.reason) continue
      this.lagCompensatedAbsorptions++
      this.absorb(this.players.get(cell.owner)!, cell, target)
    }
  }
  step(inputs?: ReadonlyMap<number, PlayerInput>) {
    this.survivalDeaths.clear()
    this.actionFailures.clear()
    this.events.length = 0
    this.rivalMotion.clear()
    this.tick++
    this.worldEvents.advance(this)
    const actors: Cell[] = []
    const casts: { player: Player; tool: CounterTool; target?: Point }[] = []
    for (const player of this.players.values()) {
      if (!player.cells.size) continue
      const input = inputs?.get(player.id) ?? idleInput
      const center = groupCenter(player)
      updateAim(player, input.steering, center)
      this.evolutionInput(player, input, center.mass)
      if (
        this.mode.abilities &&
        this.mode.evolution &&
        input.buyAbility &&
        isSpecies(input.buyAbility)
      )
        this.buyAbility(player, input.buyAbility, groupCenter(player).mass)
      if (this.mode.abilities && input.buyTool && isCounterTool(input.buyTool))
        this.buyTool(player, input.buyTool)
      if (this.mode.abilities && input.tool && isCounterTool(input.tool))
        casts.push({
          player,
          tool: input.tool,
          ...(input.toolTarget
            ? { target: input.toolTarget }
            : input.steering.mode === 'target'
              ? { target: input.steering }
              : {}),
        })
      if (input.split || input.eject) player.protectedUntil = 0
      if (input.split) this.split(player)
      if (input.eject) this.eject(player, input)
      for (const cell of player.cells) {
        cell.previousX = cell.x
        cell.previousY = cell.y
        this.cellTurns.length = 0
        const startMass = cell.mass
        moveCell(cell, input.steering, center, player, this.tick, this.cellTurns, this.size)
        const endX = cell.x,
          endY = cell.y
        this.worldEvents.pullCell(this, cell, player)
        if (cell.mass > rules.decayAboveMass) {
          const loss =
            (cell.mass - rules.decayAboveMass) *
            rules.decayPerSecond *
            dt *
            (activeForm(player, this.tick)?.excessDecay ?? 1)
          setMass(cell, cell.mass - loss, this.size)
          this.massFlow.decayed += loss
        }
        if (player.protectedUntil <= this.tick && !activeAbility(player, this.tick)?.blocksDueling)
          this.rivalMotion.record(cell, startMass, endX, endY, this.cellTurns)
        this.index.update(cell)
      }
      this.siblings(player)
      actors.push(...player.cells)
    }
    for (const cast of casts.sort((a, b) => a.player.id - b.player.id))
      castCounterTool(this, cast.player, cast.tool, cast.target)
    this.worldEvents.moveFood(this)
    this.moveHazards()
    this.movePellets()
    this.applySpikes()
    actors.sort((a, b) => b.mass - a.mass || a.id - b.id)
    const deferred: DeferredContact[] = []
    for (const cell of actors)
      if (this.entities.has(cell.id)) this.interact(cell, inputs?.get(cell.owner), deferred)
    this.resolveHistoricalContacts(deferred)
    this.worldEvents.resolveObjectives(this)
    const zone = this.mode.survival && survivalZone(this.size, this.tick, this.mode.survival)
    if (zone) {
      this.survivalSupplies!.step(this, zone)
      for (const player of this.players.values())
        for (const cell of player.cells) {
          const loss = survivalDrain(cell, zone)
          if (!loss) continue
          // The final fraction of mass leaves the world together with the exhausted cell.
          if (cell.mass - loss < 1) {
            this.massFlow.decayed += cell.mass
            this.remove(cell)
            if (player.cells.size) player.partialLosses++
            else {
              this.survivalDeaths.add(player.id)
              this.record('death', cell)
            }
          } else {
            this.massFlow.decayed += loss
            setMass(cell, cell.mass - loss, this.size)
            this.index.update(cell)
          }
        }
    }
    // A cell above its owner's limit sheds the excess after every source of growth in this step.
    for (const player of this.players.values()) {
      const limit = player.cellMassLimit
      if (limit === undefined) continue
      for (const cell of player.cells)
        if (cell.mass > limit) {
          this.massFlow.capped += cell.mass - limit
          setMass(cell, limit, this.size)
          this.index.update(cell)
        }
    }
    const ranked: { player: Player; mass: number }[] = []
    for (const player of this.players.values()) {
      if (!player.cells.size) continue
      const center = groupCenter(player),
        mass = center.mass
      if ((this.tick + player.id) % simulationConfig.ticksPerSecond === 0)
        this.combat.observe(this, player, center)
      player.peakMass = Math.max(player.peakMass, mass)
      let livingMass = mass
      if (
        (this.tick - player.bornAt) % simulationConfig.ticksPerSecond === 0 &&
        mass > rules.metabolicFloor
      ) {
        // Charge the living group once, so splitting cannot protect mass from decay.
        const loss = Math.min(
          mass - rules.metabolicFloor,
          mass * rules.metabolicRatePerSecond +
            Math.max(0, mass - rules.apexMassThreshold) * rules.apexSurplusDecayPerSecond,
        )
        for (const cell of player.cells) {
          setMass(cell, cell.mass * (1 - loss / mass), this.size)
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
    if (!zone) this.replaceHazards()
    const replenish = Math.min(rules.foodPerTick, this.foodTarget - this.foodCount)
    if (zone) {
      if (this.foodTarget - this.foodCount >= this.mode.maxPlayers && zone.phase < 5)
        survivalFoodRing(this, zone.radius / this.size)
    } else if (this.mode.symmetricField) duelFood(this, replenish)
    else for (let i = 0; i < replenish; i++) this.addFood()
    this.replenishPickups()
    this.rewindHistory.record(this.tick, this.rewindWindow, this.players, this.maxCellMass)
  }
}
