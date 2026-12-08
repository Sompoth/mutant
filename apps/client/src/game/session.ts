import {
  arenaConfig as rules,
  networkConfig,
  simulationConfig,
  speciesRules,
  counterTools,
  counterToolIds,
  isCounterTool,
  type CounterTool,
  speciesChoices,
  packCrystalPrices,
  type Appearance,
  type ArenaPack,
  type Species,
} from '@mutant-io/game-config'
import {
  survivalZone,
  canEvolve,
  purchaseFailure,
  abilityPackFailure,
  packMassFailure,
  counterToolFailure,
  activeAbility,
  eventRunning,
  type EventControl,
  type Participation,
  abilityFailure,
  abilityReadyAt,
  castFailure,
  isHidden,
  type Arena,
  type Player,
  type Entity,
  type Cell,
  type DuelOwner,
  ticksFor,
  FixedStepClock,
  groupCenter,
  type ArenaEvent,
  type PlayerInput,
  type Point,
  type Steering,
} from '@mutant-io/simulation'
import type {
  RoomStandings,
  MatchState,
  BotObservation,
  ArenaSignal,
  TeamView,
  TeamCall,
  TacticalMessage,
  PrivateRoomInfo,
  Signal,
  Reaction,
  ClanMark,
  PackWallet,
} from '@mutant-io/shared'
import { reactionEntry, reactionPacks } from '@mutant-io/shared'
import { regionAt, surveyArena } from './arena-hud'

export type ControlMode = 'pointer' | 'wasd'
export type Action = 'split' | 'eject'

