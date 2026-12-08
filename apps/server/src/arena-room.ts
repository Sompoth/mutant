import { ArenaLife, EventCredits } from './progression/arena-life.js'
import { MissionWatch } from './progression/mission-watch.js'
import type { ProgressionService } from './progression/service.js'
import { AccountError, type Admission, type ProgressRepository } from './progression/contracts.js'
import { growthBoost, isArenaPack, type Appearance } from '@mutant-io/game-config'
import type { ClanMark, SaveStatus, SeasonEventNotice } from '@mutant-io/shared'
import type { RankedQueue, RankedAllocation } from './ranked/queue.js'
import { MatchLifecycle } from './match-lifecycle.js'
import { randomInt, randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { Room, ServerError, type Client } from '@colyseus/core'
import type { Operations } from './operations.js'
import {
  gameModes,
  survivalMode,
  survivalRules,
  type SurvivalSchedule,
  teamRules,
  teamWarsRules,
  duelConfig,
  matchTiming,
  modeFoodTarget,
  type GameModeRules,
  type GameMode,
  isCompetitiveMode,
  type CompetitiveMode,
  botConfig,
  cosmeticSlots,
  networkConfig as net,
  simulationConfig,
  isWorldEventKind,
  type BotDifficulty,
} from '@mutant-io/game-config'
import {
  Arena,
  duelSpawn,
  teamSpawn,
  TeamTerritory,
  survivalSpawn,
  survivalSeatSector,
  seedSurvivalField,
  nextTeamWave,
  seedDuelField,
  FixedStepClock,
  controlWorldEvent,
  groupCenter,
  rankingMass,
  rewindTicks,
  idleInput,
  isPhased,
  isHidden,
  ticksFor,
  type LifeBoost,
  type Player,
  type PlayerInput,
} from '@mutant-io/simulation'
import {
  ARENA_PROTOCOL,
  MATCH_PROTOCOL,
  isMatchReady,
  isTacticalMessage,
  type TeamView,
  type TeamUpdate,
  type TeamCall,
  type MatchState,
  type MatchResult,
  guestName,
  isInputFrame,
  unpackControls,
  creditsHeldInput,
  hasInputAction,
  FrameDelta,
  validJoin,
  isSignal,
  isReaction,
  type ArenaReaction,
  type EventFrequency,
  type ObserverView,
  encodeArenaFrame,
  type BodyRowCache,
  type InputFrame,
  type RoomStandings,
} from '@mutant-io/shared'
import { LobbyDirectory, grantLifetimeMs } from './lobby.js'
import { Bounties, type BountySettings } from './bounties.js'
import { every } from './room-timer.js'
import { SeatAnalytics } from './analytics/seat.js'
import { InterestView } from './room-snapshot.js'
import { BotPopulation, shieldSpawn } from './bots/population.js'

export interface ArenaRoomOptions {
  rankedQueue?: RankedQueue
  bounty?: BountySettings
  capacity?: number
  maxRooms?: number
  operations?: Operations
  populationTarget?: number
  botDifficulty?: BotDifficulty
  botDiagnostics?: boolean
  eventTools?: boolean
  graceSeconds?: number
  duelRoundSeconds?: number
  duelReconnectSeconds?: number
  protectionSeconds?: number
  /** Longest rival rewind for a lagging human attacker, in ms. 0 disables compensation. */
  lagCompensationMs?: number
  snapshotHz?: number
  duoBattleEnabled?: boolean
  duoRoundSeconds?: number
  survivalEnabled?: boolean
  survivalPlayers?: number
  survivalPhases?: SurvivalSchedule
  teamWarsScoreLimit?: number
  teamWarsTeams?: number
  teamWarsSize?: number
  practiceDuelEnabled?: boolean
  rankedDuelEnabled?: boolean
  unratedDuelEnabled?: boolean
  previewModes?: readonly CompetitiveMode[]
  createWorld?: (mode: GameModeRules) => Arena
  /** `mass` sells Endless packs for mass, as before crystal packs. Default: the mode's currency. */
  packCurrency?: 'mass' | 'crystals'
  onMatchResult?: (result: Readonly<MatchResult>) => void | Promise<void>
  onSnapshotBatch?: (durationMs: number) => void
  onTick?: (durationMs: number, world: Arena) => void
}
/** How often a public Endless room re-reads the event schedule, in milliseconds. */
const seasonalRefreshMs = 30_000
export function publicWorld(
  seed = randomInt(0x100000000),
  frequency?: EventFrequency,
  mode: GameModeRules = gameModes.endless,
) {
  const arena = new Arena(seed, modeFoodTarget(mode), frequency ?? mode.events, mode)
  if (mode.survival) {
    seedSurvivalField(arena)
    return arena
  }
  if (mode.symmetricField) {
    seedDuelField(arena)
    return arena
  }
  while (arena.foodCount < arena.foodTarget) arena.addFood()
  for (let i = 0; i < mode.hazards; i++) arena.addHazard(arena.randomPoint())
  return arena
}
/** What observers see of an owner beyond its bodies. Replaced, never mutated, on any change. */
interface Look {
  equipped: Appearance
  clan?: ClanMark
}
const lookOf = (equipped: Appearance, clan: ClanMark | undefined): Look =>
  clan ? { equipped, clan } : { equipped }
interface Seat {
  spawnSector?: number
  admission?: Admission
  expelled?: boolean
  life?: ArenaLife
  /** Product analytics for this account's session in the room. */
  analytics?: SeatAnalytics
  /** Completion notices for this life. In memory only. */
  missions?: MissionWatch
  progress: SaveStatus
  sentProgress?: SaveStatus
  sentLooks: Map<number, Look>
  /** Cell mass limits of visible owners last sent to a scout. */
  sentLimits?: Map<number, number>
  /** A life boost purchase is being charged before this respawn. */
  respawning?: boolean
  /** A crystal pack purchase is in flight. */
  buyingPack?: boolean
  player: Player
  name: string
  link: Client | null
  signalAt: number
  /** Host tick from which this seat may react again. */
  reactionAt: number
  muted: Set<number>
  sentTeam?: { privateState: string; territory: string }
  ready: boolean
  debug: boolean
  botCellsEaten: number
  view: InterestView
  inputs: InputFrame[]
  received: number
  ack: number
  lastTick: number
  held: number
  delta: FrameDelta
  lastTiming: number
  skipped: number
  blockedSince: number | undefined
  lastReportedSkipped: number
  matchRevision?: number
  reconnectMs: number
  standingsRevision: number
  lastSentTick: number
  steering: PlayerInput['steering']
  /** Earliest admissible view for this seat, reset on a new stream or life. */
  earliestView: number
  tokens: number
  refill: number
}
export function arenaRoom(
  options: ArenaRoomOptions,
  lobby = new LobbyDirectory(),
  modeId: Exclude<GameMode, 'practice'> = 'endless',
  progression?: ProgressionService,
): new () => Room {
  const preset =
    modeId === 'ranked-survival'
      ? survivalMode(options.survivalPlayers, options.survivalPhases)
      : modeId === 'team-wars'
        ? {
            ...teamWarsRules(options.teamWarsTeams, options.teamWarsSize),
            territoryTarget: options.teamWarsScoreLimit ?? teamRules.scoreLimit,
          }
        : modeId === 'duo-battle' && options.duoRoundSeconds
          ? { ...gameModes[modeId], durationSeconds: options.duoRoundSeconds }
          : gameModes[modeId]
  const timed =
    preset.duel && options.duelRoundSeconds !== undefined
      ? {
          ...preset,
          durationSeconds: Math.min(duelConfig.roundSeconds, Math.max(1, options.duelRoundSeconds)),
        }
      : preset
  // Operators may sell Endless packs for mass instead of crystals. Mass modes stay mass.
  const mode =
    options.packCurrency === 'mass' && timed.packCurrency === 'crystals'
      ? { ...timed, packCurrency: 'mass' as const }
      : timed
  const grace = mode.duel
    ? (options.duelReconnectSeconds ?? duelConfig.reconnectSeconds)
    : (options.graceSeconds ?? net.graceSeconds)
  const privateArena = modeId === 'private'
  const finiteMode = isCompetitiveMode(modeId) ? modeId : undefined
  const eventTools =
    !finiteMode && options.eventTools === true && process.env.NODE_ENV !== 'production'
  const botDiagnostics =
    !finiteMode && options.botDiagnostics === true && process.env.NODE_ENV !== 'production'
  const optionsRanked = options.rankedQueue
  const ops = options.operations
  function refused(reason: string) {
    if (ops) ops.rejected(reason)
    return false
  }
  return class ArenaRoom extends Room {
    private allocation?: RankedAllocation
    private prestartWithdrawal: string | undefined
    private match = finiteMode ? new MatchLifecycle(randomUUID(), finiteMode, mode) : undefined
    private closing = false
    private preparedRound = 0
    private duelRoundEnds = Infinity
    private duelMatchEnds = Infinity
    private rosterLocked = false
    private reportedResult = false
    private arena!: Arena
    private readonly connectedTerritoryOwners = new Set<number>()
    private territory =
      mode.victory === 'territory-score'
        ? new TeamTerritory(mode.arenaSize, mode.maxPlayers / mode.teamSize)
        : undefined
    private bots!: BotPopulation
    private hunts = new Bounties(options.bounty)
    private eventCredits = new EventCredits()
    private looks = new Map<number, Look>()
    private unsubscribe: (() => void) | undefined
    private fixed = new FixedStepClock()
    private seats = new Map<string, Seat>()
    private commands = new Map<number, PlayerInput>()
    private timers: (() => void)[] = []
    private lastStandings: RoomStandings | undefined
    private standingsRevision = 0
    private timingStart = performance.now()
    private timingTicks = 0
    private timingMs = 0
    private measuredTiming: { tickHz: number; tickMs: number } | undefined
    private privateRules?: ReturnType<LobbyDirectory['claimCreation']>
    private banned = new Set<string>()
    private hostId: string | undefined
    /** Live seasonal event in a public Endless room. Presentation and arena rotation only. */
    private season: SeasonEventNotice | null = null
    static override async onAuth(_token: string, options: unknown) {
      if (finiteMode) {
        if (
          !options ||
          typeof options !== 'object' ||
          !('mode' in options) ||
          !('matchVersion' in options)
        )
          return refused('match_options')
        const { mode: requested, matchVersion, ...data } = options
        const { grant, ...join } = data as Record<string, unknown>
        if (
          optionsRanked ? !optionsRanked.validGrant(grant) || !join.credential : grant !== undefined
        )
          return refused('ranked_grant')
        return (
          (requested === finiteMode && matchVersion === MATCH_PROTOCOL && validJoin(join)) ||
          refused('match_options')
        )
      }
      if (!privateArena) return validJoin(options) || refused('join_options')
      if (!options || typeof options !== 'object' || !('ticket' in options))
        return refused('invite')
      const { ticket, ...join } = options
      return (validJoin(join) && lobby.hasTicket(ticket)) || refused('invite')
    }
    override async onCreate(join: { ticket?: string; creation?: string }) {
      if (optionsRanked) {
        const allocation = optionsRanked.claimCreation(join.creation)
        if (!allocation || (allocation.mode ?? 'ranked-duel') !== finiteMode)
          throw new ServerError(403, 'Ranked matchmaking requires a reservation.')
        this.allocation = allocation
        this.match = new MatchLifecycle(allocation.id, finiteMode!, mode)
        this.setSeatReservationTime(optionsRanked.rules.arrivalSeconds)
        this.resetAutoDisposeTimeout(optionsRanked.rules.arrivalSeconds)
        const arrival = setTimeout(() => {
          if (this.match?.accepting) {
            this.match.cancelBeforeStart()
            this.syncMatch()
          }
        }, optionsRanked.rules.arrivalSeconds * 1000)
        arrival.unref()
        this.timers.push(() => clearTimeout(arrival))
      }
      if (options.maxRooms !== undefined && lobby.roomCount >= options.maxRooms) {
        refused('room_limit')
        throw new ServerError(503, 'All arenas are busy. Try again shortly.')
      }
      if (privateArena) {
        this.privateRules = lobby.claimCreation(join?.ticket, this.roomId)
        if (!this.privateRules) throw new Error('Private room creation requires a valid grant.')
        if (this.privateRules.group) {
          this.setSeatReservationTime(grantLifetimeMs / 1000)
          this.resetAutoDisposeTimeout(grantLifetimeMs / 1000)
        }
      }
      this.arena =
        options.createWorld?.(mode) ?? publicWorld(undefined, this.privateRules?.frequency, mode)
      this.arena.lagCompensationTicks = rewindTicks(
        options.lagCompensationMs ?? net.lagCompensationMs,
      )
      this.maxClients =
        mode.duel === 'ai'
          ? 1
          : finiteMode
            ? Math.min(mode.maxPlayers, options.capacity ?? mode.maxPlayers)
            : (this.privateRules?.capacity ?? options.capacity ?? mode.maxPlayers)
      this.bots = new BotPopulation(
        this.arena,
        mode.opponents === 'private-fill' && this.privateRules?.bots
          ? Math.min(this.maxClients, options.populationTarget ?? botConfig.targetPopulation)
          : 0,
        options.botDifficulty ?? botConfig.defaultDifficulty,
        this.privateRules?.protectionSeconds ?? options.protectionSeconds,
      )
      lobby.register(
        this.roomId,
        () => ({
          id: this.roomId,
          name: this.privateRules?.name ?? 'Primordial Basin · ' + this.roomId,
          region: lobby.region,
          humans: [...this.seats.values()].filter((s) => s.link).length,
          bots: this.bots.living,
          ...(modeId === 'endless' &&
          this.arena.worldEvents.state.kind &&
          (this.arena.worldEvents.state.phase === 'announced' ||
            this.arena.worldEvents.state.phase === 'active' ||
            this.arena.worldEvents.state.phase === 'ending')
            ? {
                event: {
                  kind: this.arena.worldEvents.state.kind,
                  phase: this.arena.worldEvents.state.phase,
                },
              }
            : {}),
          capacity: this.maxClients,
          full: this.locked || this.seats.size >= this.maxClients,
        }),
        this.privateRules,
        {
          owner: (account) => {
            for (const [id, s] of this.seats)
              if (s.admission?.account === account && s.link && !s.expelled)
                return { host: id === this.hostId }
            return undefined
          },
          banned: (account) => this.banned.has(account),
          ...(mode.spectators === 'private-opt-in'
            ? { observe: (x: number, y: number, follow: number) => this.observe(x, y, follow) }
            : {}),
        },
        !!finiteMode,
      )
      // Register the allocation before the first await so concurrent creations share one room limit.
      if (privateArena || optionsRanked) await this.setPrivate(true)
      this.unsubscribe = progression?.subscribe((change) => {
        for (const s of this.seats.values())
          if (s.admission?.account === change.account) {
            if (change.kind === 'rotate') {
              if (s.admission.sessionDigest === change.previous) {
                s.admission.sessionDigest = change.next
                s.admission.expiresAt = change.expiresAt
                continue
              }
              if (!change.all) continue
            }
            if (
              change.kind === 'revoke' &&
              change.binding &&
              s.admission.sessionDigest &&
              s.admission.sessionDigest !== change.binding
            )
              continue
            const previous = this.looks.get(s.player.id)
            if (change.kind === 'clan') {
              // A clan rename, logo or membership change. Visible observers receive the new mark.
              if (change.clan) s.admission.clan = change.clan
              else delete s.admission.clan
              this.looks.set(s.player.id, lookOf(previous?.equipped ?? {}, change.clan))
              continue
            }
            const appearance = change.kind === 'appearance' ? change.appearance : null
            if (appearance) s.admission.appearance = appearance
            else {
              this.releaseAdmission(s)
              continue
            }
            if (
              !previous ||
              cosmeticSlots.some((slot) => previous.equipped[slot] !== appearance[slot])
            )
              this.looks.set(s.player.id, lookOf(appearance, previous?.clan))
          }
      })
      this.setPatchRate(null)
      if (mode.teamSize > 1) {
        this.onMessage('team-call', (client, value: unknown) => {
          const s = this.seat(client),
            side = s && this.arena.teams.get(s.player.id)
          if (
            !s?.ready ||
            !side ||
            !s.player.cells.size ||
            this.match?.phase !== 'active' ||
            !isTacticalMessage(value) ||
            s.signalAt > this.arena.tick
          )
            return
          s.signalAt = this.arena.tick + ticksFor(teamRules.signalSeconds)
          const call: TeamCall = {
            matchId: this.match.id,
            side,
            owner: s.player.id,
            message: value,
            until: this.arena.tick + ticksFor(net.signalDisplaySeconds),
          }
          for (const peer of this.seats.values())
            if (
              peer.ready &&
              this.arena.teams.get(peer.player.id) === side &&
              !peer.muted.has(s.player.id) &&
              this.writable(peer)
            )
              peer.link?.send('team-call', call)
        })
        this.onMessage('team-mute', (client, value: unknown) => {
          const s = this.seat(client)
          if (
            !s?.ready ||
            !Array.isArray(value) ||
            value.length !== 2 ||
            !Number.isSafeInteger(value[0]) ||
            typeof value[1] !== 'boolean' ||
            value[0] === s.player.id ||
            !this.arena.teammates(s.player.id, value[0])
          )
            return
          if (value[1]) s.muted.add(value[0])
          else s.muted.delete(value[0])
        })
        this.timers.push(
          every(1000 / teamRules.intelHz, () => {
            if (this.match?.phase === 'active') {
              const stamp = this.territoryStamp()
              for (const s of this.seats.values()) this.sendTeamView(s, stamp)
            }
          }),
        )
      }
      this.onMessage('signal', (client, value: unknown) => {
        const s = this.seat(client)
        if (
          !s?.ready ||
          (this.match && this.match.phase !== 'active') ||
          !s.player.cells.size ||
          mode.teamSize > 1 ||
          !isSignal(value) ||
          s.signalAt > this.arena.tick ||
          isPhased(s.player, this.arena.tick)
        )
          return
        s.signalAt = this.arena.tick + ticksFor(net.signalCooldownSeconds)
        const message = {
          owner: s.player.id,
          name: s.name,
          signal: value,
          until: this.arena.tick + ticksFor(net.signalDisplaySeconds),
        }
        for (const peer of this.seats.values())
          if (
            peer.ready &&
            (!this.match || peer.player.cells.size > 0) &&
            (peer === s || peer.view.visibleOwners.has(s.player.id)) &&
            this.writable(peer)
          )
            peer.link?.send('signal', message)
      })
      this.onMessage('react', (client, value: unknown) => {
        const s = this.seat(client)
        if (
          !s?.ready ||
          (this.match && this.match.phase !== 'active') ||
          !s.player.cells.size ||
          !isReaction(value) ||
          s.reactionAt > this.arena.tick ||
          isPhased(s.player, this.arena.tick)
        )
          return
        s.reactionAt = this.arena.tick + ticksFor(net.reactionCooldownSeconds)
        const message: ArenaReaction = {
          owner: s.player.id,
          reaction: value,
          until: this.arena.tick + ticksFor(net.reactionDisplaySeconds),
        }
        // Only observers who can see the owner's cells learn of the reaction, as with signals.
        for (const peer of this.seats.values())
          if (
            peer.ready &&
            (!this.match || peer.player.cells.size > 0) &&
            (peer === s || peer.view.visibleOwners.has(s.player.id)) &&
            this.writable(peer)
          )
            peer.link?.send('reaction', message)
      })
      if (privateArena)
        this.onMessage('room-control', (client, cmd: unknown) => {
          const host = this.seat(client)
          if (
            !host?.ready ||
            this.hostId !== client.sessionId ||
            !cmd ||
            typeof cmd !== 'object' ||
            !('action' in cmd) ||
            !('id' in cmd)
          )
            return
          if (cmd.action !== 'kick' && cmd.action !== 'ban') return
          const target = [...this.seats.values()].find((s) => s.player.id === cmd.id)
          if (!target || target === host) return
          if (cmd.action === 'ban') {
            if (!target.admission || this.banned.size >= 128) return
            this.banned.add(target.admission.account)
          }
          target.expelled = true
          target.link?.leave(4003)
        })
      this.onMessage('ready', (client, value: unknown) => {
        const s = this.seat(client)
        if (!s || s.ready || value !== ARENA_PROTOCOL) return
        s.ready = true
        if (this.season) client.send('season-event', this.season)
        if (this.territory) this.connectedTerritoryOwners.add(s.player.id)
        this.match?.connected(s.player.id, true)
        if (this.allocation && this.match)
          for (const seat of this.seats.values())
            if (seat.ready) this.match.confirm(seat.player.id, true)
        if (this.match && mode.duel === 'ai')
          for (const id of this.bots.members.keys()) this.match.confirm(id, true)
        this.syncMatch()
        if (mode.packCurrency === 'crystals' && s.admission?.packs)
          client.send('pack-wallet', s.admission.packs)
        s.standingsRevision = -1
        s.blockedSince = undefined
        this.sendFrame(s)
        this.publishStandings()
      })
      if (this.match)
        this.onMessage('match-ready', (client, value: unknown) => {
          const s = this.seat(client),
            match = this.match!
          if (this.allocation || !s?.ready || !isMatchReady(value, match.id)) return
          match.confirm(s.player.id, value.ready)
          this.syncMatch()
        })
      if (eventTools && this.privateRules?.frequency !== 'off')
        this.onMessage('event-control', (client, command: unknown) => {
          const seat = this.seat(client)
          if (
            seat?.ready &&
            (isWorldEventKind(command) || command === 'cancel' || command === 'inspect')
          )
            client.send('notice', controlWorldEvent(this.arena, seat.player, command))
        })
      if (botDiagnostics)
        this.onMessage('bot-debug', (client, value: unknown) => {
          const seat = this.seat(client)
          if (seat?.ready && typeof value === 'boolean') seat.debug = value
        })
      this.onMessage('input', (client, value: unknown) => {
        const seat = this.seat(client)
        if (
          !mode.duel &&
          mode.respawn !== 'team-wave' &&
          seat?.ready &&
          isInputFrame(value, this.arena.size)
        )
          this.enqueue(seat, [value])
      })
      this.onMessage(
        mode.duel ? 'duel-controls' : mode.respawn === 'team-wave' ? 'wave-controls' : 'controls',
        (client, value: unknown) => {
          const seat = this.seat(client)
          if (!seat?.ready) return
          const generation = mode.duel
            ? this.match!.round
            : mode.respawn === 'team-wave'
              ? seat.player.bornAt
              : undefined
          let controls = value
          if (generation !== undefined) {
            if (!Array.isArray(value) || value.length !== 2 || value[0] !== generation) return
            controls = value[1]
          }
          const inputs = unpackControls(controls, this.arena.size)
          if (!inputs || seat.tokens < inputs.length - 1) return
          seat.tokens -= inputs.length - 1
          this.enqueue(seat, inputs)
        },
      )
      this.onMessage('ping', (client, nonce: unknown) => {
        const seat = this.seat(client)
        if (
          seat?.ready &&
          this.writable(seat) &&
          typeof nonce === 'number' &&
          Number.isSafeInteger(nonce) &&
          nonce >= 0
        )
          client.send('pong', nonce)
      })
      // Crystal arenas: the host pays for a pack from the account, then grants it to the owner.
      if (mode.packCurrency === 'crystals')
        this.onMessage('buy-pack', (client, value: unknown) => {
          const s = this.seat(client)
          if (!s?.ready || s.buyingPack || !value || typeof value !== 'object') return
          const { v, pack } = value as { v?: unknown; pack?: unknown }
          if (v !== ARENA_PROTOCOL || !isArenaPack(pack)) return
          const account = s.admission?.account
          const buy = progression?.repo.buyArenaPack?.bind(progression.repo)
          if (!account || !buy || !progression) {
            client.send('notice', 'Sign in to buy packs with crystals.')
            return
          }
          const failure = this.arena.packFailure(s.player.id, pack)
          if (failure) {
            client.send('notice', failure)
            return
          }
          s.buyingPack = true
          const repo = progression.repo
          void buy(account, pack)
            .then(async (paid) => {
              const wallet = paid.wallet
              if (
                this.seats.get(client.sessionId) !== s ||
                this.arena.grantPack(s.player.id, pack)
              ) {
                // The owner died or left while paying: the pack returns as a free credit.
                await repo.returnArenaPack?.(account, paid.id)
                wallet.credits[pack] = (wallet.credits[pack] ?? 0) + 1
                s.link?.send('notice', 'The pack was kept as a free credit.')
              }
              if (s.admission) s.admission.packs = wallet
              s.link?.send('pack-wallet', wallet)
            })
            .catch((error: unknown) => {
              s.link?.send(
                'notice',
                error instanceof AccountError
                  ? error.message
                  : 'Purchases are unavailable. Retry shortly.',
              )
            })
            .finally(() => {
              s.buyingPack = false
            })
        })
      this.onMessage('respawn', (client, v: unknown) => {
        const s = this.seat(client)
        if (
          !s?.ready ||
          mode.respawn !== 'per-life' ||
          v !== ARENA_PROTOCOL ||
          s.player.diedAt === null
        )
          return
        const respawn = (life?: LifeBoost) => {
          if (this.seat(client) !== s || s.player.diedAt === null) return false
          if (this.arena.respawn(s.player.id, undefined, life)) {
            this.protect(s)
            s.analytics?.respawned(this.arena)
            this.beginLife(s)
            s.botCellsEaten = 0
            s.view.baseline = true
            this.spawnCue(s.player)
            return true
          }
          client.send('notice', 'No clear spawn location. Try again.')
          return false
        }
        // Armed one-time boosts are charged first; a life that cannot begin gives them back.
        if (!s.admission || !mode.growthBoosts || !progression?.repo.useLifeBoosts) {
          respawn()
          return
        }
        if (s.respawning) return
        s.respawning = true
        const account = s.admission.account
        void this.lifeBoost(account)
          .then(async (life) => {
            if (!respawn(life.boost) && life.uses.length)
              await progression.repo.restoreLifeBoosts?.(account, life.uses)
          })
          .catch(() => undefined)
          .finally(() => {
            s.respawning = false
          })
      })
      this.onMessage('*', (client) => {
        this.seat(client)
      })
      this.timers.push(
        every(1000 / simulationConfig.ticksPerSecond, (elapsed) => {
          this.clock.tick()
          this.fixed.advance(elapsed, () => this.step())
        }),
      )
      const period = 1000 / (options.snapshotHz ?? net.snapshotHz)
      // The Colyseus room clock is pumped by simulation callbacks. These timers use wall time.
      this.timers.push(
        every(period, () => {
          const start = options.onSnapshotBatch || ops ? performance.now() : 0
          this.syncMatch()
          const bodyRows: BodyRowCache = new WeakMap()
          for (const s of this.seats.values()) if (s.ready && s.link) this.sendFrame(s, bodyRows)
          if (ops || options.onSnapshotBatch) {
            const duration = performance.now() - start
            ops?.snapshots.record(duration)
            options.onSnapshotBatch?.(duration)
          }
        }),
      )
      // Public Endless rooms follow the server's event schedule. Ranked and private rooms never do.
      const schedule = progression?.repo.activeArenaEvent
      if (modeId === 'endless' && !privateArena && schedule) {
        let reading = false
        const refresh = () => {
          if (reading) return
          reading = true
          schedule
            .call(progression!.repo)
            .then((event) => this.applySeason(event))
            .catch(() => {})
            .finally(() => (reading = false))
        }
        refresh()
        this.timers.push(every(seasonalRefreshMs, refresh))
      }
      this.timers.push(
        every(net.standingsMs, () => {
          const now = Date.now()
          for (const s of this.seats.values())
            if (s.admission?.expiresAt !== undefined && s.admission.expiresAt <= now)
              this.releaseAdmission(s)
          this.publishStandings()
        }),
      )
    }
    private applySeason(
      event: Awaited<ReturnType<NonNullable<ProgressRepository['activeArenaEvent']>>>,
    ) {
      if ((event?.id ?? null) === (this.season?.id ?? null)) return
      // The rotation changes from the next scheduled arena event. A running event keeps its kind.
      this.arena.worldEvents.setFeature(event?.arena ?? null)
      this.season = event
        ? { id: event.id, name: event.name, theme: event.theme, announcement: event.announcement }
        : null
      for (const s of this.seats.values()) if (s.ready) s.link?.send('season-event', this.season)
    }
    private syncMatch() {
      const match = this.match
      if (!match) return
      const lockRoster = !match.accepting || this.seats.size >= this.maxClients
      if (this.rosterLocked !== lockRoster) {
        this.rosterLocked = lockRoster
        if (this.rosterLocked) void this.lock()
        else void this.unlock()
      }
      if (mode.duel && match.phase === 'countdown' && this.preparedRound !== match.round) {
        const roster = match.state().seats.sort((a, b) => a.side - b.side)
        const owners = roster.map((s) => s.owner)
        if (owners.length === 2) {
          this.preparedRound = match.round
          this.arena.startDuelRound(
            [owners[0]!, owners[1]!],
            match.round,
            duelConfig.protectionSeconds,
          )
          this.bots.resetDuelOpponent()
          this.lastStandings = undefined
          for (const s of this.seats.values()) {
            s.inputs.length = 0
            s.held = s.signalAt = s.reactionAt = s.botCellsEaten = 0
            s.ack = s.received
            s.steering = idleInput.steering
            s.lastTick = s.earliestView = this.arena.tick
            s.view = new InterestView(s.reconnectMs / 1000)
            s.standingsRevision = -1
            s.lastSentTick = -1
            if (s.ready) this.sendFrame(s)
          }
          this.publishStandings()
        }
      }
      this.reportResult()
      let state: MatchState | undefined
      for (const seat of this.seats.values()) {
        if (!seat.ready || seat.matchRevision === match.revision || !this.writable(seat)) continue
        if (mode.duel && match.phase === 'active' && seat.view.baseline) this.sendFrame(seat)
        if (!state) {
          state = match.state()
          if (this.allocation) state.queueConfirmed = true
          if (state.phase === 'active' && !mode.survival) {
            const untilDeadline = Math.max(0, this.duelRoundEnds - performance.now())
            state.remainingTicks = Math.min(
              state.remainingTicks,
              Math.ceil((untilDeadline * simulationConfig.ticksPerSecond) / 1000),
            )
          }
        }
        seat.link?.send(
          'match-state',
          mode.survival && !seat.player.cells.size && state.phase === 'active'
            ? { ...state, spectatorRecap: match.spectatorRecap() }
            : state,
        )
        seat.matchRevision = match.revision
      }
    }
    private territoryStamp() {
      return this.territory ? JSON.stringify([this.territory.scores, this.territory.zones]) : ''
    }
    private sendTeamView(s: Seat, territory: string) {
      const side = this.arena.teams.get(s.player.id)
      if (!side || !s.ready || !this.match || !this.writable(s)) return
      const view: TeamView = {
        matchId: this.match.id,
        side,
        tick: this.arena.tick,
        allies: [],
        scores: this.territory?.scores ?? [],
        zones: this.territory?.zones ?? [],
        respawnTick:
          this.territory && s.player.diedAt !== null
            ? Math.max(
                nextTeamWave(s.player.diedAt),
                (Math.floor(this.arena.tick / ticksFor(teamRules.waveSeconds)) + 1) *
                  ticksFor(teamRules.waveSeconds),
              )
            : null,
        muted: [...s.muted],
        nextCallTick: s.signalAt,
      }
      for (const peer of this.seats.values()) {
        if (s === peer || !peer.player.cells.size || this.arena.teams.get(peer.player.id) !== side)
          continue
        const p = groupCenter(peer.player)
        view.allies.push({ owner: peer.player.id, x: Math.round(p.x), y: Math.round(p.y) })
      }
      const privateState = JSON.stringify([
        view.allies,
        view.muted,
        view.respawnTick,
        view.side,
        view.nextCallTick,
      ])
      if (s.sentTeam?.privateState === privateState && s.sentTeam.territory === territory) return
      const { zones, scores, ...own } = view
      const update: TeamUpdate =
        s.sentTeam?.territory === territory ? own : { ...own, zones, scores }
      s.link?.send('team-view', update)
      s.sentTeam = { privateState, territory }
    }
    private reportResult() {
      const result = this.match?.outcome
      if (result && !this.reportedResult) {
        this.reportedResult = true
        for (const seat of this.seats.values()) seat.view.baseline = true
        const teams = this.match?.ratingTeams()
        const accounts = teams ? ([teams[0][0], teams[1][0]] as const) : this.match?.ratingSeats()
        const placements = this.match?.survivalPlacements()
        if (placements && progression && this.allocation)
          progression.outbox.enqueue({
            kind: 'survival',
            id: result.matchId,
            season: this.allocation.season,
            endedAtMs: Date.now(),
            placements,
            playedTicks: result.playedTicks,
            resultReason: result.reason,
          })
        else if (accounts && progression && this.allocation)
          progression.outbox.enqueue({
            season: this.allocation.season,
            endedAtMs: Date.now(),
            playedTicks: result.playedTicks,
            resultReason: result.reason,
            ...(result.departure ? { departure: result.departure } : {}),
            kind: teams ? 'duo' : 'duel',
            ...(teams ? { teams } : {}),
            id: result.matchId,
            accounts,
            firstScore: result.winner === null ? 0.5 : result.winner === 1 ? 1 : 0,
          })
        else if (this.allocation && optionsRanked) {
          optionsRanked.deferVoid(this.allocation.id, result.reason, this.prestartWithdrawal)
        }
        const observe = options.onMatchResult
        if (observe)
          void Promise.resolve()
            .then(() => observe(result))
            .catch(() => {
              console.error('Match result observer failed for ' + result.matchId)
            })
      }
    }
    private enqueue(seat: Seat, inputs: InputFrame[]) {
      if (this.match && (this.match.phase !== 'active' || !seat.player.cells.size)) return
      for (const input of inputs) {
        if (input.seq <= seat.received) continue
        if (seat.inputs.length >= net.maxInputQueue) {
          // An ordered burst may contain old steering. Preserve action edges and the newest intent.
          const obsolete = seat.inputs.findIndex((i) => !hasInputAction(i))
          if (obsolete < 0) continue
          seat.inputs.splice(obsolete, 1)
        }
        if (input.view !== undefined) {
          if (input.view < seat.earliestView || input.view > seat.lastSentTick) delete input.view
          else seat.earliestView = input.view
        }
        seat.received = input.seq
        seat.inputs.push(input)
      }
    }
    private queuedBytes(s: Seat) {
      const socket = s.link?.ref
      return socket && 'bufferedAmount' in socket && typeof socket.bufferedAmount === 'number'
        ? socket.bufferedAmount
        : undefined
    }
    private writable(s: Seat) {
      if (!s.link) return false
      const queued = this.queuedBytes(s) ?? 0
      if (queued <= net.socketHighWaterBytes) {
        s.blockedSince = undefined
        return true
      }
      const now = performance.now()
      s.blockedSince ??= now
      if (queued > net.socketHardLimitBytes || now - s.blockedSince >= net.maxBlockedMs)
        s.link.leave(4001, 'Slow connection')
      return false
    }
    private sendFrame(seat: Seat, bodyRows?: BodyRowCache) {
      if (!this.writable(seat)) {
        seat.skipped++
        return
      }
      if (!seat.view.baseline && seat.lastSentTick === this.arena.tick) return
      seat.lastSentTick = this.arena.tick
      const frame = seat.view.frame(this.arena, seat.player, seat.ack)
      const now = performance.now()
      frame.sentAt = now
      if (seat.held) frame.heldTicks = seat.held
      if (this.measuredTiming && now - seat.lastTiming >= 1000) {
        const queued = this.queuedBytes(seat)
        frame.timing = {
          ...this.measuredTiming,
          ...(queued === undefined ? {} : { queuedBytes: queued }),
          skipped: seat.skipped,
          ...(seat.skipped > seat.lastReportedSkipped ? { congested: true } : {}),
        }
        seat.lastReportedSkipped = seat.skipped
        seat.lastTiming = now
      }
      if (frame.baseline && eventTools && this.privateRules?.frequency !== 'off')
        frame.eventTools = true
      if (frame.baseline) {
        seat.sentLooks.clear()
        if (mode.abilities) frame.packCurrency = mode.packCurrency
      }
      for (const id of seat.sentLooks.keys())
        if (!seat.view.visibleOwners.has(id)) seat.sentLooks.delete(id)
      for (const id of seat.view.visibleOwners) {
        const look = this.looks.get(id)
        if (look && look !== seat.sentLooks.get(id)) {
          if (Object.keys(look.equipped).length || look.clan || seat.sentLooks.has(id))
            (frame.appearances ??= []).push({ id, ...look })
          seat.sentLooks.set(id, look)
        }
      }
      // Only scouts receive other owners' cell mass limits, which their size does not reveal.
      if (seat.admission?.scout) {
        const sent = (seat.sentLimits ??= new Map())
        if (frame.baseline) {
          sent.clear()
          frame.scout = true
        }
        for (const id of sent.keys()) if (!seat.view.visibleOwners.has(id)) sent.delete(id)
        for (const id of seat.view.visibleOwners) {
          const limit = this.arena.players.get(id)?.cellMassLimit
          if (id === seat.player.id || limit === undefined || sent.get(id) === limit) continue
          ;(frame.limits ??= []).push([id, limit])
          sent.set(id, limit)
        }
      }
      if (progression && (frame.baseline || seat.sentProgress !== seat.progress)) {
        frame.progress = seat.progress
        seat.sentProgress = seat.progress
      }
      frame.botCellsEaten = seat.botCellsEaten
      if (frame.baseline && botDiagnostics) frame.botDiagnostics = true
      if (frame.baseline && this.privateRules) this.sendRoomInfo(seat)
      seat.link?.send('frame', encodeArenaFrame(frame, bodyRows, seat.delta))
    }
    private sendRoomInfo(s: Seat) {
      if (this.privateRules && s.link)
        s.link.send('room-info', {
          code: this.privateRules.code,
          name: this.privateRules.name,
          host: this.hostId === s.link.sessionId,
          ...(this.hostId === s.link.sessionId
            ? {
                members: [...this.seats.values()]
                  .filter((p) => p !== s)
                  .map((p) => ({ id: p.player.id, name: p.name, canBan: !!p.admission })),
              }
            : {}),
        })
    }
    private observe(cameraX: number, cameraY: number, follow: number) {
      const arena = this.arena,
        size = arena.size
      const player = arena.players.get(follow)
      const center =
        player?.cells.size && !isHidden(player, arena.tick) ? groupCenter(player) : null
      const clamp = (n: number) => (Number.isFinite(n) ? Math.min(size, Math.max(0, n)) : size / 2)
      const x = clamp(center?.x ?? cameraX),
        y = clamp(center?.y ?? cameraY)
      const cells: ObserverView['cells'] = [],
        field: ObserverView['field'] = []
      for (const e of arena.index.query(x - 850, y - 550, x + 850, y + 550)) {
        if (e.kind === 'cell') {
          const owner = arena.players.get(e.owner)
          if (cells.length < 240 && !isHidden(owner, arena.tick))
            cells.push({
              id: e.id,
              owner: e.owner,
              x: e.x,
              y: e.y,
              r: e.radius,
              species: owner?.species ?? null,
            })
        } else if (field.length < 160)
          field.push({ id: e.id, kind: e.kind, x: e.x, y: e.y, r: e.radius })
      }
      const roster = (this.lastStandings?.rows ?? [])
        .filter((r) => !isHidden(arena.players.get(r.id), arena.tick))
        .map((r) => ({ id: r.id, name: r.name, mass: r.mass }))
      return { name: this.privateRules!.name, size, tick: arena.tick, x, y, cells, field, roster }
    }
    private refreshHost() {
      const host = this.hostId && this.seats.get(this.hostId)
      if (host && host.ready) this.sendRoomInfo(host)
    }
    override onBeforeShutdown() {
      if (this.match) {
        this.closing = true
        this.match.interrupt()
        this.syncMatch()
      }
      super.onBeforeShutdown()
    }
    override onDispose() {
      for (const cancel of this.timers.splice(0)) cancel()
      for (const s of this.seats.values()) s.analytics?.end(this.arena, s.player)
      this.unsubscribe?.()
      lobby.remove(this.roomId)
      if (this.match) {
        this.closing = true
        this.match.dispose()
        this.reportResult()
        if (this.allocation && optionsRanked && !this.reportedResult)
          optionsRanked.deferVoid(this.allocation.id, 'empty-room')
        this.arena?.dispose()
        this.commands.clear()
        this.looks.clear()
        this.seats.clear()
        this.connectedTerritoryOwners.clear()
        this.territory = undefined
      }
    }
    private seat(client: Client) {
      const s = this.seats.get(client.sessionId)
      if (!s || s.link !== client) return
      const now = performance.now()
      s.tokens = Math.min(net.maxInputRate, s.tokens + ((now - s.refill) * net.maxInputRate) / 1000)
      s.refill = now
      if (s.tokens < 1) return
      s.tokens--
      return s
    }
    private score = (owner: number) => {
      const player = this.arena.players.get(owner)
      if (player)
        return {
          alive: player.cells.size > 0,
          mass: groupCenter(player).mass,
          defeated: player.opponentsDefeated,
        }
    }
    private step() {
      const start = performance.now()
      if (this.match) {
        if (this.match.underway && start >= this.duelMatchEnds) {
          this.match.interrupt()
          this.syncMatch()
        }
        const previous = this.match.phase
        this.match.advance()
        if (this.match.phase !== previous) {
          if (this.match.phase === 'active') {
            this.timingStart = start
            this.duelRoundEnds = start + mode.durationSeconds! * 1000
            if (mode.survival)
              this.duelMatchEnds =
                start + (mode.durationSeconds! + survivalRules.hostOverrunSeconds) * 1000
            if (mode.duel) {
              const regulation = mode.durationSeconds!
              if (this.match.round === 1) {
                const breaks =
                  (duelConfig.maxRounds - 1) *
                  (duelConfig.intermissionSeconds + matchTiming.countdownSeconds)
                this.duelMatchEnds =
                  start +
                  1000 *
                    (duelConfig.maxRounds * regulation + breaks + duelConfig.hostOverrunSeconds)
              }
            }
            if (mode.teamSize > 1)
              for (const m of this.match.state().seats) this.arena.teams.set(m.owner, m.side)
          }
          this.syncMatch()
        }
        if (this.match.phase === 'cleanup' && !this.closing) {
          this.closing = true
          void this.disconnect()
        }
        if (this.match.phase !== 'active') return
      }
      this.commands.clear()
      const matchTime = this.match ? Date.now() : 0
      for (const s of this.seats.values()) {
        if (
          this.match &&
          s.admission?.expiresAt !== undefined &&
          s.admission.expiresAt <= matchTime
        ) {
          this.releaseAdmission(s)
          if (this.match.finished) return
        }
        // Retire movement already simulated while waiting for the next ordered batch.
        let heldSteering = s.steering
        let head = s.inputs[0]
        const lateViews: number[] = []
        while (
          s.held > 0 &&
          head &&
          head.seq === s.ack + 1 &&
          creditsHeldInput(heldSteering, head, s.inputs[1])
        ) {
          heldSteering = head.steering
          if (head.view !== undefined) lateViews.push(head.view)
          s.ack = head.seq
          s.held--
          s.lastTick = this.arena.tick
          s.inputs.shift()
          head = s.inputs[0]
        }
        // Later held ticks continue the newest acknowledged intent, as the client replays them.
        // Otherwise a changed command credited against held ticks would never steer the cell.
        s.steering = heldSteering
        const input = s.inputs.shift()
        if (input) {
          s.held = 0
          s.ack = input.seq
          s.steering = input.steering
          s.lastTick = this.arena.tick
          this.commands.set(s.player.id, lateViews.length ? { ...input, lateViews } : input)
        } else if (s.link && this.arena.tick - s.lastTick < ticksFor(net.inputTimeoutSeconds)) {
          this.commands.set(s.player.id, {
            steering: s.steering,
            ...(lateViews.length ? { lateViews } : {}),
          })
          if (s.ack) s.held++
        }
      }
      if ((this.bots.target > 0 || mode.opponents === 'practice-ai') && this.seats.size) {
        const born = this.bots.control(
          [...this.seats.values()].map((s) => s.player),
          this.commands,
          !this.match,
        )
        if (born) this.spawnCue(born)
      }
      this.arena.step(this.commands)
      if (this.territory) {
        this.territory.step(this.arena, this.connectedTerritoryOwners)
        if (this.arena.tick % ticksFor(teamRules.waveSeconds) === 0) {
          for (const s of this.seats.values()) {
            const side = this.arena.teams.get(s.player.id)
            if (
              !side ||
              !s.ready ||
              s.player.diedAt === null ||
              nextTeamWave(s.player.diedAt) > this.arena.tick
            )
              continue
            const base = teamSpawn(this.arena.size, side, mode.maxPlayers / mode.teamSize, 0, 1)
            if (this.arena.respawn(s.player.id, base)) {
              this.protect(s)
              s.lastTick = this.arena.tick
              s.view.baseline = true
              this.spawnCue(s.player)
            }
          }
        }
      }
      if (this.match) {
        const revision = this.match.revision
        this.match.evaluate(
          this.score,
          !mode.survival && start >= this.duelRoundEnds,
          this.territory?.scores,
          this.arena.survivalDeaths,
        )
        if (mode.survival && this.match.phase === 'active' && revision !== this.match.revision)
          this.syncMatch()
        if (this.match.phase === 'round-complete') {
          for (const seat of this.seats.values()) seat.view.baseline = true
          this.syncMatch()
        }
      } else {
        this.hunts.advance(this.arena, this.seats.values())
        this.hunts.revenge(this.arena, this.seats.values())
      }
      for (const e of this.arena.events)
        if (
          e.kind === 'consume' &&
          e.victimOwner !== undefined &&
          this.bots.members.has(e.victimOwner)
        ) {
          for (const seat of this.seats.values())
            if (seat.player.id === e.owner) seat.botCellsEaten++
        }
      for (const s of this.seats.values()) {
        s.analytics?.observe(this.arena, s.player, (id) => this.bots.members.has(id))
        if (s.life && !s.life.finished) {
          if (s.ready)
            s.life.observe(this.arena, s.player, (id) => {
              if (this.bots.members.has(id)) return 'bot'
              for (const victim of this.seats.values()) {
                if (victim.player.id === id && victim.admission)
                  return victim.admission.account === s.admission?.account
                    ? 'same-account'
                    : victim.admission.account
              }
              return 'human'
            })
          if (
            s.missions &&
            s.life &&
            !s.life.finished &&
            this.arena.tick % simulationConfig.ticksPerSecond === 0
          ) {
            for (const name of s.missions.check(s.life.progress(s.player))) {
              if (this.writable(s)) s.link?.send('mission', { name })
              if (s.admission)
                progression?.repo.analytics?.record({
                  name: 'mission_completed',
                  account: s.admission.account,
                  detail: name,
                  key:
                    'mission_completed/' +
                    s.admission.account +
                    '/' +
                    name +
                    '/' +
                    new Date().toISOString().slice(0, 10),
                })
            }
            if (s.missions.empty) delete s.missions
          }
          if (s.player.diedAt !== null) this.finishLife(s)
        }
        if (s.ready) {
          s.view.collect(this.arena, s.player, this.arena.events, s.ack)
          const failure = this.arena.actionFailures.get(s.player.id)
          if (failure && this.writable(s)) s.link?.send('notice', failure)
        }
      }
      const duration = performance.now() - start
      this.timingTicks++
      this.timingMs += duration
      const elapsed = performance.now() - this.timingStart
      if (elapsed >= 1000) {
        this.measuredTiming = {
          tickHz: (1000 * this.timingTicks) / elapsed,
          tickMs: this.timingMs / this.timingTicks,
        }
        this.timingStart += elapsed
        this.timingTicks = 0
        this.timingMs = 0
      }
      ops?.ticks.record(duration)
      options.onTick?.(duration, this.arena)
    }
    private beginLife(s: Seat) {
      if (!s.admission || (mode.rewards !== 'public-life' && mode.rewards !== 'private-history'))
        return
      s.life = new ArenaLife(
        s.admission.account,
        this.eventCredits,
        (role) => {
          if (this.writable(s))
            s.link?.send(
              'notice',
              role === 'revenge'
                ? 'Revenge recorded'
                : role === 'bounty-survive'
                  ? 'Bounty survived'
                  : 'Bounty target defeated',
            )
        },
        mode.rewards === 'private-history' ? 'private' : 'public',
        progression?.repo.clock,
      )
      s.progress = mode.rewards === 'private-history' ? 'practice' : 'tracking'
      delete s.missions
      const life = s.life,
        baseline =
          mode.rewards === 'public-life'
            ? progression?.repo.missionBaseline?.(s.admission.account)
            : undefined
      // One read per life. A failed read only loses the notices.
      void baseline
        ?.then((list) => {
          if (s.life === life && !life.finished && list.length) s.missions = new MissionWatch(list)
        })
        .catch(() => {})
    }
    private finishLife(s: Seat) {
      const life = s.life,
        receipt = life?.finish(s.player)
      if (!receipt || !progression) return
      if (mode.rewards === 'public-life') s.progress = 'pending'
      progression.outbox.enqueue(receipt, () => {
        if (s.life === life && mode.rewards === 'public-life') s.progress = 'saved'
      })
    }
    private releaseAdmission(s: Seat) {
      this.finishLife(s)
      s.analytics?.end(this.arena, s.player)
      delete s.analytics
      if (this.allocation && this.match?.underway) {
        this.match.leave(s.player.id)
        this.syncMatch()
      } else {
        if (this.allocation && !this.match?.finished) this.prestartWithdrawal = s.admission?.account
        this.match?.revokeIdentity(s.player.id)
      }
      delete s.admission
      delete s.life
      s.progress = mode.rewards !== 'public-life' ? 'practice' : 'unavailable'
      this.looks.set(s.player.id, { equipped: {} })
      if (this.allocation || this.privateRules?.group || this.banned.size) {
        s.expelled = true
        s.link?.leave(4003)
      }
    }
    private spawnCenter() {
      for (const s of this.seats.values()) if (s.player.cells.size) return groupCenter(s.player)
      return { x: this.arena.size / 2, y: this.arena.size / 2 }
    }
    private protect(s: Seat) {
      shieldSpawn(
        this.arena,
        s.player,
        mode.duel
          ? duelConfig.protectionSeconds
          : (this.privateRules?.protectionSeconds ??
              options.protectionSeconds ??
              net.protectionSeconds),
      )
      s.inputs.length = 0
      s.steering = idleInput.steering
      s.held = 0
      s.ack = s.received
      s.earliestView = this.arena.tick
    }
    private spawnCue(player: Player) {
      const [cell] = player.cells
      if (!cell) return
      const cue = {
        kind: 'spawn' as const,
        owner: player.id,
        cellId: cell.id,
        x: cell.x,
        y: cell.y,
        fromX: cell.x,
        fromY: cell.y,
        radius: cell.radius,
      }
      for (const peer of this.seats.values()) peer.view.collect(this.arena, peer.player, [cue])
    }
    override async onJoin(
      client: Client,
      join: { nickname?: string; ticket?: string; credential?: string; grant?: string },
    ) {
      const admission = join.credential ? await progression?.repo.admit(join.credential) : undefined
      if (join.credential && !admission) {
        refused('guest_ticket')
        throw new Error('Invalid guest credential.')
      }
      if (
        this.privateRules?.group &&
        (!admission || !(await lobby.partyEligible?.(this.privateRules.group, admission.account)))
      )
        throw new Error('Party admission unavailable.')
      const grant = privateArena
        ? lobby.admit(join.ticket, this.roomId, admission?.account)
        : undefined
      if (privateArena && this.banned.size && (!admission || this.banned.has(admission.account)))
        throw new Error('Room admission unavailable.')
      if (privateArena && !grant) throw new Error('Invalid or expired room admission.')
      if (this.closing || (this.match && !this.match.accepting))
        throw new Error('Match entry has closed.')
      const rank =
        this.allocation && optionsRanked
          ? await optionsRanked.enter(this.allocation, this.roomId, join.grant, admission)
          : undefined
      const side = mode.teamSize > 1 ? (rank?.side ?? this.match!.nextSide()) : undefined
      const spawnSector = mode.survival
        ? survivalSeatSector(
            this.arena,
            new Set([...this.seats.values()].map((seat) => seat.spawnSector)),
          )
        : undefined
      if (mode.survival && spawnSector === undefined)
        throw new Error('Survival has no free sector.')
      const point =
        spawnSector !== undefined
          ? survivalSpawn(this.arena.size, spawnSector, mode.maxPlayers)
          : side
            ? this.arena.findSpawn(
                teamSpawn(
                  this.arena.size,
                  side,
                  mode.maxPlayers / mode.teamSize,
                  this.match!.sideSize(side),
                  mode.teamSize,
                ),
                net.nearSpawnRange,
              )
            : mode.duel
              ? duelSpawn(this.arena.size, this.seats.size > 0)
              : this.arena.findSpawn(
                  this.match ? undefined : this.spawnCenter(),
                  net.nearSpawnRange,
                )
      if (!point) throw new Error('Arena has no clear spawn location.')
      // Endless arenas grant the account's level and priority boost; other modes ignore it.
      const life = admission ? await this.lifeBoost(admission.account) : { uses: [] }
      const player = this.arena.addBoostedPlayer(
        point,
        growthBoost(admission?.growth?.level ?? 1, admission?.growth?.priority ?? 0),
        life.boost,
      )
      const s: Seat = {
        ...(spawnSector !== undefined ? { spawnSector } : {}),
        ...(admission ? { admission } : {}),
        sentLooks: new Map(),
        progress: mode.rewards !== 'public-life' ? 'practice' : 'unavailable',
        player,
        name: rank ? (rank.name ?? 'Duelist ' + player.id) : guestName(join.nickname, player.id),
        link: client,
        signalAt: 0,
        reactionAt: 0,
        muted: new Set(),
        ready: false,
        debug: false,
        botCellsEaten: 0,
        reconnectMs: grace * 1000,
        view: new InterestView(grace),
        inputs: [],
        received: 0,
        ack: 0,
        lastTick: this.arena.tick,
        held: 0,
        delta: new FrameDelta(),
        lastTiming: -Infinity,
        skipped: 0,
        lastReportedSkipped: 0,
        blockedSince: undefined,
        standingsRevision: -1,
        lastSentTick: -1,
        earliestView: this.arena.tick,
        steering: idleInput.steering,
        tokens: net.maxInputRate,
        refill: performance.now(),
      }
      if (
        this.match &&
        !this.match.admit(
          player.id,
          s.name,
          admission?.account,
          !!rank,
          rank?.rating ?? null,
          false,
          rank?.tier,
          side,
        )
      ) {
        this.arena.removePlayer(player.id)
        throw new Error('Match seat unavailable.')
      }
      if (side) this.arena.teams.set(player.id, side)
      if (grant?.host) this.hostId = client.sessionId
      this.seats.set(client.sessionId, s)
      if (mode.opponents === 'practice-ai' && this.match && !this.bots.members.size) {
        const opponent = this.bots.addDuelOpponent()
        this.match.admit(opponent.id, 'Practice AI', undefined, false, null, true)
        this.match.connected(opponent.id, true)
      }
      if (privateArena) this.refreshHost()
      if (ops) ops.counts.joins++
      if (admission) this.looks.set(player.id, lookOf(admission.appearance, admission.clan))
      const collector = progression?.repo.analytics
      if (admission && collector)
        s.analytics = new SeatAnalytics(collector, admission.account, modeId, this.arena)
      this.beginLife(s)
      this.protect(s)
      this.spawnCue(s.player)
    }
    /** Spends the account's armed one-time boosts for an Endless life that is about to begin. */
    private async lifeBoost(
      account: string,
    ): Promise<{ boost?: LifeBoost; uses: readonly string[] }> {
      if (!mode.growthBoosts || !progression?.repo.useLifeBoosts) return { uses: [] }
      try {
        const { used, uses, ...boost } = await progression.repo.useLifeBoosts(account)
        return used.length ? { boost, uses } : { uses: [] }
      } catch {
        // Nothing was charged; the life starts without its boost.
        return { uses: [] }
      }
    }
    private publishStandings() {
      const seats = [...this.seats.values()]
      const bounty = this.hunts.publicState(this.arena)
      const standings: RoomStandings = {
        ...(bounty ? { bounty } : {}),
        connected: seats.filter((s) => s.link).length,
        bots: this.bots.living,
        rows: seats
          .filter((s) => s.player.cells.size)
          .map((s) => ({
            id: s.player.id,
            name: s.name,
            mass: rankingMass(groupCenter(s.player).mass),
          }))
          .concat(this.bots.rankings())
          .sort((a, b) => b.mass - a.mass || a.id - b.id),
      }
      const old = this.lastStandings
      if (
        !old ||
        old.connected !== standings.connected ||
        old.bots !== standings.bots ||
        old.bounty?.owner !== bounty?.owner ||
        old.bounty?.until !== bounty?.until ||
        old.bounty?.x !== bounty?.x ||
        old.bounty?.y !== bounty?.y ||
        old.rows.length !== standings.rows.length ||
        standings.rows.some((r, i) => {
          const p = old.rows[i]!
          return p.id !== r.id || p.mass !== r.mass || p.name !== r.name || p.bot !== r.bot
        })
      ) {
        this.lastStandings = standings
        this.standingsRevision++
      }
      for (const seat of seats)
        if (seat.ready && (!this.match || seat.player.cells.size > 0) && this.writable(seat)) {
          if (seat.standingsRevision !== this.standingsRevision) {
            seat.link?.send(
              'standings',
              mode.survival
                ? { ...standings, rows: standings.rows.filter((row) => row.id === seat.player.id) }
                : mode.teamSize > 1
                  ? {
                      ...standings,
                      rows: standings.rows.filter((row) =>
                        this.arena.teammates(seat.player.id, row.id),
                      ),
                    }
                  : standings,
            )
            seat.standingsRevision = this.standingsRevision
          }
          if (seat.debug)
            seat.link?.send('bot-debug', this.bots.observations(seat.view.visibleOwners))
        }
    }
    override async onLeave(client: Client, consented: boolean) {
      const s = this.seats.get(client.sessionId)
      if (!s || s.link !== client) return
      const firstEvent = this.arena.events.length
      if ((!mode.duel && !mode.survival && mode.teamSize === 1) || consented)
        this.arena.cancelAbility(s.player)
      const effects = this.arena.events.slice(firstEvent)
      for (const peer of this.seats.values())
        if (peer !== s && peer.ready) peer.view.collect(this.arena, peer.player, effects)
      this.hunts.depart(s.player.id, this.arena.tick)
      s.held = 0
      s.link = null
      if (this.territory) this.connectedTerritoryOwners.delete(s.player.id)
      s.ready = false
      s.debug = false
      s.steering = idleInput.steering
      s.inputs.length = 0
      this.match?.connected(s.player.id, false)
      this.syncMatch()
      if (!consented && !s.expelled && !this.closing && s.reconnectMs > 0) {
        const budgeted =
          (!!mode.duel || !!mode.survival || mode.teamSize > 1) && this.match?.underway
        const interrupted = performance.now()
        if (ops) ops.counts.reconnectWindows++
        try {
          const next = await this.allowReconnection(client, s.reconnectMs / 1000)
          if (budgeted)
            s.reconnectMs = Math.max(0, s.reconnectMs - (performance.now() - interrupted))
          if (
            !s.reconnectMs ||
            this.closing ||
            s.expelled ||
            (s.admission && this.banned.has(s.admission.account))
          ) {
            next.leave(4003)
            throw new Error('Room admission unavailable.')
          }
          if (ops) ops.counts.reconnected++
          s.link = next
          delete s.matchRevision
          delete s.sentTeam
          s.earliestView = this.arena.tick
          s.view = new InterestView(s.reconnectMs / 1000)
          s.ack = s.received
          s.tokens = net.maxInputRate
          return
        } catch {
          if (ops) ops.counts.expired++
        }
      }
      if (this.match && !this.closing) {
        for (const member of this.seats.values()) {
          if (
            !this.allocation &&
            member.admission?.expiresAt !== undefined &&
            member.admission.expiresAt <= Date.now()
          )
            this.match.revokeIdentity(member.player.id)
        }
        if (!this.match.underway) this.preparedRound = 0
        if (this.allocation && !this.match.underway && !this.match.finished) {
          this.prestartWithdrawal ??= s.admission?.account
          this.match.cancelBeforeStart()
        } else this.match.leave(s.player.id, consented ? 'left' : 'grace-expired')
      }
      this.finishLife(s)
      s.analytics?.end(this.arena, s.player)
      this.looks.delete(s.player.id)
      this.arena.removePlayer(s.player.id)
      this.seats.delete(client.sessionId)
      this.syncMatch()
      if (privateArena) this.refreshHost()
      if (this.hostId === client.sessionId) {
        this.hostId = this.seats.keys().next().value
        for (const peer of this.seats.values()) if (peer.ready) this.sendRoomInfo(peer)
      }
      this.publishStandings()
    }
  }
}
