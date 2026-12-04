import {
  duelConfig,
  teamRules,
  survivalRules,
  gameModes,
  matchTiming,
  type CompetitiveMode,
  type GameModeRules,
} from '@mutant-io/game-config'
import {
  MATCH_PROTOCOL,
  type MatchPhase,
  type MatchResult,
  type MatchSeat,
  type RoundResult,
  type MatchState,
} from '@mutant-io/shared'
import { rankingMass, ticksFor } from '@mutant-io/simulation'

const duelMass = (mass: number) => Number(mass.toFixed(duelConfig.massPrecision))

interface Member extends MatchSeat {
  eliminatedTick?: number
  place?: number
  exit?: 'absorbed' | 'zone' | 'left' | 'grace-expired'
  identity?: string
  rated: boolean
  priorDefeated: number
  forfeited: boolean
  departed: boolean
  alive: boolean
  mass: number
  defeated: number
}
export type MatchScore = { alive: boolean; mass: number; defeated: number }
type Timing = { [K in keyof typeof matchTiming]: number }

/** Owned by one room. advance is called once per fixed host step, including while gameplay is paused. */
export class MatchLifecycle {
  phase: MatchPhase = 'waiting'
  revision = 0
  private clock = 0
  private deadline: number
  private readonly assemblyDeadline: number
  private started = 0
  private playedTicks = 0
  private roundTicks = 0
  private readonly rounds: RoundResult[] = []
  round = 1
  private forfeitingSides = new Set<number>()
  private members = new Map<number, Member>()
  private teamScores?: { side: number; points: number }[]
  private result?: MatchResult
  constructor(
    readonly id: string,
    readonly mode: CompetitiveMode,
    readonly rules: GameModeRules = gameModes[mode],
    private readonly timing: Timing = matchTiming,
  ) {
    if (rules.victory === 'continuous' || rules.durationSeconds === null)
      throw new Error('A finite match requires a victory condition and duration.')
    this.deadline = this.assemblyDeadline = ticksFor(timing.assemblySeconds)
  }
  get accepting() {
    return this.phase === 'waiting' || this.phase === 'ready'
  }
  get underway() {
    return this.started > 0 && !this.finished
  }
  get finished() {
    return !!this.result
  }
  get outcome() {
    return this.result
  }
  cancelBeforeStart() {
    if (!this.started && !this.result) this.complete('abandoned', null)
  }
  interrupt() {
    if (!this.result && this.revision > 0) this.complete('server-failure', null)
  }
  ratingSeats() {
    if (!this.result?.ratingEligible || this.mode !== 'ranked-duel') return
    const players = [...this.members.values()].sort((a, b) => a.side - b.side)
    if (players.length === 2 && players[0]?.identity && players[1]?.identity)
      return [players[0].identity, players[1].identity] as const
  }
  survivalPlacements() {
    if (!this.result?.ratingEligible || !this.rules.survival) return
    return [...this.members.values()].map((m) => ({
      account: m.identity!,
      place: m.place!,
      forfeited: m.forfeited,
    }))
  }
  spectatorRecap() {
    const until = this.playedTicks - ticksFor(survivalRules.recapDelaySeconds)
    return [...this.members.values()]
      .filter((m) => m.eliminatedTick !== undefined && m.eliminatedTick <= until)
      .map((m) => ({ name: m.name, tick: m.eliminatedTick!, place: m.place! }))
      .sort((a, b) => b.tick - a.tick)
  }
  ratingTeams() {
    if (!this.result?.ratingEligible || this.mode !== 'duo-battle') return
    const team = (side: number) =>
      [...this.members.values()].filter((m) => m.side === side).map((m) => m.identity)
    const [a, b] = team(1),
      [c, d] = team(2)
    if (a && b && c && d)
      return [
        [a, b],
        [c, d],
      ] as const
  }
  nextSide() {
    const count = this.rules.maxPlayers / this.rules.teamSize
    const sizes = Array.from({ length: count }, (_, i) => this.sideSize(i + 1))
    return sizes.indexOf(Math.min(...sizes)) + 1
  }
  sideSize(side: number) {
    return [...this.members.values()].filter((m) => m.side === side).length
  }
  dispose() {
    // A previously admitted roster can be empty when its last waiting seat leaves.
    if (!this.result && this.revision > 0)
      this.complete(this.started ? 'server-failure' : 'abandoned', null)
    this.members.clear()
    this.forfeitingSides.clear()
    if (this.phase !== 'cleanup') this.enter('cleanup', this.clock)
  }
  private enter(phase: MatchPhase, deadline: number) {
    this.phase = phase
    this.deadline = deadline
    this.revision++
  }
  admit(
    owner: number,
    name: string,
    identity?: string,
    rated = false,
    rating: number | null = null,
    bot = false,
    tier?: string,
    assignedSide?: number,
  ) {
    if (!this.accepting || this.members.size >= this.rules.maxPlayers || this.members.has(owner))
      return false
    if (identity && [...this.members.values()].some((m) => m.identity === identity)) return false
    const side = this.rules.teamSize > 1 ? (assignedSide ?? this.nextSide()) : 0
    if (
      this.rules.teamSize > 1 &&
      (!Number.isInteger(side) ||
        side < 1 ||
        side > this.rules.maxPlayers / this.rules.teamSize ||
        this.sideSize(side) >= this.rules.teamSize)
    )
      return false
    this.members.set(owner, {
      owner,
      name,
      rated,
      rating,
      ...(tier ? { tier } : {}),
      bot,
      wins: 0,
      side,
      ready: false,
      connected: false,
      alive: true,
      forfeited: false,
      departed: false,
      mass: this.rules.startingMass,
      defeated: 0,
      priorDefeated: 0,
      ...(identity ? { identity } : {}),
    })
    this.revision++
    this.assemble()
    return true
  }
  connected(owner: number, connected: boolean) {
    const m = this.members.get(owner)
    if (!m || m.connected === connected || this.finished) return
    m.connected = connected
    if (!connected) m.ready = false
    this.revision++
    this.assemble()
  }
  confirm(owner: number, ready: boolean) {
    const m = this.members.get(owner)
    if (
      this.started ||
      !m?.connected ||
      (this.phase !== 'ready' && !(this.phase === 'countdown' && !ready)) ||
      m.ready === ready
    )
      return
    if (this.phase === 'countdown') this.enter('ready', this.assemblyDeadline)
    m.ready = ready
    this.revision++
    this.assemble()
  }
  private assemble() {
    if (this.started || (!this.accepting && this.phase !== 'countdown')) return
    const seats = [...this.members.values()]
    const assembled =
      seats.length >= this.rules.minPlayers &&
      seats.length % this.rules.teamSize === 0 &&
      seats.every((s) => s.connected)
    if (!assembled) {
      if (this.phase !== 'waiting') {
        for (const m of seats) m.ready = m.bot
        this.enter('waiting', this.assemblyDeadline)
      }
      return
    }
    if (this.phase === 'waiting') this.enter('ready', this.assemblyDeadline)
    if (this.phase === 'ready' && seats.every((s) => s.ready)) {
      const sides = seats.length / this.rules.teamSize
      if (this.rules.teamSize === 1)
        seats
          .sort((a, b) => a.owner - b.owner)
          .forEach((s, i) => {
            s.side = 1 + (i % sides)
          })
      this.enter('countdown', this.clock + ticksFor(this.timing.countdownSeconds))
    }
  }
  revokeIdentity(owner: number) {
    const m = this.members.get(owner)
    if (m?.rated && !this.finished) {
      m.rated = false
      this.revision++
    }
  }
  leave(owner: number, departure: 'left' | 'grace-expired' = 'left') {
    const m = this.members.get(owner)
    if (!m || this.finished) return
    if (this.rules.duel && this.underway) {
      m.connected = m.alive = false
      m.forfeited = true
      const other = [...this.members.values()].find((s) => s.owner !== owner)
      this.complete('forfeit', other?.side ?? null, departure)
      return
    }
    if (this.phase === 'active') {
      if (this.rules.survival && m.alive && m.place === undefined) m.exit = departure
      if (m.alive) this.forfeitingSides.add(m.side)
      m.forfeited ||= m.alive || this.rules.respawn === 'team-wave'
      m.alive = m.connected = false
      m.mass = 0
      m.departed = true
      if (this.rules.teamSize > 1 && [...this.members.values()].every((s) => s.departed)) {
        this.complete('abandoned', null, departure)
        return
      }
    } else {
      this.members.delete(owner)
      if (this.phase === 'countdown') {
        for (const s of this.members.values()) s.ready = s.bot
        this.enter('waiting', this.assemblyDeadline)
      }
      this.assemble()
    }
    this.revision++
  }
  advance() {
    this.clock++
    if (!this.started && !this.result && this.rules.duel && this.clock >= this.assemblyDeadline) {
      this.complete('abandoned', null)
      return
    }
    if (this.clock < this.deadline) return
    switch (this.phase) {
      case 'waiting':
      case 'ready':
        this.complete('abandoned', null)
        break
      case 'countdown':
        this.started ||= this.clock
        this.roundTicks = 0
        this.enter('active', this.clock + ticksFor(this.rules.durationSeconds!) - 1)
        break
      case 'round-complete':
        if (!this.finished) {
          this.round++
          for (const m of this.members.values()) {
            m.alive = true
            m.mass = this.rules.startingMass
            m.priorDefeated += m.defeated
            m.defeated = 0
          }
          this.enter('countdown', this.clock + ticksFor(this.timing.countdownSeconds))
          break
        }
        this.enter('match-complete', this.clock + ticksFor(this.timing.matchCompleteSeconds))
        break
      case 'match-complete':
        this.enter('results', this.clock + ticksFor(this.timing.resultsSeconds))
        break
      case 'results':
        this.enter('cleanup', this.clock)
        break
    }
  }
  /** Called after a full simulation step. Never decide midway through simultaneous contacts. */
  evaluate(
    read: (owner: number) => MatchScore | undefined,
    regulationExpired = false,
    territory?: readonly { side: number; points: number }[],
    stormVictims?: ReadonlySet<number>,
  ) {
    if (this.phase !== 'active') return
    this.playedTicks++
    this.roundTicks++
    const sides = new Map<number, number>()
    for (const m of this.members.values()) {
      const s = read(m.owner)
      if (s && !m.forfeited) Object.assign(m, s)
      if (m.alive && !m.forfeited) sides.set(m.side, (sides.get(m.side) ?? 0) + m.mass)
    }
    if (this.rules.survival) {
      const members = [...this.members.values()]
      const remaining = sides.size
      for (const m of members) {
        if (!m.alive && m.place === undefined) {
          m.eliminatedTick = this.playedTicks
          m.place = remaining + 1
          m.exit ??= stormVictims?.has(m.owner) ? 'zone' : 'absorbed'
          this.revision++
        }
        if (m.eliminatedTick === this.playedTicks - ticksFor(survivalRules.recapDelaySeconds))
          this.revision++
      }
      if (remaining > 1 && (this.clock >= this.deadline || regulationExpired)) {
        this.complete('server-failure', null)
        return
      }
      if (remaining <= 1) {
        for (const m of members) if (m.alive) m.place = 1
        const winner = remaining === 1 ? sides.keys().next().value! : null
        const allLeft = !remaining && members.every((m) => m.forfeited)
        const reason = allLeft
          ? 'abandoned'
          : this.forfeitingSides.size && remaining === 1
            ? 'forfeit'
            : 'elimination'
        this.complete(reason, winner)
      }
      this.forfeitingSides.clear()
      return
    }
    if (this.rules.victory === 'territory-score') {
      if (!territory) return
      const available = new Set(
        [...this.members.values()].filter((m) => !m.forfeited).map((m) => m.side),
      )
      const ranked = territory
        .filter((s) => available.has(s.side))
        .sort((a, b) => b.points - a.points)
      const limit = this.rules.territoryTarget ?? teamRules.scoreLimit
      if (
        ranked.length <= 1 ||
        ranked[0]!.points >= limit ||
        this.clock >= this.deadline ||
        regulationExpired
      ) {
        this.teamScores = territory.map((s) => ({ ...s }))
        const winner = ranked[0] && ranked[0].points !== ranked[1]?.points ? ranked[0].side : null
        this.complete(
          !ranked.length
            ? 'abandoned'
            : ranked.length === 1
              ? 'forfeit'
              : ranked[0]!.points >= limit
                ? 'score-limit'
                : 'time-limit',
          winner,
        )
      }
      return
    }
    if (sides.size <= 1) {
      const winner = sides.keys().next().value ?? null
      const reason =
        winner === null && [...this.members.values()].every((m) => m.forfeited)
          ? 'abandoned'
          : [...this.forfeitingSides].some((side) => side !== winner)
            ? 'forfeit'
            : 'elimination'
      if (reason === 'elimination') this.roundEnd(reason, winner, sides)
      else this.complete(reason, winner)
    } else if (this.clock >= this.deadline || regulationExpired) {
      const ranked = [...sides]
        .map(([side, mass]) => ({
          side,
          mass: this.rules.duel || this.rules.teamSize > 1 ? duelMass(mass) : rankingMass(mass),
        }))
        .sort((a, b) => b.mass - a.mass)
      this.roundEnd(
        'time-limit',
        ranked[0]!.mass === ranked[1]!.mass ? null : ranked[0]!.side,
        sides,
      )
    }
    this.forfeitingSides.clear()
  }
  private roundEnd(
    reason: RoundResult['reason'],
    winner: number | null,
    sides: Map<number, number>,
  ) {
    const members = [...this.members.values()]
    const scores = [...new Set(members.map((m) => m.side))]
      .sort((a, b) => a - b)
      .map((side) => Object.freeze({ side, mass: duelMass(sides.get(side) ?? 0) }))
    this.rounds.push(
      Object.freeze({
        round: this.round,
        playedTicks: this.roundTicks,
        reason,
        winner,
        scores: Object.freeze(scores),
      }),
    )
    for (const m of members) if (m.side === winner) m.wins++
    if (!this.rules.duel || members.some((m) => m.wins >= duelConfig.winsRequired)) {
      this.complete(reason, winner)
    } else if (this.round === duelConfig.maxRounds) {
      const [first, second] = members.sort((a, b) => b.wins - a.wins)
      this.complete(reason, first!.wins === second!.wins ? null : first!.side)
    } else {
      this.enter('round-complete', this.clock + ticksFor(duelConfig.intermissionSeconds))
    }
  }
  private complete(
    reason: MatchResult['reason'],
    winner: number | null,
    departure?: MatchResult['departure'],
  ) {
    const members = [...this.members.values()]
    this.result = Object.freeze({
      matchId: this.id,
      mode: this.mode,
      reason,
      winner,
      playedTicks: this.playedTicks,
      ...(this.teamScores ? { teamScores: this.teamScores } : {}),
      rounds: Object.freeze([...this.rounds]),
      ...(departure ? { departure } : {}),
      ratingEligible:
        this.rules.ranked &&
        reason !== 'abandoned' &&
        reason !== 'server-failure' &&
        members.length >= this.rules.minPlayers &&
        members.every((m) => !!m.identity && m.rated && !m.bot),
      standings: Object.freeze(
        members
          .map(
            ({
              owner,
              name,
              side,
              mass,
              defeated,
              priorDefeated,
              forfeited,
              wins,
              place,
              eliminatedTick,
              exit,
            }) =>
              Object.freeze({
                owner,
                name,
                side,
                ...(place !== undefined ? { place } : {}),
                ...(eliminatedTick !== undefined ? { eliminatedTick } : {}),
                ...(exit ? { exit } : {}),
                mass: rankingMass(mass),
                defeated: priorDefeated + defeated,
                forfeited,
                wins,
              }),
          )
          .sort((a, b) => {
            if (this.rules.survival)
              return (a.place ?? Infinity) - (b.place ?? Infinity) || a.owner - b.owner
            if (this.rules.duel) {
              const winnerFirst = Number(b.side === winner) - Number(a.side === winner)
              return winnerFirst || b.wins - a.wins || a.owner - b.owner
            }
            return b.mass - a.mass || a.owner - b.owner
          }),
      ),
    })
    this.enter('round-complete', this.clock + ticksFor(this.timing.roundCompleteSeconds))
  }
  state(): MatchState {
    return {
      v: MATCH_PROTOCOL,
      matchId: this.id,
      mode: this.mode,
      phase: this.phase,
      revision: this.revision,
      remainingTicks: Math.max(0, this.deadline - this.clock),
      round: this.round,
      requiredPlayers: this.rules.minPlayers,
      ...(this.rules.territoryTarget ? { territoryTarget: this.rules.territoryTarget } : {}),
      ...(this.rules.survival
        ? {
            survival: {
              schedule: this.rules.survival,
              remaining: [...this.members.values()].filter((m) => m.alive && !m.forfeited).length,
            },
          }
        : {}),
      maxRounds: this.rules.duel ? duelConfig.maxRounds : 1,
      rated:
        this.rules.ranked &&
        this.members.size >= this.rules.minPlayers &&
        [...this.members.values()].every((m) => m.rated && m.identity && !m.bot),
      rounds: [...this.rounds],
      seats: [...this.members.values()].map(
        ({ owner, name, side, ready, connected, wins, rating, bot, tier }) => ({
          ...(tier ? { tier } : {}),
          wins,
          rating,
          bot,
          owner,
          name,
          side,
          ready,
          connected,
        }),
      ),
      ...(this.result ? { result: this.result } : {}),
    }
  }
}