export interface ConnectionStatus {
  progress?: import('@mutant-io/shared').SaveStatus
  match?: MatchState
  matchDeadline?: number
  privateRoom?: PrivateRoomInfo
  signals?: ArenaSignal[]
  team?: TeamView
  calls?: TeamCall[]
  /** Server completion notices. `until` is a performance.now() deadline. */
  missions?: { id: number; name: string; until: number }[]
  /** Scheduled event changing this public room's arena, as the server announced it. */
  seasonEvent?: import('@mutant-io/shared').SeasonEventNotice | null
  /** The announcement text shows until this `performance.now()` time, then only the name. */
  seasonAnnouncedUntil?: number
  roomId: string
  state: 'joining' | 'live' | 'reconnecting' | 'lost'
  ping: number | null
  measurements?: import('../network/connection-metrics.js').NetworkMeasurements
  detail: string
  connected: number
  bots: number
  botCellsEaten: number
  supportsBotDiagnostics: boolean
  supportsEventTools: boolean
  participation: Participation | null
  distortion: boolean
  decisions: BotObservation[]
}
export abstract class GameSession {
  network: ConnectionStatus | null = null
  protected standings: RoomStandings | null = null
  readonly appearances = new Map<number, Appearance>()
  /** Clan marks of visible owners, from the host. */
  readonly clans = new Map<number, ClanMark>()
  /** True with an active scout pass: opponents' mass and cell mass limits are shown. */
  scout = false
  /** Cell mass limits of visible opponents, sent by the host to scouts only. */
  readonly limits = new Map<number, number>()
  /** Crystals and free pack credits for crystal arenas, from the host. */
  packWallet: PackWallet | null = null
  /** Sends a crystal pack purchase to the host. Absent offline, where practice packs are free. */
  protected requestPack?(pack: ArenaPack): void
  /** Packs cost crystals in this arena and the host grants them. */
  get crystalPacks() {
    return this.world.arena.mode.packCurrency === 'crystals'
  }
  /** What one pack costs here, for the HUD. */
  packCost(pack: ArenaPack, massCost: number) {
    if (!this.crystalPacks) return massCost + ' mass'
    if (!this.requestPack) return 'free offline'
    const credits = this.packWallet?.credits[pack] ?? 0
    return credits > 0 ? credits + ' free' : packCrystalPrices[pack] + ' crystals'
  }
  /** Why a crystal pack cannot be bought now, checked before asking the host. */
  private crystalPackFailure(pack: ArenaPack) {
    const failure = this.world.arena.packFailure(this.world.player.id, pack)
    if (failure || !this.requestPack) return failure
    if (!this.packWallet) return 'Sign in to buy packs with crystals.'
    if (!this.packWallet.credits[pack] && this.packWallet.crystals < packCrystalPrices[pack])
      return 'Needs ' + packCrystalPrices[pack] + ' crystals.'
    return undefined
  }
  private buyCrystalPack(pack: ArenaPack) {
    const failure = this.crystalPackFailure(pack)
    if (failure) return this.actionNotice(failure)
    if (this.requestPack) this.requestPack(pack)
    else this.world.arena.grantPack(this.world.player.id, pack)
    this.publish()
  }
  /** Opponents' mass is shown offline and to scouts online. */
  get seesMass() {
    return !this.network || this.scout
  }
  readonly guards = new Set<number>()
  confirmMatch?(ready: boolean): void
  moderate?(action: 'kick' | 'ban', id: number): void
  sendSignal?(signal: Signal): void
  teamCall?(message: TacticalMessage): void
  /**
   * Emoji reactions above each owner's cells: `until` is a host tick, `shownAt` the local
   * `performance.now()` at which it first appeared, for its entrance.
   */
  readonly reactions = new Map<number, { reaction: Reaction; until: number; shownAt: number }>()
  /** Pack bound to F1 through F10. Backquote cycles it. */
  reactionPack = 0
  /** Hides other owners' reactions. The owner still sees its own. */
  reactionsMuted = false
  private reactionReadyAt = 0
  muteTeammate?(owner: number, muted: boolean): void
  abstract respawn(): void
  abstract eventControl(command: EventControl): void
  setBotDiagnostics?(open: boolean): void
  constructor(public world: { arena: Arena; player: Player }) {
    this.camera.x = this.camera.y = world.arena.size / 2
    this.snapshot = this.read()
  }
  clock = new FixedStepClock()
  camera = { x: rules.size / 2, y: rules.size / 2, zoom: 1 }
  controlMode: ControlMode = 'pointer'
  showBounds = false
  showBuckets = false
  /** Development-only overlay of absorption geometry and rejection reasons. */
  showCollisions = false
  readonly collisionContact = { cursor: 0, count: 0, report: '' }
  private cursor: Point | null = null
  private pointer: Point | null = null
  private steering: Steering = { mode: 'idle' }
  private pending: Record<Action, number[]> = { split: [], eject: [] }
  private available = { split: 0, eject: 0 }
  private nextEvolution: Species | undefined
  private abilityPurchases: Species[] = []
  private nextAbility = false
  private pendingTools: CounterTool[] = []
  private pendingToolPurchases: CounterTool[] = []
  private inputTick = 0
  private ejectHolds = new Set<'keyboard' | 'pointer' | 'mouse'>()
  protected get heldEject() {
    return this.ejectHolds.size > 0
  }
  protected urgent = false
  private listeners = new Set<() => void>()
  private hudElapsed = 0
  protected message = ''
  protected snapCamera = true
  private feedback = new Set<(event: ArenaEvent) => void>()
  private notice = ''
  private noticeUntil = 0
  private frameTime = 0
  private frameCount = 0
  private fps = 0
  private renderFrames = 0
  /** Gameplay bodies submitted by the most recent culled arena render. */
  visibleEntities: number | null = null
  private renderMs = 0
  private viewport = { width: 0, height: 0 }
  private snapshot: ReturnType<GameSession['read']>

