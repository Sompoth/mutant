import {
  arenaConfig as rules,
  botConfig as tuning,
  botDifficulties,
  worldEventConfig as eventTuning,
  botProfiles,
  counterTools,
  speciesChoices,
  speciesRules,
  type Species,
  type BotDifficulty,
  type BotPersonality,
} from '@mutant-io/game-config'
import {
  groupCenter,
  eventRegion,
  absorptionRatio,
  abilityFailure,
  abilityReadyAt,
  castFailure,
  purchaseFailure,
  packMassFailure,
  activeAbility,
  idleInput,
  ticksFor,
  type Arena,
  type Cell,
  type Entity,
  type Hazard,
  type Player,
  type PlayerInput,
  type Point,
} from '@mutant-io/simulation'
import type { BotActivity } from '@mutant-io/shared'
import { visibleTo } from '../room-snapshot.js'
import type { BotPerception } from './perception.js'

interface Decision {
  activity: BotActivity
  targetId?: number
  input: PlayerInput
}
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
function direction(a: Point, b: Point) {
  const d = distance(a, b) || 1
  return { x: (b.x - a.x) / d, y: (b.y - a.y) / d }
}
function obstruction(origin: Point, goal: Point, hazards: Hazard[], radius: number) {
  const step = direction(origin, goal),
    range = Math.min(distance(origin, goal), tuning.attackReach + radius)
  let nearest: Hazard | undefined,
    first = Infinity
  for (const h of hazards) {
    const x = h.x - origin.x,
      y = h.y - origin.y,
      along = x * step.x + y * step.y
    if (along <= 0 || along > range || along >= first) continue
    if (Math.abs(x * step.y - y * step.x) < h.radius + radius + tuning.hazardLaneMargin) {
      first = along
      nearest = h
    }
  }
  return nearest
}

/** Observes only admitted local bodies. Cached steering points are last observations. */
export class BotBrain {
  nextDecision = 0
  lastEncounter = -Infinity
  decision: Decision = { activity: 'explore', input: idleInput }
  private memoryUntil = 0
  private wanderUntil = 0
  private waypoint: Point | undefined
  constructor(
    readonly personality: BotPersonality,
    readonly difficulty: BotDifficulty,
    private readonly size: number = rules.size,
  ) {}
  private bounded(p: Point, inset: number = tuning.edgeClearance) {
    return {
      x: Math.max(inset, Math.min(this.size - inset, p.x)),
      y: Math.max(inset, Math.min(this.size - inset, p.y)),
    }
  }

  private canReachPrey(lead: Cell, target: Entity) {
    const inset = Math.max(tuning.edgeClearance, lead.radius + tuning.edgeRecoveryMargin)
    if (Math.min(target.x, target.y, this.size - target.x, this.size - target.y) >= inset)
      return true
    // A target past the turning point must be edible from the accessible side.
    const contact = lead.radius - target.radius * rules.consumeDepth - rules.targetDeadZone
    return distance(this.bounded(target, inset), target) <= contact
  }

  private towards(activity: BotActivity, point: Point, targetId?: number): Decision {
    return {
      activity,
      ...(targetId === undefined ? {} : { targetId }),
      input: { steering: { mode: 'target', ...this.bounded(point) } },
    }
  }

  private fleePoint(origin: Point, threat: Point) {
    const heading = Math.atan2(origin.y - threat.y, origin.x - threat.x)
    let best = origin,
      score = -Infinity
    for (const turn of tuning.escapeTurns) {
      const p = this.bounded({
        x: origin.x + Math.cos(heading + turn) * tuning.escapeDistance,
        y: origin.y + Math.sin(heading + turn) * tuning.escapeDistance,
      })
      const clearance = Math.min(p.x, p.y, this.size - p.x, this.size - p.y, tuning.escapeDistance)
      const utility =
        distance(p, threat) +
        tuning.escapeTravelWeight * distance(p, origin) +
        tuning.escapeClearanceWeight * clearance
      if (utility > score) {
        score = utility
        best = p
      }
    }
    return best
  }

