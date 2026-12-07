import { randomBytes, randomUUID, createHmac, timingSafeEqual } from 'node:crypto'
import { matchMaker } from '@colyseus/core'
import type { Sql, TransactionSql } from 'postgres'
import type { AnalyticsCollector } from '../analytics/collector.js'
import {
  survivalMode,
  type GameModeRules,
  duelConfig,
  gameModes,
  matchTiming,
  ratingTier,
} from '@mutant-io/game-config'
import {
  RANKED_DUEL_ROOM,
  RANKED_DUO_ROOM,
  RANKED_SURVIVAL_ROOM,
  type QueueMode,
  type QueueView,
} from '@mutant-io/shared'
import { AccountError, type Admission } from '../progression/contracts.js'
import type { SeasonalRatings } from './ratings.js'
import { eligibility, unavailable, uuid } from './ratings.js'
import { findSurvival, validateSurvival } from './survival.js'
import { findDuo, partyPartner, validateDuo, lockCompetitiveQueue } from './duo.js'
const ms = (v: Date | string) => new Date(v).getTime()
type Database = Sql | TransactionSql
const conflicts = (
  db: Database,
  a: string,
  b: string,
) => db`select 1 from relations where a=least(${a}::uuid,${b}::uuid) and b=greatest(${a}::uuid,${b}::uuid) and accepted
  union all select 1 from blocks where (actor=${a} and target=${b}) or (actor=${b} and target=${a}) limit 1`