  getSnapshot = () => this.snapshot
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  /** Input and local cooldowns use the same simulation timeline. */
  protected get ownerTick() {
    return this.world.arena.tick
  }
  private read() {
    const { arena, player } = this.world
    const center = groupCenter(player)
    const ownerTick = this.ownerTick
    const active = activeAbility(player, ownerTick)
    const mergeAt = Math.max(ownerTick, ...Array.from(player.cells, (c) => c.mergeAt))
    const survey = surveyArena(arena, player)
    if (this.standings) {
      const rows = this.standings.rows
      survey.rank = rows.findIndex((row) => row.id === player.id) + 1
      survey.population = rows.length
      for (const contact of survey.contacts) contact.name = this.nameOf(contact.id)
      survey.leaders = rows.slice(0, 3).map((row) => ({
        ...row,
        name: this.nameOf(row.id),
        local: row.id === player.id,
        x: 0,
        y: 0,
      }))
    }
    return {
      survivalZone:
        this.network?.match?.phase === 'active' && this.network.match.survival
          ? survivalZone(arena.size, arena.tick, this.network.match.survival.schedule)
          : undefined,
      arenaSize: arena.size,
      seesMass: this.seesMass,
      crystalPacks: this.crystalPacks,
      ...survey,
      bounty: this.standings?.bounty
        ? {
            ...this.standings.bounty,
            name: this.nameOf(this.standings.bounty.owner),
            local: this.standings.bounty.owner === player.id,
          }
        : undefined,
      collisionDiagnostics: this.showCollisions
        ? { count: this.collisionContact.count, report: this.collisionContact.report }
        : null,
      species: player.species,
      fieldSpecies: active ? player.fieldSpecies : null,
      charges: { ...player.charges },
      spendableMass: Math.max(0, Math.floor(center.mass - rules.metabolicFloor)),
      toolSlots: counterToolIds.map((id) => ({
        id,
        ...counterTools[id],
        charges: player.toolCharges[id],
        purchaseFailure: this.crystalPacks
          ? this.crystalPackFailure(id)
          : packMassFailure(center.mass, counterTools[id].pack.cost),
        costLabel: this.packCost(id, counterTools[id].pack.cost),
        remaining: Math.max(
          0,
          Math.ceil(((player.toolReadyAt[id] ?? 0) - ownerTick) / simulationConfig.ticksPerSecond),
        ),
      })),
      revealed: player.revealedUntil > arena.tick,
      bestRank: player.bestRank,
      partialLosses: player.partialLosses,
      defeated: player.opponentsDefeated,
      lastSpecies: player.lastSpecies,
      purchaseFailures: Object.fromEntries(
        speciesChoices.map((id) => [id, purchaseFailure(player, id, center.mass)]),
      ),
      refillFailures: Object.fromEntries(
        speciesChoices.map((id) => [
          id,
          this.crystalPacks
            ? this.crystalPackFailure(id)
            : abilityPackFailure(player, id, center.mass),
        ]),
      ),
      evolutionAvailable: arena.mode.evolution && !player.species && canEvolve(player),
      unlocked: speciesChoices.filter((id) => canEvolve(player, id)),
      worldEvent: arena.worldEvents.state,
      pulseSeconds: Math.max(
        0,
        Math.ceil(
          ((arena.worldEvents.state.pulseAt ?? 0) - arena.tick) / simulationConfig.ticksPerSecond,
        ),
      ),
      eventSeconds: Math.max(
        0,
        Math.ceil(
          ((eventRunning(arena.worldEvents.state)
            ? arena.worldEvents.state.activeUntil
            : arena.worldEvents.state.until) -
            arena.tick) /
            simulationConfig.ticksPerSecond,
        ),
      ),
      participation: this.network
        ? this.network.participation
        : arena.worldEvents.report(player.id),
      eventTools: import.meta.env.DEV && (!this.network || this.network.supportsEventTools),

      ability: active ?? (player.species ? speciesRules[player.species].ability : null),
      abilityUnavailable: player.species ? abilityFailure(player, ownerTick) : undefined,
      abilityWindup: active
        ? Math.max(0, player.abilityStartedAt + ticksFor(active.windup) - ownerTick) /
          simulationConfig.ticksPerSecond
        : 0,
      abilityActive: Math.max(0, player.abilityUntil - ownerTick) / simulationConfig.ticksPerSecond,
      abilityCooldown: player.species
        ? Math.max(0, abilityReadyAt(player, player.species) - ownerTick) /
          simulationConfig.ticksPerSecond
        : 0,
      abilitySlots: speciesChoices.map((id) => ({
        id,
        name: speciesRules[id].ability.name,
        charges: player.charges[id] ?? 0,
        cost: speciesRules[id].ability.cost,
        costLabel: this.packCost(id, speciesRules[id].ability.cost),
        unlockMass: speciesRules[id].unlockMass,
        active: !!active && player.species === id && !player.fieldSpecies,
        cooldown: Math.max(
          0,
          Math.ceil((abilityReadyAt(player, id) - ownerTick) / simulationConfig.ticksPerSecond),
        ),
        failure:
          arena.mode.abilities && arena.mode.evolution
            ? this.crystalPacks && !player.charges[id]
              ? this.crystalPackFailure(id)
              : castFailure(player, ownerTick + 1, id, center.mass)
            : 'Abilities are off in this mode.',
      })),
      distortion: this.network?.distortion ?? survey.distortion,
      network: this.network ? { ...this.network } : null,
      shieldSeconds: Math.max(
        0,
        Math.ceil((player.protectedUntil - arena.tick) / simulationConfig.ticksPerSecond),
      ),
      region: regionAt(
        center.mass ? center.x : this.camera.x,
        center.mass ? center.y : this.camera.y,
        arena.size,
      ),
      fps: this.fps,
      renderFrames: this.renderFrames,
      renderMs: this.renderMs,
      notice:
        arena.tick < this.noticeUntil
          ? this.notice
          : player.combat &&
              player.combat.lastEscape >= 0 &&
              arena.tick - player.combat.lastEscape < ticksFor(3)
            ? 'Pursuit escaped'
            : '',
      splitCooldown: Math.max(0, player.splitAt - ownerTick) / simulationConfig.ticksPerSecond,
      ejectCooldown: Math.max(0, player.ejectAt - ownerTick) / simulationConfig.ticksPerSecond,
      viewX: this.camera.x / arena.size,
      viewY: this.camera.y / arena.size,
      viewWidth: this.viewport.width / (this.camera.zoom * arena.size),
      viewHeight: this.viewport.height / (this.camera.zoom * arena.size),
      alive: player.diedAt === null,
      mass: Math.round(center.mass),
      cells: player.cells.size,
      x: Math.round(center.mass ? center.x : this.camera.x),
      y: Math.round(center.mass ? center.y : this.camera.y),
      peak: Math.round(player.peakMass),
      food: player.foodEaten,
      consumed: player.cellsEaten,
      seconds: Math.floor(
        ((player.diedAt ?? arena.tick) - player.bornAt) / simulationConfig.ticksPerSecond,
      ),
      mergeSeconds:
        player.cells.size > 1
          ? Math.ceil((mergeAt - ownerTick) / simulationConfig.ticksPerSecond)
          : 0,
      tick: arena.tick,
      seed: arena.seed,
      pellets: arena.pellets.size,
      dropped: Math.round(this.clock.droppedMs),
      mode: this.controlMode,
      bounds: this.showBounds,
      buckets: this.showBuckets,
      message: this.message,
      reactionPack: this.reactionPack,
      reactionsShown: [...this.reactions.keys()].flatMap((owner) => {
        const shown = this.reactionOf(owner)
        const entry = shown && reactionEntry(shown.reaction)
        if (!entry || (owner !== player.id && !arena.players.get(owner)?.cells.size)) return []
        return [
          {
            owner,
            local: owner === player.id,
            name: owner === player.id ? 'You' : this.nameOf(owner),
            glyph: entry.glyph,
            label: entry.label,
          },
        ]
      }),
    }
  }
  protected publish() {
    this.snapshot = this.read()
    this.listeners.forEach((listener) => listener())
  }
  onFeedback(listener: (event: ArenaEvent) => void) {
    this.feedback.add(listener)
    return () => {
      this.feedback.delete(listener)
    }
  }
  protected dispatch(event: ArenaEvent) {
    if (
      event.owner !== this.world.player.id &&
      isHidden(this.world.arena.players.get(event.owner), this.world.arena.tick)
    )
      return
    if (event.owner === this.world.player.id) {
      const notices = {
        split: 'Cell divided',
        merge: 'Cells recombined',
        consume: event.finish
          ? [
              event.finish.revenge ? 'Revenge' : undefined,
              event.finish.multi >= 2 ? event.finish.multi + '× multi-kill' : undefined,
              event.finish.streak >= 3 ? event.finish.streak + ' kill streak' : undefined,
            ]
              .filter(Boolean)
              .join(' · ') || 'Opponent defeated'
          : 'Specimen absorbed',
        fracture: 'Hazard fracture',
        spawn: 'Specimen spawned',
        transit: event.provisional ? 'Entering gate' : 'Gate crossed',
        death: 'Specimen lost',
        eject: 'Mass ejected',
        feed:
          event.pickup && isCounterTool(event.pickup)
            ? counterTools[event.pickup].name + ' +1 use'
            : '',
        tool:
          event.disrupted === 'dash'
            ? 'Rush interrupted'
            : event.disrupted === 'shield'
              ? 'Energy Shield disrupted'
              : event.disrupted === 'spikes'
                ? 'Spiky Carapace disrupted'
                : event.tool
                  ? counterTools[event.tool].name + ' used'
                  : '',
        evolve: event.species
          ? speciesRules[event.species].name + (event.provisional ? ' selected' : ' equipped')
          : '',
        'ability-start': event.species ? speciesRules[event.species].ability.name + ' active' : '',
        'ability-end': event.species
          ? speciesRules[event.species].ability.name +
            (event.cancelledBy ? ' interrupted' : ' ended')
          : '',
      }
      if (notices[event.kind]) {
        if (
          (event.kind === 'eject' && !this.network) ||
          this.notice !== notices[event.kind] ||
          this.world.arena.tick >= this.noticeUntil
        )
          this.urgent = true
        this.notice = notices[event.kind]
        this.noticeUntil = this.world.arena.tick + simulationConfig.ticksPerSecond * 2
      }
    }
    this.feedback.forEach((listener) => listener(event))
  }
  signalSpawn() {
    const [cell] = this.world.player.cells
    if (cell)
      this.dispatch({
        kind: 'spawn',
        owner: cell.owner,
        cellId: cell.id,
        x: cell.x,
        y: cell.y,
        fromX: cell.x,
        fromY: cell.y,
        radius: cell.radius,
      })
  }
  cycleReactionPack() {
    this.reactionPack = (this.reactionPack + 1) % reactionPacks.length
    this.publish()
  }
  /** Shows a reaction from the current pack above the owner's cells. Slot 0 is F1. */
  react(slot: number) {
    const entry = reactionPacks[this.reactionPack]?.entries[slot]
    const { arena, player } = this.world
    const now = performance.now()
    if (!entry || !player.cells.size || now < this.reactionReadyAt) return
    this.reactionReadyAt = now + networkConfig.reactionCooldownSeconds * 1000
    this.showReaction(
      player.id,
      entry.id,
      arena.tick + ticksFor(networkConfig.reactionDisplaySeconds),
    )
    this.sendReaction(entry.id)
  }
  /** Online sessions send the reaction to the host. A local arena only shows it. */
  protected sendReaction(reaction: Reaction) {
    void reaction
  }
  protected showReaction(owner: number, reaction: Reaction, until: number) {
    const shown = this.reactions.get(owner)
    this.reactions.set(owner, {
      reaction,
      until,
      // The host's echo of the owner's own reaction keeps its entrance.
      shownAt: shown?.reaction === reaction ? shown.shownAt : performance.now(),
    })
    this.publish()
  }
  /** The active reaction above an owner's cells, if any. */
  reactionOf(owner: number) {
    const shown = this.reactions.get(owner)
    if (!shown) return undefined
    if (shown.until <= this.world.arena.tick) {
      this.reactions.delete(owner)
      return undefined
    }
    if (this.reactionsMuted && owner !== this.world.player.id) return undefined
    return shown
  }
  setMode(mode: ControlMode) {
    this.stop()
    this.controlMode = mode
    this.publish()
  }
  aimAtScreenOffset(x: number, y: number, steer = true) {
    this.cursor = { x, y }
    if (steer && this.controlMode === 'pointer') this.pointer = this.cursor
  }
  clearCursor() {
    this.cursor = this.pointer = null
  }
  direction(x: number, y: number) {
    this.pointer = null
    const length = Math.max(1, Math.hypot(x, y))
    this.steering = x || y ? { mode: 'direction', x: x / length, y: y / length } : { mode: 'idle' }
  }
  action(action: Action) {
    if (this.world.player.cells.size && this.pending[action].length < rules.maxBufferedActions) {
      this.pending[action].push(this.inputTick + ticksFor(rules.actionBufferSeconds))
      this.actionQueued()
    }
  }
  evolve(species: Species) {
    if (!this.world.arena.mode.evolution) return
    const { player, arena } = this.world
    const failure = purchaseFailure(player, species, groupCenter(player).mass)
    if (failure) return this.actionNotice(failure)
    if (player.abilityUntil > arena.tick)
      return this.actionNotice('Switch after the active ability ends.')
    this.nextEvolution = species
    this.actionQueued()
  }
  /** One key per ability: equip that form (buying an empty pack) and cast it. */
  castAbility(species: Species) {
    const { arena, player } = this.world
    if (!arena.mode.abilities || !arena.mode.evolution) return
    // In a crystal arena an empty ability key buys a pack. Online the next press casts it once the
    // host has granted it; offline the free practice pack is granted and cast at once.
    if (this.crystalPacks && !player.charges[species]) {
      if (this.requestPack) return this.buyCrystalPack(species)
      const failure = arena.packFailure(player.id, species)
      if (failure) return this.actionNotice(failure)
      arena.grantPack(player.id, species)
    }
    const reason = castFailure(player, this.ownerTick + 1, species, groupCenter(player).mass)
    if (reason) return this.actionNotice(reason)
    this.nextEvolution = species
    this.nextAbility = true
    this.actionQueued()
  }
  buyAbility(species: Species) {
    if (!this.world.arena.mode.abilities) return
    if (this.crystalPacks) return this.buyCrystalPack(species)
    const player = this.world.player
    const failure = abilityPackFailure(player, species, groupCenter(player).mass)
    if (failure) return this.actionNotice(failure)
    if (this.abilityPurchases.length < rules.maxBufferedActions) {
      this.abilityPurchases.push(species)
      this.actionQueued()
    }
  }
  buyTool(tool: CounterTool) {
    if (!this.world.arena.mode.abilities) return
    const { player } = this.world
    if (!player.cells.size) return
    if (this.crystalPacks) return this.buyCrystalPack(tool)
    const failure = packMassFailure(groupCenter(player).mass, counterTools[tool].pack.cost)
    if (failure) return this.actionNotice(failure)
    if (this.pendingToolPurchases.length < rules.maxBufferedActions) {
      this.pendingToolPurchases.push(tool)
      this.actionQueued()
    }
  }
  useTool(tool: CounterTool) {
    if (!this.world.arena.mode.abilities) return
    const failure = counterToolFailure(this.world.player, tool, this.ownerTick + 1)
    if (failure) return this.actionNotice(failure)
    if (!this.pendingTools.includes(tool)) {
      this.pendingTools.push(tool)
      this.actionQueued()
    }
  }
  activateAbility() {
    if (!this.world.arena.mode.abilities) return
    const reason = abilityFailure(this.world.player, this.ownerTick + 1)
    if (reason) this.actionNotice(reason)
    else {
      this.nextAbility = true
      this.actionQueued()
    }
  }
  protected actionNotice(message: string) {
    this.notice = message
    this.noticeUntil = this.world.arena.tick + ticksFor(2)
    this.publish()
  }
  holdEject(held: boolean, source: 'keyboard' | 'pointer' | 'mouse' = 'keyboard') {
    const starting = held && !this.heldEject
    if (held) this.ejectHolds.add(source)
    else this.ejectHolds.delete(source)
    if (starting) this.actionQueued()
  }
  releaseEject() {
    this.ejectHolds.clear()
  }
  private takeAction(kind: Action, readyAt: number) {
    const queue = this.pending[kind]
    while (queue.length && queue[0]! < this.inputTick) queue.shift()
    if (!queue.length && !(kind === 'eject' && this.heldEject)) return false
    if (this.inputTick < this.available[kind] || this.ownerTick + 1 < readyAt) return false
    queue.shift()
    this.available[kind] =
      this.inputTick + ticksFor(kind === 'split' ? rules.splitCooldown : rules.ejectCooldown)
    return true
  }
  stop() {
    this.clearCursor()
    this.direction(0, 0)
    this.pending.split.length = this.pending.eject.length = 0
    this.releaseEject()
    this.pendingTools.length = 0
    this.pendingToolPurchases.length = 0
    this.abilityPurchases.length = 0
    this.nextEvolution = undefined
    this.nextAbility = false
  }
  protected currentSteering(): Steering {
    return this.pointer ? { mode: 'target', ...this.worldTarget(this.pointer) } : this.steering
  }
  private worldTarget(pointer: Point): Point {
    return {
      x: Math.max(0, Math.min(this.world.arena.size, this.camera.x + pointer.x / this.camera.zoom)),
      y: Math.max(0, Math.min(this.world.arena.size, this.camera.y + pointer.y / this.camera.zoom)),
    }
  }
  displayCells() {
    return this.world.player.cells
  }
  /** Draw-only bodies that are not in the replica's spatial index. */
  previewCells(): readonly Entity[] {
    return []
  }
  collectDrawBodies(
    into: Map<number, Entity>,
    left: number,
    top: number,
    right: number,
    bottom: number,
  ) {
    into.clear()
    this.world.arena.index.queryInto(into, left, top, right, bottom)
  }
  bodiesIn(left: number, top: number, right: number, bottom: number) {
    return this.world.arena.index.query(left, top, right, bottom)
  }
  hiddenPellet(id: number) {
    void id
    return false
  }
  visualBody(e: Entity): Entity {
    return e
  }
  presentationTick(entity: Entity) {
    void entity
    return this.world.arena.tick
  }
  frame(ms: number, width: number, height: number) {
    const { player } = this.world
    this.viewport.width = width
    this.viewport.height = height
    this.frameTime += ms
    this.frameCount++
    this.renderFrames++
    this.renderMs += ms
    if (this.frameTime >= 1000) {
      this.fps = Math.round((this.frameCount * 1000) / this.frameTime)
      this.frameCount = 0
      this.frameTime = 0
    }
    this.advanceFromRender(ms)
    this.present(ms)
    this.follow(ms, width, height)
    this.hudElapsed += ms
    if (this.urgent || this.hudElapsed >= 200 || this.snapshot.alive !== (player.diedAt === null)) {
      this.urgent = false
      this.hudElapsed = 0
      this.publish()
    }
  }
  private follow(ms: number, width: number, height: number) {
    const visible = this.displayCells()
    if (!visible.size) return
    const alpha = this.clock.alpha
    let x = 0,
      y = 0,
      mass = 0,
      spread = 1
    for (const cell of visible) {
      const body = this.visualBody(cell)
      const point = this.positionOf(body, alpha)
      x += point.x * body.mass
      y += point.y * body.mass
      mass += body.mass
      spread = Math.max(spread, body.radius)
    }
    x /= mass
    y /= mass
    if (visible.size > 1)
      for (const cell of visible) {
        const body = this.visualBody(cell)
        const point = this.positionOf(body, alpha)
        spread = Math.max(spread, Math.hypot(point.x - x, point.y - y) + body.radius)
      }
    const base = Math.min(1.65, Math.max(0.8, width / 650), height / 380)
    const zoom = Math.max(
      0.14,
      Math.min(
        base * (rules.startMass / Math.max(rules.startMass, mass)) ** 0.23,
        Math.min(width, height) / (3.4 * spread),
      ),
    )
    const blend = this.snapCamera ? 1 : 1 - Math.exp(-Math.max(0, ms) / 130)
    this.camera.x = x
    this.camera.y = y
    this.camera.zoom += (zoom - this.camera.zoom) * blend
    this.snapCamera = false
  }
  /** Local arenas advance from their frame driver. Online sessions own a separate prediction timer. */
  protected advanceFromRender(ms: number) {
    this.clock.advance(ms, () => this.advance(this.sampleInput()))
  }
  protected actionQueued() {}
  protected sampleInput(): PlayerInput
  protected sampleInput(actionOnly: true): PlayerInput | undefined
  protected sampleInput(actionOnly = false): PlayerInput | undefined {
    const { player } = this.world
    this.inputTick++
    const tool = this.pendingTools.shift()
    const buyTool = this.pendingToolPurchases.shift()
    const buyAbility = this.abilityPurchases.shift()
    const split = this.takeAction('split', player.splitAt)
    const eject = this.takeAction('eject', player.ejectAt)
    if (
      actionOnly &&
      !split &&
      !eject &&
      !tool &&
      !buyTool &&
      !buyAbility &&
      !this.nextEvolution &&
      !this.nextAbility
    ) {
      this.inputTick--
      return
    }
    const input = {
      steering: this.currentSteering(),
      ...(eject && this.cursor && !this.pointer
        ? { ejectTarget: this.worldTarget(this.cursor) }
        : {}),
      ...(tool === 'disruptor' && this.cursor ? { toolTarget: this.worldTarget(this.cursor) } : {}),
      ...(buyAbility ? { buyAbility } : {}),
      ...(buyTool ? { buyTool } : {}),
      ...(tool ? { tool } : {}),
      ...(this.nextEvolution ? { evolve: this.nextEvolution } : {}),
      ...(this.nextAbility ? { ability: true } : {}),
      split,
      eject,
    }
    this.nextEvolution = undefined
    this.nextAbility = false
    return input
  }
  protected abstract advance(input: PlayerInput): void
  protected present(_ms: number) {
    void _ms
  }
  protected clearTiming() {
    this.hudElapsed = 0
    this.available = { split: 0, eject: 0 }
  }
  protected clearNotice() {
    this.notice = ''
    this.noticeUntil = 0
  }
  protected notify(message: string) {
    this.message = message
    this.publish()
  }
  nameOf(id: number) {
    const row = this.standings?.rows.find((r) => r.id === id)
    if (
      row &&
      this.world.arena.mode.teamSize > 1 &&
      this.world.arena.teammates(this.world.player.id, id) &&
      this.world.player.id !== id
    )
      return row.name + ' · Ally'
    return row
      ? (row.bot ? 'AI · ' : '') + row.name
      : this.network
        ? (this.network.match?.seats.find((s) => s.owner === id)?.name ?? 'Specimen')
        : 'DUMMY'
  }
  /** The owner's own name, as shown in the centre of its cells. */
  plainName(id: number) {
    return (
      this.standings?.rows.find((r) => r.id === id)?.name ??
      this.network?.match?.seats.find((s) => s.owner === id)?.name ??
      (this.network ? '' : id === this.world.player.id ? 'You' : 'Dummy')
    )
  }
  isBot(id: number) {
    return !!this.standings?.rows.find((r) => r.id === id)?.bot
  }
  authoritativeCell(cell: Cell): Cell | undefined {
    return this.world.arena.entities.get(cell.id) === cell ? cell : undefined
  }
  duelOwner(id: number): DuelOwner | undefined {
    return this.world.arena.players.get(id)
  }
  /** Where the host last placed a body. Local worlds are their own authority. */
  authoritativePose(e: Entity): Point {
    return e
  }
  positionOf(e: Entity, alpha: number): Point {
    return 'previousX' in e
      ? {
          x: e.previousX + (e.x - e.previousX) * alpha,
          y: e.previousY + (e.y - e.previousY) * alpha,
        }
      : e
  }
}
