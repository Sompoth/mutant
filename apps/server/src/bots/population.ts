import {
  botConfig as tuning,
  botProfiles,
  networkConfig,
  type BotPersonality,
  type BotDifficulty,
  growthBoost,
} from '@mutant-io/game-config'
import {
  groupCenter,
  duelSpawn,
  rankingMass,
  isHidden,
  ticksFor,
  type Arena,
  type Player,
  type PlayerInput,
} from '@mutant-io/simulation'
import type { BotObservation, Ranking } from '@mutant-io/shared'
import { BotBrain } from './brain.js'
import { BotPerception } from './perception.js'

const personalities = Object.keys(botProfiles) as BotPersonality[]
interface Bot {
  player: Player
  brain: BotBrain
  name: string
  retryAt: number
}
export function shieldSpawn(arena: Arena, player: Player, seconds: number) {
  player.protectedUntil = arena.tick + ticksFor(seconds)
}

export class BotPopulation {
  readonly members = new Map<number, Bot>()
  decisionsThisTick = 0
  spawns = 0
  respawns = 0
  retirements = 0
  private rotation = 0
  private retirementCursor = 0
  private introductions = new WeakMap<Player, { life: number; count: number }>()
  private readonly perception = new BotPerception()
  constructor(
    private arena: Arena,
    readonly target: number,
    readonly difficulty: BotDifficulty,
    private protectionSeconds: number = networkConfig.protectionSeconds,
  ) {}
  get living() {
    let count = 0
    for (const bot of this.members.values()) if (bot.player.cells.size) count++
    return count
  }
  rankings(): Ranking[] {
    return [...this.members.values()]
      .filter((b) => b.player.cells.size)
      .map((b) => ({
        id: b.player.id,
        name: b.name,
        mass: rankingMass(groupCenter(b.player).mass),
        bot: true,
      }))
  }
  observations(visible: ReadonlySet<number>): BotObservation[] {
    const rows: BotObservation[] = []
    for (const id of visible) {
      const bot = this.members.get(id)
      if (bot && !isHidden(bot.player, this.arena.tick))
        rows.push({
          id,
          personality: bot.brain.personality,
          difficulty: bot.brain.difficulty,
          activity: bot.brain.decision.activity,
        })
      if (rows.length >= tuning.maxDebugRows) break
    }
    return rows
  }
  private retire(bot: Bot) {
    this.arena.removePlayer(bot.player.id)
    this.members.delete(bot.player.id)
    this.retirements++
  }
  private adjust(humans: readonly Player[]): Player | undefined {
    const arena = this.arena,
      needed = Math.max(0, this.target - humans.length)
    if (this.members.size > needed) {
      const bots = [...this.members.values()]
      const dead = bots.find((b) => !b.player.cells.size)
      if (dead) {
        this.retire(dead)
        return
      }
      const bot = bots[this.retirementCursor++ % bots.length]!
      if (arena.tick - bot.brain.lastEncounter < ticksFor(tuning.quietSeconds)) return
      const { x, y } = groupCenter(bot.player),
        r = tuning.retirementRange
      const nearbyHuman = arena.index
        .query(x - r, y - r, x + r, y + r)
        .some((e) => e.kind === 'cell' && !this.members.has(e.owner))
      if (!nearbyHuman) this.retire(bot)
      return
    }
    // Recover one existing life or add one new participant per adjustment.
    for (const bot of this.members.values()) {
      const death = bot.player.diedAt
      if (
        death === null ||
        arena.tick < bot.retryAt ||
        arena.tick - death < ticksFor(tuning.respawnSeconds)
      )
        continue
      if (!arena.respawn(bot.player.id)) {
        bot.retryAt = arena.tick + ticksFor(tuning.respawnSeconds)
        return
      }
      bot.brain = new BotBrain(bot.brain.personality, this.difficulty)
      this.respawns++
      return bot.player
    }
    if (this.members.size >= needed) return
    const human = humans.length ? humans[this.spawns % humans.length] : undefined
    let anchor
    let introduction = human && this.introductions.get(human)
    if (human?.cells.size && introduction?.life !== human.bornAt) {
      introduction = { life: human.bornAt, count: 0 }
      this.introductions.set(human, introduction)
    }
    if (human?.cells.size && introduction && introduction.count < tuning.nearHumanLimit) {
      const { x, y } = groupCenter(human),
        r = tuning.nearHumanDistance
      const locals = new Set<number>()
      for (const entity of arena.index.query(x - r, y - r, x + r, y + r))
        if (
          entity.kind === 'cell' &&
          this.members.has(entity.owner) &&
          Math.hypot(entity.x - x, entity.y - y) <= r
        )
          locals.add(entity.owner)
      if (locals.size < tuning.nearHumanLimit) anchor = { x, y }
    }
    const point = arena.findSpawn(anchor, tuning.nearHumanDistance)
    if (!point) return
    if (anchor && introduction) introduction.count++
    // AI has the base boost of a new account.
    const player = arena.addBoostedPlayer(point, growthBoost(1, 0)),
      personality = personalities[this.spawns % personalities.length]!
    const brain = new BotBrain(personality, this.difficulty)
    brain.nextDecision = arena.tick + Math.floor(arena.random() * tuning.populationIntervalTicks)
    this.spawns++
    this.members.set(player.id, {
      player,
      brain,
      retryAt: 0,
      name: personality + ' ' + String(this.spawns).padStart(2, '0'),
    })
    return player
  }
  addDuelOpponent() {
    const arena = this.arena
    const player = arena.addPlayer(duelSpawn(arena.size, true))
    this.members.set(player.id, {
      player,
      brain: new BotBrain('Hunter', this.difficulty, arena.size),
      name: 'Practice AI',
      retryAt: 0,
    })
    return player
  }
  resetDuelOpponent() {
    for (const bot of this.members.values())
      bot.brain = new BotBrain(bot.brain.personality, this.difficulty, this.arena.size)
  }
  /** Human seats include disconnected reservations. Bots never consume a matchmaking seat. */
  control(humans: readonly Player[], inputs: Map<number, PlayerInput>, managePopulation = true) {
    const arena = this.arena
    const spawned =
      managePopulation && arena.tick % tuning.populationIntervalTicks === 0
        ? this.adjust(humans)
        : undefined
    if (spawned) shieldSpawn(arena, spawned, this.protectionSeconds)
    this.decisionsThisTick = 0
    const bots = [...this.members.values()]
    if (bots.length) this.perception.record(arena)
    // Bots report the tick they observed, exactly as a player's input carries its displayed tick.
    const view = this.perception.view(arena)
    // Rotate the first eligible thinker so a saturated decision budget cannot starve a bot.
    for (let i = 0; i < bots.length; i++) {
      const { player, brain } = bots[(this.rotation + i) % bots.length]!
      if (!player.cells.size) continue
      let input: PlayerInput
      if (arena.tick >= brain.nextDecision && this.decisionsThisTick < tuning.maxDecisionsPerTick) {
        input = brain.think(arena, player, this.perception)
        this.decisionsThisTick++
      } else input = brain.held()
      inputs.set(player.id, view === undefined ? input : { ...input, view })
    }
    this.rotation = bots.length ? (this.rotation + 1) % bots.length : 0
    return spawned
  }
}