export interface RankedAllocation {
  mode?: QueueMode
  id: string
  season: string
}
export class RankedQueue {
  private readonly host = randomUUID()
  private readonly key = randomBytes(32)
  private creations = new Map<string, RankedAllocation>()
  private probes = new Map<string, { account: string; binding: string; sent: number }>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private busy: Promise<void> | undefined
  private stopped = false
  private shutdown?: Promise<void>
  private pendingVoids = new Set<Promise<unknown>>()
  private duoPass = 0
  private preferDuo = true
  private preferSurvival = true
  readonly region: string
  /** Product analytics. Events are recorded after their transaction commits. */
  analytics?: AnalyticsCollector
  constructor(
    readonly ratings: SeasonalRatings,
    region: string | null,
    private occupied: (account: string) => boolean,
    private allocate: (creation: string, mode: QueueMode) => Promise<string> = async (
      creation,
      mode,
    ) =>
      (
        await matchMaker.createRoom(
          mode === 'ranked-survival'
            ? RANKED_SURVIVAL_ROOM
            : mode === 'duo-battle'
              ? RANKED_DUO_ROOM
              : RANKED_DUEL_ROOM,
          {
            creation,
          },
        )
      ).roomId,
    private openRooms: () => number = () => Infinity,
    readonly modes: readonly QueueMode[] = ['ranked-duel'],
    private readonly survival: GameModeRules = survivalMode(),
  ) {
    this.region = region ?? 'local'
  }
  get sql() {
    return this.ratings.sql
  }
  get rules() {
    return this.ratings.settings
  }
  private async serial<T>(fn: (tx: TransactionSql) => Promise<T>): Promise<T> {
    return (await this.sql.begin(async (tx) => {
      await lockCompetitiveQueue(tx)
      return fn(tx)
    })) as T
  }
  probe(account: string, binding: string) {
    const now = performance.now()
    for (const [id, p] of this.probes)
      if (now - p.sent > this.rules.probeSeconds * 1000 || p.account === account)
        this.probes.delete(id)
    if (this.probes.size >= this.rules.queueCapacity * 4)
      throw new AccountError(429, 'Latency checks are busy.')
    const challenge = randomBytes(24).toString('hex')
    this.probes.set(challenge, { account, binding, sent: now })
    return { challenge, region: this.region }
  }
  private async eligible(
    db: Database,
    account: string,
    binding: string,
    mode: QueueMode = 'ranked-duel',
  ) {
    const why = await eligibility(db, account, binding, mode)
    if (why || this.occupied(account))
      throw new AccountError(403, why ?? 'Leave your current arena before queuing.')
  }
  async beginProbe(account: string, binding: string, mode: unknown = 'ranked-duel') {
    if (!this.available(mode)) throw new AccountError(400, 'That mode is unavailable.')
    await this.eligible(this.sql, account, binding, mode)
    return this.probe(account, binding)
  }
  private available(mode: unknown): mode is QueueMode {
    return this.modes.some((m) => m === mode)
  }
  async join(
    account: string,
    binding: string,
    mode: unknown,
    region: unknown,
    challenge: unknown,
    received: number,
  ) {
    if (!this.available(mode) || region !== this.region)
      throw new AccountError(400, 'That mode or region is unavailable.')
    const p = typeof challenge === 'string' ? this.probes.get(challenge) : undefined
    if (!p || p.account !== account || p.binding !== binding)
      throw new AccountError(400, 'Repeat the latency check.')
    this.probes.delete(challenge as string)
    const latency = Math.max(0, Math.ceil(received - p.sent))
    if (
      received < p.sent ||
      latency > Math.min(this.rules.probeSeconds * 1000, this.rules.maximumRttMs)
    )
      throw new AccountError(409, 'Regional latency exceeds the queue limit. Try again.')
    const entered = await this.serial(async (tx) => {
      await this.expire(tx)
      const rules = await this.ratings.calendarRules(tx)
      if (!rules) throw new AccountError(409, 'The ranked season is closed.')
      await tx`delete from ranked_queue where account=${account} and match_id is null and season<>${rules.season}`
      await this.eligible(tx, account, binding, mode)
      const partner = mode === 'duo-battle' ? await partyPartner(tx, account) : null
      const [old] = await tx`select binding,mode,host from ranked_queue where account=${account}`
      if (old) {
        if (old.binding !== binding || old.mode !== mode || old.host !== this.host)
          throw new AccountError(409, 'This account already has a competitive session.')
        return false
      }
      const [cap] =
        await tx`select count(*)::int n from ranked_queue where host=${this.host} and match_id is null`
      if (cap!.n >= this.rules.queueCapacity)
        throw new AccountError(429, 'The ranked queue is full.')
      const initial = await this.ratings.initialRating(
        tx,
        account,
        mode,
        rules.season,
        rules.startingRating,
      )
      await tx`insert into ranked_queue(account,binding,host,mode,region,season,latency,partner,rating)
      values(${account},${binding},${this.host},${mode},${this.region},${rules.season},${latency},${partner},
      coalesce((select rating from competitive_ratings where account=${account} and mode=${mode} and season=${rules.season}),${initial}))`
      return true
    })
    if (entered)
      this.analytics?.record({ name: 'ranked_queue_entered', account, mode: String(mode) })
    this.wake()
    return this.status(account, binding)
  }
  private seatsFor(mode: string) {
    return mode === 'ranked-survival' ? this.survival.maxPlayers : mode === 'duo-battle' ? 4 : 2
  }
  private async validRoster(
    tx: TransactionSql,
    m: { mode: string; id: string; a: string; b: string },
  ) {
    if (m.mode === 'ranked-survival')
      return validateSurvival(tx, m.id, this.survival.maxPlayers, this.rules)
    if (m.mode === 'duo-battle') return validateDuo(tx, m.id, this.rules)
    return !(await conflicts(tx, m.a, m.b)).length
  }
  private async expire(tx: TransactionSql) {
    const expired =
      await tx`update ranked_matches set phase='void', reason=case when phase='playing' then 'host-expired' else 'deadline' end,ended_at=now()
      where phase in ('ready','creating','reserved','playing') and deadline<=now() returning id,reason`
    for (const m of expired) {
      if (m.reason === 'deadline')
        await tx`update ranked_queue q set match_id=null,accepted=false where q.match_id=${m.id} and q.accepted and not q.admitted
          and (q.partner is null or exists(select 1 from ranked_queue mate where mate.match_id=q.match_id and mate.account=q.partner and mate.accepted and not mate.admitted))
          and not exists(select 1 from ranked_matches where id=${m.id} and room is not null)`
      await tx`delete from ranked_queue where match_id=${m.id}`
    }
    if (this.modes.includes('duo-battle'))
      await tx`delete from ranked_queue q where q.host=${this.host} and q.mode='duo-battle' and q.match_id is null and
        (select coalesce(array_agg(p.account order by p.account),'{}'::uuid[]) from group_members me join group_members p using(group_id) where me.kind='party' and me.account=q.account and p.account<>me.account)
        <>case when q.partner is null then '{}'::uuid[] else array[q.partner] end`
    await tx`delete from ranked_queue q where q.match_id is null and (q.touched<now()-${this.rules.heartbeatSeconds}*interval '1 second'
      or exists(select 1 from ranked_queue mate where mate.account=q.partner and mate.host=q.host and mate.match_id is null and mate.touched<now()-${this.rules.heartbeatSeconds}*interval '1 second'))`
  }
  private wake(delay = 750) {
    if (this.stopped || this.timer || this.busy) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.dispatch().catch(() => {})
    }, delay)
    this.timer.unref()
  }
  async dispatch() {
    if (this.busy) return this.busy
    if (this.stopped) return
    let again = true,
      matched = false
    const found: { account: string; mode: string }[] = []
    this.busy = this.serial(async (tx) => {
      await this.expire(tx)
      const s = await this.ratings.calendarRules(tx)
      await tx`delete from ranked_queue where host=${this.host} and match_id is null and season is distinct from ${s?.season ?? null}`
      if (!s) {
        again = false
        return
      }
      const slots = this.openRooms()
      if (Number.isFinite(slots)) {
        const [availability] =
          await tx`select count(*)::int reserved from ranked_matches where host=${this.host} and phase in ('ready','creating')`
        if (slots <= availability!.reserved) {
          const [waiting] =
            await tx`select exists(select 1 from ranked_queue where host=${this.host} and not admitted) live`
          again = Boolean(waiting?.live)
          return
        }
      }
      // Bound the candidate set at admission. Both players must accept the widened skill and latency bands.
      const proposeDuo = async () => {
        if (!this.modes.includes('duo-battle')) return false
        const seats = await findDuo(tx, this.host, s, this.duoPass++)
        if (!seats) return false
        const id = randomUUID()
        await tx`insert into ranked_matches(id,mode,season,region,host,a,b,phase,rules,deadline) values(${id},'duo-battle',${s.season},${this.region},${this.host},${seats[0].account},${seats[2].account},'ready',${tx.json({ ...s, rankFloors: [...s.rankFloors] })},now()+${s.readySeconds}*interval '1 second')`
        for (const [index, p] of seats.entries())
          await tx`insert into ranked_team_seats(match_id,account,side) values(${id},${p.account},${index < 2 ? 1 : 2})`
        found.push(
          ...(
            await tx`update ranked_queue set match_id=${id},accepted=false where account in ${tx(seats.map((p) => p.account))} returning account`
          ).map((r) => ({ account: String(r.account), mode: 'duo-battle' })),
        )
        this.preferDuo = false
        return true
      }
      const proposeSurvival = async () => {
        if (!this.modes.includes('ranked-survival')) return false
        const seats = await findSurvival(tx, this.host, this.survival.maxPlayers, s)
        if (!seats) return false
        const id = randomUUID()
        await tx`insert into ranked_matches(id,mode,season,region,host,a,b,phase,rules,deadline) values(${id},'ranked-survival',${s.season},${this.region},${this.host},${seats[0]!},${seats[1]!},'ready',${tx.json({ ...s, rankFloors: [...s.rankFloors] })},now()+${s.readySeconds}*interval '1 second')`
        await tx`insert into survival_seats(match_id,account) select ${id},account from ranked_queue where account in ${tx(seats)}`
        found.push(
          ...(
            await tx`update ranked_queue set match_id=${id},accepted=false where account in ${tx(seats)} returning account`
          ).map((r) => ({ account: String(r.account), mode: 'ranked-survival' })),
        )
        this.preferSurvival = false
        return true
      }
      const survivalFirst = this.preferSurvival
      if (survivalFirst) matched = await proposeSurvival()
      const survivalMatched = matched
      if (!matched && this.preferDuo) matched = await proposeDuo()
      const pairs =
        matched || !this.modes.includes('ranked-duel')
          ? []
          : await tx`
        with pool as (
          select q.account, q.mode, q.region, q.season, q.rating, q.latency, q.joined_at,
                 extract(epoch from now() - q.joined_at) as wait
          from ranked_queue q
          join guest_sessions g on g.digest=q.binding and g.account=q.account
            and g.authenticated_at is not null and g.expires_at>now()
          join profiles p on p.id=q.account and p.closed_at is null
          left join social_players sp on sp.account=q.account
          where q.host=${this.host} and q.mode='ranked-duel' and q.match_id is null and not coalesce(sp.restricted,false)
            and not exists (
              select 1 from group_members me
              join group_members peer on peer.group_id=me.group_id and peer.account<>me.account
              where me.account=q.account and me.kind='party'
            )
        )
        select a.account as a, b.account as b from pool a join pool b
          on (a.joined_at,a.account)<(b.joined_at,b.account)
          and a.mode=b.mode and a.region=b.region and a.season=b.season
        where abs(a.rating-b.rating)<=least(${s.maximumGap}::numeric,
                ${s.initialGap}+floor(least(a.wait,b.wait)/${s.expandSeconds})*${s.gapStep})
          and abs(a.latency-b.latency)<=
                ${s.initialLatencyGapMs}+floor(least(a.wait,b.wait)/${s.expandSeconds})*${s.latencyStepMs}
          and not exists (
            select 1 from relations where accepted
              and relations.a=least(a.account,b.account) and relations.b=greatest(a.account,b.account)
          )
          and not exists (
            select 1 from blocks where (actor=a.account and target=b.account) or (actor=b.account and target=a.account)
          )
          and (
            select count(*) filter (where played_at>now()-interval '24 hours')<${s.dailyPairLimit}
              and coalesce(max(played_at)<=now()-${s.repeatMinutes}*interval '1 minute',true)
            from ranked_matches m
            where m.mode='ranked-duel' and least(m.a,m.b)=least(a.account,b.account) and greatest(m.a,m.b)=greatest(a.account,b.account)
              and played_at>now()-greatest(interval '24 hours', ${s.repeatMinutes}*interval '1 minute')
          )
        order by a.joined_at, a.account, abs(a.rating-b.rating), abs(a.latency-b.latency), b.joined_at, b.account
        limit 1`
      if (pairs[0]) {
        matched = true
        this.preferDuo = true
        const { a, b } = pairs[0],
          id = randomUUID()
        await tx`insert into ranked_matches(id,mode,season,region,host,a,b,phase,rules,deadline) values(${id},'ranked-duel',${s.season},${this.region},${this.host},${a},${b},'ready',${tx.json({ ...s, rankFloors: [...s.rankFloors] })},now()+${s.readySeconds}*interval '1 second')`
        found.push(
          ...(
            await tx`update ranked_queue set match_id=${id},accepted=false where account in (${a},${b}) returning account`
          ).map((r) => ({ account: String(r.account), mode: 'ranked-duel' })),
        )
      }
      if (!matched && !this.preferDuo) matched = await proposeDuo()
      if (matched && !survivalMatched) this.preferSurvival = true
      if (!matched && !survivalFirst) matched = await proposeSurvival()
      const [pending] =
        await tx`select exists(select 1 from ranked_queue where host=${this.host} and (match_id is null or not admitted)) live`
      again = Boolean(pending?.live)
    })
      .then(() => {
        for (const f of found) this.analytics?.record({ name: 'ranked_match_found', ...f })
      })
      .finally(() => {
        this.busy = undefined
        if (again) this.wake(matched ? 25 : 750)
      })
    return this.busy
  }
  async status(account: string, binding: string): Promise<QueueView> {
    const lookup = () =>
      this
        .sql`select q.*,m.phase,m.deadline,m.room from ranked_queue q left join ranked_matches m on m.id=q.match_id where q.account=${account}`
    let [q] = await lookup()
    const serverTime = Date.now()
    if (
      q &&
      (q.match_id
        ? ms(q.deadline) <= serverTime
        : ms(q.touched) + this.rules.heartbeatSeconds * 1000 <= serverTime)
    ) {
      await this.serial((tx) => this.expire(tx))
      q = (await lookup())[0]
    }
    if (!q) return { phase: 'idle', serverTime, region: this.region }
    if (q.host !== this.host || q.binding !== binding)
      throw new AccountError(
        409,
        'This account already has a competitive session on another connection.',
      )
    if (!q.match_id || q.phase === 'ready')
      await this
        .sql`update ranked_queue set touched=now() where account=${account} and binding=${binding}`
    this.wake()
    return {
      phase: q.match_id ? q.phase : 'waiting',
      serverTime,
      region: q.region,
      mode: q.mode,
      joinedAt: ms(q.joined_at),
      latencyMs: q.latency,
      ...(q.match_id
        ? { matchId: q.match_id, deadline: ms(q.deadline), accepted: q.accepted }
        : {}),
      ...(q.phase === 'reserved' && !q.admitted
        ? {
            entry: {
              kind: 'competitive',
              mode: q.mode,
              id: q.room,
              grant: this.sign(q.match_id, account, binding),
            },
          }
        : {}),
    }
  }
  async cancel(account: string, binding: string, id: unknown) {
    const left = await this.serial(async (tx) => {
      await this.expire(tx)
      const [q] =
        await tx`select q.*,m.phase from ranked_queue q left join ranked_matches m on m.id=q.match_id where q.account=${account}`
      if (!q) return null
      if (
        q.binding !== binding ||
        q.host !== this.host ||
        q.match_id !== id ||
        (q.match_id && q.phase !== 'ready')
      )
        throw unavailable()
      if (q.match_id) {
        await tx`update ranked_matches set phase='void',reason='declined',ended_at=now() where id=${q.match_id} and phase='ready'`
        await tx`update ranked_queue set match_id=null,accepted=false where match_id=${q.match_id} and account<>${account}`
      }
      await tx`delete from ranked_queue where account=${account} or (partner=${account} and match_id is null and host=${this.host})`
      return { mode: String(q.mode), declined: !!q.match_id }
    })
    if (left)
      this.analytics?.record({
        name: 'ranked_queue_left',
        account,
        mode: left.mode,
        detail: left.declined ? 'declined' : 'queued',
      })
    this.wake()
  }
  async accept(account: string, binding: string, id: unknown) {
    if (!uuid(id)) throw unavailable()
    const create = await this.serial(async (tx) => {
      const [m] =
        await tx`select * from ranked_matches where id=${id} and host=${this.host} and deadline>now() for update`
      const members = await tx`select * from ranked_queue where match_id=${id} order by account`
      if (
        !m ||
        members.length !== this.seatsFor(m.mode) ||
        !members.some((p) => p.account === account && p.binding === binding)
      )
        throw unavailable()
      if (m.phase !== 'ready') {
        if (['creating', 'reserved', 'playing'].includes(m.phase)) return false
        throw unavailable()
      }
      for (const p of members) await this.eligible(tx, p.account, p.binding, m.mode)
      if (!(await this.validRoster(tx, { mode: m.mode, id, a: m.a, b: m.b })))
        throw new AccountError(403, 'This roster is ineligible.')
      await tx`update ranked_queue set accepted=true where account=${account}`
      if (!members.every((p) => p.account === account || p.accepted)) return false
      await tx`update ranked_matches set phase='creating',deadline=now()+${this.rules.arrivalSeconds}*interval '1 second' where id=${id}`
      return { mode: m.mode as QueueMode, season: String(m.season) }
    })
    if (create) {
      const key = randomBytes(32).toString('hex')
      this.creations.set(key, { id, ...create })
      try {
        const room = await this.allocate(key, create.mode)
        const rows = await this
          .sql`update ranked_matches set phase='reserved',room=${room},deadline=now()+${this.rules.arrivalSeconds}*interval '1 second' where id=${id} and phase='creating' and deadline>now() returning id`
        if (!rows.length) throw unavailable()
      } catch {
        await this.void(id, 'allocation-failed')
        throw new AccountError(503, 'The arena could not be reserved. Queue again.')
      } finally {
        this.creations.delete(key)
      }
    }
    return this.status(account, binding)
  }
  claimCreation(key: unknown) {
    if (typeof key !== 'string') return
    const a = this.creations.get(key)
    this.creations.delete(key)
    return a
  }
  private sign(match: string, account: string, binding: string) {
    const tag = createHmac('sha256', this.key)
      .update(match + '.' + account + '.' + binding)
      .digest('hex')
    return tag + '.' + this.signature(tag)
  }
  private signature(tag: string) {
    return createHmac('sha256', this.key)
      .update('seat.' + tag)
      .digest('hex')
  }
  validGrant(grant: unknown) {
    if (typeof grant !== 'string' || !/^[a-f0-9]{64}\.[a-f0-9]{64}$/.test(grant)) return false
    return timingSafeEqual(
      Buffer.from(grant.slice(65)),
      Buffer.from(this.signature(grant.slice(0, 64))),
    )
  }
  async enter(
    allocation: RankedAllocation,
    room: string,
    ticket: unknown,
    admission: Admission | undefined,
  ) {
    if (
      !admission?.sessionDigest ||
      !admission.expiresAt ||
      !this.validGrant(ticket) ||
      ticket !== this.sign(allocation.id, admission.account, admission.sessionDigest)
    )
      throw unavailable()
    const { account, sessionDigest } = admission
    return this.serial(async (tx) => {
      const [m] =
        await tx`select * from ranked_matches where id=${allocation.id} and room=${room} and phase='reserved' and deadline>now() for update`
      if (!m) throw unavailable()
      await this.eligible(tx, account, sessionDigest, m.mode)
      if (!(await this.validRoster(tx, { mode: m.mode, id: m.id, a: m.a, b: m.b })))
        throw unavailable()
      const consumed =
        await tx`update ranked_queue set admitted=true where match_id=${m.id} and account=${account} and binding=${sessionDigest} and accepted and not admitted returning account`
      if (!consumed.length) throw unavailable()
      const others =
        await tx`select account,binding,admitted from ranked_queue where match_id=${m.id} and account<>${account}`
      if (others.length !== this.seatsFor(m.mode) - 1) throw unavailable()
      if (others.every((p) => p.admitted)) {
        for (const other of others)
          if (await eligibility(tx, other.account, other.binding, m.mode)) throw unavailable()
        const lease =
          matchTiming.assemblySeconds +
          (m.mode === 'ranked-survival'
            ? this.survival.durationSeconds! + matchTiming.countdownSeconds
            : m.mode === 'duo-battle'
              ? gameModes['duo-battle'].durationSeconds! + matchTiming.countdownSeconds
              : duelConfig.maxRounds *
                (duelConfig.roundSeconds +
                  matchTiming.countdownSeconds +
                  duelConfig.intermissionSeconds)) +
          60
        await tx`update ranked_matches set phase='playing',played_at=now(),deadline=now()+${lease}*interval '1 second' where id=${m.id}`
      }
      const [r] =
        await tx`select nullif(p.label,'Field guest') label,r.rating,r.wins+r.losses+r.draws games from social_players p left join competitive_ratings r on r.account=p.account and r.mode=${m.mode} and r.season=${m.season} where p.account=${account}`
      const rating =
        r?.rating ??
        (await this.ratings.initialRating(tx, account, m.mode, m.season, m.rules.startingRating))
      const team =
        m.mode === 'duo-battle'
          ? (
              await tx`select side from ranked_team_seats where match_id=${m.id} and account=${account}`
            )[0]
          : undefined
      return {
        side: team?.side as number | undefined,
        name: r?.label as string | null | undefined,
        rating,
        tier: ratingTier(rating, r?.games ?? 0, m.rules),
      }
    })
  }
  async void(id: string, reason: string, withdrawn?: string) {
    await this.sql.begin(async (tx) => {
      const updated =
        await tx`update ranked_matches set phase='void',reason=${reason},ended_at=now() where id=${id} and host=${this.host} and phase in ('ready','creating','reserved','playing') returning id`
      if (!updated.length) return
      if (reason === 'abandoned' && withdrawn) {
        await tx`update ranked_matches set withdrawn=${withdrawn},hold_until=now()+(rules->>'earlyDepartureSeconds')::int*interval '1 second' where id=${id} and mode='ranked-duel' and ${withdrawn}::uuid in (a,b) and played_at is not null`
        await tx`update survival_seats s set hold_until=now()+(m.rules->>'earlyDepartureSeconds')::int*interval '1 second' from ranked_matches m where s.match_id=m.id and m.id=${id} and s.account=${withdrawn} and m.played_at is not null`
        await tx`update ranked_team_seats s set hold_until=now()+(m.rules->>'earlyDepartureSeconds')::int*interval '1 second' from ranked_matches m where s.match_id=m.id and m.id=${id} and s.account=${withdrawn} and m.played_at is not null`
      }
      await tx`delete from ranked_queue where match_id=${id}`
    })
  }
  deferVoid(id: string, reason: string, withdrawn?: string) {
    const write = new Promise<void>((resolve) => setImmediate(resolve)).then(() =>
      this.void(id, reason, withdrawn),
    )
    this.pendingVoids.add(write)
    void write.catch(() => {}).finally(() => this.pendingVoids.delete(write))
  }
  close() {
    this.shutdown ??= this.stop()
    return this.shutdown
  }
  private async stop() {
    this.stopped = true
    clearTimeout(this.timer)
    await Promise.allSettled([...this.pendingVoids, ...(this.busy ? [this.busy] : [])])
    this.probes.clear()
    this.creations.clear()
    await this.serial(async (tx) => {
      await tx`update ranked_matches set phase='void',reason='server-failure',ended_at=now() where host=${this.host} and phase in ('ready','creating','reserved')`
      await tx`delete from ranked_queue q where q.host=${this.host} and (q.match_id is null or exists(select 1 from ranked_matches m where m.id=q.match_id and m.phase='void'))`
    })
  }
}