  private get profile() {
    return botProfiles[this.personality]
  }
  private get skill() {
    return botDifficulties[this.difficulty]
  }
  /** Without `perception` the bot sees rivals at the current tick, as in isolated tests. */
  think(arena: Arena, player: Player, perception?: BotPerception): PlayerInput {
    const center = groupCenter(player)
    const cells = [...player.cells]
    if (!cells.length) return idleInput
    const lead = cells.reduce((a, b) => (a.mass >= b.mass ? a : b))
    const smallest = Math.min(...cells.map((c) => c.mass))
    const range = tuning.perceptionRadius
    const seen = arena.index
      .query(center.x - range, center.y - range, center.x + range, center.y + range)
      .filter((e) => visibleTo(arena, e, player.id, center, range) && distance(center, e) <= range)
    const hazards = seen.filter((e): e is Hazard => e.kind === 'hazard')
    const rivals = seen
      .filter(
        (e): e is Cell =>
          e.kind === 'cell' &&
          e.owner !== player.id &&
          (arena.players.get(e.owner)?.protectedUntil ?? 0) <= arena.tick,
      )
      .flatMap((e) => {
        const perceived = perception ? perception.rival(arena, e) : e
        return perceived && distance(center, perceived) <= range ? [perceived] : []
      })
    const passive = activeAbility(player, arena.tick)?.blocksDueling
    const remembered = arena.tick <= this.memoryUntil ? this.decision.targetId : undefined
    let prey: Cell | undefined,
      threat: Cell | undefined,
      preyScore = 0,
      threatScore = 0
    for (const other of rivals) {
      const d = distance(center, other)
      if (d < tuning.retirementRange) this.lastEncounter = arena.tick
      const rival = arena.players.get(other.owner)!
      if (activeAbility(rival, arena.tick)?.blocksDueling) continue
      if (other.mass >= smallest * absorptionRatio(player, arena.tick)) {
        const reach =
          (other.radius +
            lead.radius +
            tuning.attackReach *
              (other.mass >= 2 * smallest * absorptionRatio(player, arena.tick)
                ? tuning.splitThreatReach
                : tuning.ordinaryThreatReach)) *
          this.profile.caution
        const urgency = reach / Math.max(1, d)
        if (urgency > 1 && urgency > threatScore) {
          threatScore = urgency
          threat = other
        }
      }
      if (
        !passive &&
        lead.mass >= other.mass * absorptionRatio(rival, arena.tick) &&
        this.canReachPrey(lead, other)
      ) {
        const value =
          ((this.profile.pursuit * other.mass) / (d + tuning.preyDistanceBias)) *
          (other.id === remembered ? this.profile.persistence : 1)
        if (value > preyScore) {
          prey = other
          preyScore = value
        }
      }
    }
    const region = eventRegion(arena.worldEvents.state)
    const eventDistance = region ? distance(center, region.center) : Infinity
    let choice: Decision
    const tactic =
      !passive &&
      this.profile.hazardTactics &&
      this.hazardTactic(arena, player, lead, threat ?? prey, hazards)
    if (tactic && (!threat || threatScore < tuning.breakOffHazardUrgency)) choice = tactic
    else if (threat) choice = this.towards('flee', this.fleePoint(center, threat), threat.id)
    else if (
      region?.kind === 'black-hole' &&
      this.personality === 'Survivor' &&
      eventDistance < region.radius + eventTuning.survivorBuffer
    )
      choice = this.towards('escape anomaly', this.fleePoint(center, region.center))
    else {
      const spread = Math.max(...cells.map((c) => distance(c, center)))
      const mergeReady = cells.length > 1 && cells.every((c) => c.mergeAt <= arena.tick)
      if (cells.length > 1 && (mergeReady || spread > tuning.regroupDistance)) {
        choice = { activity: 'regroup', input: { steering: idleInput.steering } }
      } else if (
        Math.min(center.x, center.y, this.size - center.x, this.size - center.y) <
        lead.radius + tuning.edgeRecoveryMargin
      ) {
        choice = this.towards(
          'leave edge',
          this.bounded(center, tuning.edgeClearance * 2 + lead.radius),
        )
      } else {
        const food = this.foodTarget(seen, center, lead, arena.tick, remembered)
        if (prey && preyScore > (food?.score ?? 0))
          choice = this.pursuit(arena, player, lead, prey, hazards, rivals)
        else if (
          (region?.kind === 'golden-rain' || region?.kind === 'treasure-zone') &&
          this.personality === 'Farmer' &&
          eventDistance < eventTuning.farmerApproachRange &&
          (eventDistance > region.radius ||
            (food?.body.kind === 'food' && food.body.eventId !== undefined))
        )
          choice =
            food?.body.kind === 'food' && food.body.eventId !== undefined
              ? this.towards('seek gold', food.body, food.body.id)
              : this.towards('seek gold', region.center)
        else if (
          region &&
          eventDistance < eventTuning.farmerApproachRange &&
          (region.kind === 'king-arena' || region.kind === 'world-boss') &&
          this.personality !== 'Survivor'
        ) {
          choice = this.towards('contest objective', region.center)
          if (
            region.kind === 'world-boss' &&
            eventDistance < region.radius &&
            center.mass > rules.ejectMinRemaining + rules.ejectMass &&
            arena.tick >= player.ejectAt
          ) {
            choice.input.eject = true
            choice.input.ejectTarget = region.center
          }
        } else if (
          region &&
          this.personality === 'Hunter' &&
          eventDistance < eventTuning.hunterApproachRange
        ) {
          const angle = (player.id + arena.worldEvents.state.id) * 2.399963229728653
          choice = this.towards('patrol event', {
            x: region.center.x + Math.cos(angle) * region.radius * eventTuning.hunterPatrolRadius,
            y: region.center.y + Math.sin(angle) * region.radius * eventTuning.hunterPatrolRadius,
          })
        } else if (food) choice = this.towards('forage', food.body, food.body.id)
        else {
          if (
            !this.waypoint ||
            arena.tick >= this.wanderUntil ||
            distance(center, this.waypoint) < tuning.edgeClearance
          ) {
            const angle = arena.random() * 2 * Math.PI
            this.waypoint = this.bounded({
              x: center.x + Math.cos(angle) * tuning.explorationDistance,
              y: center.y + Math.sin(angle) * tuning.explorationDistance,
            })
            this.wanderUntil = arena.tick + ticksFor(tuning.explorationSeconds)
          }
          choice = this.towards('explore', this.waypoint)
        }
      }
    }
    const goal = choice.input.steering
    if (lead.mass >= rules.hazardMinMass && goal.mode === 'target') {
      const blocker = obstruction(lead, goal, hazards, lead.radius)
      if (blocker) {
        const line = direction(lead, blocker),
          side = player.id % 2 ? 1 : -1,
          offset = blocker.radius + lead.radius + tuning.hazardClearance
        choice = this.towards(
          'avoid hazard',
          { x: blocker.x - line.y * side * offset, y: blocker.y + line.x * side * offset },
          blocker.id,
        )
      }
    }
    const preferred =
      this.personality === 'Hunter'
        ? 'predator'
        : this.personality === 'Trickster' || (this.personality === 'Opportunist' && threat)
          ? 'phantom'
          : this.personality === 'Opportunist'
            ? prey
              ? 'predator'
              : (player.species ?? 'predator')
            : 'titan'
    const candidates: (Species | null)[] = [preferred, player.species]
    if (threat) candidates.push('spiky')
    const equip = [...candidates, ...speciesChoices].find(
      (id): id is Species => id !== null && !purchaseFailure(player, id, center.mass),
    )
    if (
      equip &&
      equip !== player.species &&
      (!player.species || !threat || !!abilityFailure(player, arena.tick)) &&
      (!player.species || abilityReadyAt(player, player.species) <= arena.tick) &&
      !activeAbility(player, arena.tick)
    ) {
      choice.input.evolve = equip
    } else if (
      player.species &&
      !choice.input.split &&
      !choice.input.eject &&
      !castFailure(player, arena.tick, player.species, center.mass)
    ) {
      // Like a player's ability key: name the form so an exhausted pack is rebought and cast.
      if (
        choice.activity === 'flee' ||
        (speciesRules[player.species].ability.effect === 'dash' && choice.activity === 'hunt')
      ) {
        choice.input.evolve = player.species
        choice.input.ability = true
      }
    }
    if (!choice.input.ability && !activeAbility(player, arena.tick)) {
      const ready = (id: keyof typeof counterTools) =>
        (player.toolReadyAt[id] ?? 0) <= arena.tick &&
        (player.toolCharges[id] > 0 ||
          (!choice.input.evolve && !packMassFailure(center.mass, counterTools[id].pack.cost)))
      const defended = rivals.find((cell) => {
        const effect = activeAbility(arena.players.get(cell.owner), arena.tick)?.effect
        return (
          (effect === 'shield' || effect === 'spikes') &&
          distance(lead, cell) <= lead.radius + cell.radius + counterTools.disruptor.range
        )
      })
      if (
        threat &&
        ready('wave') &&
        distance(lead, threat) <= lead.radius + threat.radius + counterTools.wave.range
      ) {
        choice.input.tool = 'wave'
      } else if (defended && !threat && ready('disruptor')) {
        choice.input.steering = { mode: 'target', x: defended.x, y: defended.y }
        choice.input.tool = 'disruptor'
      } else if (
        this.decision.activity === 'hunt' &&
        this.decision.targetId !== undefined &&
        !rivals.some((cell) => cell.id === this.decision.targetId) &&
        ready('dust')
      ) {
        // A lost observation prompts a blind sweep. The brain receives no hidden position.
        choice.input.tool = 'dust'
      }
      const tool = choice.input.tool
      if (tool && player.toolCharges[tool] === 0) choice.input.buyTool = tool
    }
    this.decision = choice
    this.memoryUntil = arena.tick + ticksFor(tuning.targetMemorySeconds)
    this.nextDecision =
      arena.tick +
      Math.max(
        1,
        ticksFor(
          this.profile.reactionSeconds *
            this.skill.reaction *
            (1 - tuning.reactionJitter + 2 * tuning.reactionJitter * arena.random()),
        ),
      )
    return choice.input
  }
  private foodTarget(
    seen: Entity[],
    center: Point,
    lead: Cell,
    tick: number,
    remembered: number | undefined,
  ) {
    const food = seen.filter(
      (e) =>
        (e.kind === 'food' ||
          (e.kind === 'pellet' && (e.owner !== lead.owner || tick >= e.edibleByOwnerAt))) &&
        this.canReachPrey(lead, e),
    )
    const patches = new Map<number, number>(),
      stride = Math.ceil(this.size / tuning.foragePatchSize) + 1
    const key = (p: Point) =>
      Math.floor(p.x / tuning.foragePatchSize) + Math.floor(p.y / tuning.foragePatchSize) * stride
    for (const item of food) patches.set(key(item), (patches.get(key(item)) ?? 0) + item.mass)
    let best: { body: Entity; score: number } | undefined
    for (const item of food) {
      const value = item.mass * (1 + Math.log1p(patches.get(key(item))!) * tuning.patchDensityBonus)
      const score =
        (value / (distance(item, center) + tuning.foodDistanceBias)) *
        (item.id === remembered ? this.profile.persistence : 1)
      if (!best || score > best.score) best = { body: item, score }
    }
    return best
  }
  private pursuit(
    arena: Arena,
    player: Player,
    lead: Cell,
    prey: Cell,
    hazards: Hazard[],
    rivals: Cell[],
  ): Decision {
    const d = distance(lead, prey)
    const split =
      player.cells.size < rules.maxCells &&
      arena.tick >= player.splitAt &&
      lead.mass >= rules.minSplitMass &&
      lead.mass / 2 >=
        prey.mass *
          absorptionRatio(arena.players.get(prey.owner)!, arena.tick) *
          tuning.splitSafety &&
      d > lead.radius + prey.radius &&
      d < lead.radius + tuning.attackReach &&
      !obstruction(lead, prey, hazards, lead.radius) &&
      !rivals.some(
        (r) =>
          r.id !== prey.id &&
          r.mass >= (lead.mass / 2) * absorptionRatio(player, arena.tick) &&
          distance(r, prey) < tuning.attackReach + r.radius,
      ) &&
      arena.random() < this.profile.splitChance * this.skill.split
    const error = this.profile.aimError * this.skill.error
    const point = {
      x: prey.x + (arena.random() - 0.5) * 2 * error,
      y: prey.y + (arena.random() - 0.5) * 2 * error,
    }
    const action = this.towards(split ? 'split attack' : 'hunt', point, prey.id)
    if (split) action.input.split = true
    return action
  }
  private hazardTactic(
    arena: Arena,
    player: Player,
    lead: Cell,
    opponent: Cell | undefined,
    hazards: Hazard[],
  ): Decision | undefined {
    if (
      !opponent ||
      opponent.mass < rules.hazardMinMass ||
      player.cells.size !== 1 ||
      lead.mass < rules.ejectMinRemaining + rules.ejectMass ||
      arena.tick < player.ejectAt
    )
      return
    for (const h of hazards) {
      const d = distance(lead, h),
        otherDistance = distance(h, opponent)
      if (
        d > tuning.hazardShotRange ||
        otherDistance > tuning.hazardShotRange ||
        otherDistance < opponent.radius ||
        d >= distance(lead, opponent)
      )
        continue
      const aim = direction(lead, h),
        toOpponent = direction(h, opponent)
      if (aim.x * toOpponent.x + aim.y * toOpponent.y >= tuning.hazardAlignment) {
        return {
          activity: 'push hazard',
          targetId: h.id,
          input: { steering: { mode: 'direction', ...aim }, eject: true },
        }
      }
      if (this.personality === 'Trickster' && otherDistance < d) {
        const standoff = h.radius + lead.radius + tuning.hazardClearance
        return this.towards(
          'line up hazard',
          { x: h.x - toOpponent.x * standoff, y: h.y - toOpponent.y * standoff },
          h.id,
        )
      }
    }
  }
  held(): PlayerInput {
    // A split or shot is an edge, never replay it between decisions.
    return this.decision.activity === 'push hazard'
      ? idleInput
      : { steering: this.decision.input.steering }
  }
}
