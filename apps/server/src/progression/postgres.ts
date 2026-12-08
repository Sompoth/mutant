import { clanMark } from '../social/clan-identity.js'
import { buyArenaPack, packWallet, returnArenaPack } from './arena-packs.js'
import {
  armLifeBoost,
  lifeBoosts,
  restoreLifeBoosts,
  scoutUntil,
  useLifeBoosts,
} from './premium-play.js'
import {
  claimAllMissions,
  claimLogin,
  claimMission,
  currentMissions,
  dailyMissionViews,
  loginView,
  missionBaseline,
  missionBoard,
  unlockAchievements,
} from './missions.js'
import {
  awardXp,
  claimSeasonReward,
  recordWeek,
  seasonOverview,
  seasonArchive,
} from './season-progress.js'
import { seasonAt, utcDay } from './season-calendar.js'
import { changeBalance } from './ledger.js'
import { battlePassView, claimPass } from './battle-pass.js'
import { grantPremiumPass } from './entitlements.js'
import { SeasonalRatings } from '../ranked/ratings.js'
import { Standings } from '../ranked/standings.js'
import { readRankedSettings } from '../ranked/config.js'
import { randomUUID } from 'node:crypto'
import { digest, token } from './tokens.js'
import type { Sql, TransactionSql } from 'postgres'
import {
  achievements,
  seasonDefaults,
  xpLevel,
  growthBoost,
  growthRules,
  priorityFor,
  duelConfig,
  fieldLimits,
  fieldRewards,
  cosmeticCatalog,
  cosmeticsById,
  progressionRules as rules,
  type GameMode,
  type Appearance,
  type PassTrack,
} from '@mutant-io/game-config'
import type { GuestProfile, LifeStats } from '@mutant-io/shared'
import {
  AccountError,
  type CompetitiveReceipt,
  type LifeReceipt,
  type ProgressRepository,
} from './contracts.js'
import { migrate } from './schema.js'
import { activeCollections, buyCosmetic, fulfillProduct, shopView } from './shop.js'
import { lifeEarnings } from './earnings.js'
import {
  activeArenaEvent,
  claimSeasonalReward,
  seasonalEventBoard,
  seasonalEventSummaries,
} from './seasonal-events.js'
import { settleEndedSeasons } from '../ranked/season-rewards.js'
import { AnalyticsCollector, once } from '../analytics/collector.js'
import { membershipActive, requiresMembership } from '../payments/membership.js'

const expired = () => new AccountError(401, 'Guest session expired. Start a new guest to continue.')
async function lock(tx: TransactionSql, account: string, includeClosed = false) {
  const [owner] =
    await tx`select coins, crystals,closed_at from profiles where id=${account} for update`
  if (!owner || (owner.closed_at && !includeClosed)) throw expired()
  return owner
}
/**
 * What other players see the account wearing. Member-only designs are published only while the
 * membership is active; they stay equipped and return when the player subscribes again.
 */
async function appearance(
  tx: TransactionSql,
  account: string,
  at = new Date(),
): Promise<Appearance> {
  let rows: { slot: string; item: string }[] =
    await tx`select slot,item from equipment where account=${account}`
  if (
    rows.some((r) => requiresMembership(String(r.item))) &&
    !(await membershipActive(tx, account, at))
  )
    rows = rows.filter((r) => !requiresMembership(String(r.item)))
  return Object.fromEntries(rows.map((row) => [row.slot, row.item]))
}
/**
 * Net US cents of the account's completed real-money purchases in one payment mode: paid or
 * fulfilled orders, less their succeeded refunds. Refunded, disputed and charged-back orders do not
 * count. Sandbox purchases count only on a sandbox server, live purchases only on a live one.
 */
export async function netSpend(
  db: TransactionSql | Sql,
  account: string,
  mode: 'sandbox' | 'live',
) {
  const [row] = await db`select coalesce(sum(o.amount_minor
    - (select coalesce(sum(r.amount_minor),0) from payment_refunds r where r.order_id=o.id and r.status='succeeded')),0)::int as spent
    from payment_orders o where o.account=${account} and o.mode=${mode} and o.currency='usd' and o.status in ('paid','fulfilled')`
  return Math.max(0, Number(row?.spent ?? 0))
}
async function validatedStats(tx: TransactionSql, account: string) {
  const [s] = await tx`select count(*)::int as lives, coalesce(sum(seconds),0)::int as seconds,
        coalesce(sum(food),0)::int as food, coalesce(sum(humans),0)::int as humans,
        coalesce(sum(bots),0)::int as bots, coalesce(sum(events),0)::int as events,
        coalesce(max(peak),0)::int as peak, coalesce(max(seconds),0)::int as "bestSeconds", min(rank) as "bestRank",coalesce(max(best_streak),0)::int as "bestStreak",coalesce(max(best_multi),0)::int as "bestMulti",coalesce(sum(escapes),0)::int as escapes,
        (select coalesce(sum(permanent),0)::bigint from xp_events where account=${account}) as xp
        from life_receipts where account=${account}`
  const { xp, ...stats } = s as LifeStats & { xp: number }
  const history =
    await tx`select achievement,earned_at from achievement_unlocks where account=${account} order by earned_at,achievement`
  return {
    xp: Number(xp),
    stats,
    level: xpLevel(Number(xp), seasonDefaults.accountCurve).level,
    equipped: await appearance(tx, account),
    achievements: achievements
      .filter((a) => history.some((row) => row.achievement === a.id))
      .map((a) => a.id),
    achievementHistory: history.map((r) => ({
      id: String(r.achievement),
      at: new Date(r.earned_at).toISOString(),
    })),
  }
}
export class PostgresProgress implements ProgressRepository {
  readonly rankings: SeasonalRatings
  readonly standings: Standings
  /** Modes this server offers. Missions never require a mode outside this set. */
  availableModes: ReadonlySet<GameMode> = new Set(['endless'])
  private migration: Promise<void> | undefined
  constructor(
    readonly sql: Sql,
    private now = () => new Date(),
    readonly rankedSettings = readRankedSettings(),
  ) {
    this.rankings = new SeasonalRatings(sql, rankedSettings, this.now)
    this.standings = new Standings(sql, this.now)
    this.analytics = new AnalyticsCollector(sql, this.now)
  }
  /** Product analytics. Recording only appends to memory; batches flush off the request path. */
  readonly analytics: AnalyticsCollector
  get clock() {
    return this.now
  }
  ready() {
    return (this.migration ??= migrate(this.sql, this.now, this.rankings.settings.season).catch(
      (error: unknown) => {
        this.migration = undefined
        throw error
      },
    ))
  }
  private transact<T>(body: (tx: TransactionSql) => Promise<T>) {
    return this.ready().then(() => this.sql.begin(body))
  }
  async session(secret?: string) {
    const expires = new Date(this.now().getTime() + rules.sessionDays * 86400000)
    if (secret) {
      const rows = await this.transact(
        (
          tx,
        ) => tx`update guest_sessions set expires_at=least(${expires},coalesce(authenticated_at+${rules.sessionDays}*interval '1 day',${expires}))
        where digest=${digest(secret)} and expires_at>${this.now()} returning account`,
      )
      if (!rows.length) throw expired()
      return secret
    }
    const id = randomUUID(),
      issued = token()
    await this.transact(async (tx) => {
      await tx`insert into profiles(id) values(${id})`
      await tx`insert into inventory(account,item) values(${id},${rules.starter})`
      await tx`insert into guest_sessions(digest,account,expires_at) values(${digest(issued)},${id},${expires})`
    })
    this.analytics.record({
      name: 'guest_session_created',
      account: id,
      key: once('guest_session_created', id),
    })
    this.analytics.active(id)
    return issued
  }
  async authenticate(secret: string | undefined) {
    if (!secret || !/^[0-9a-f]{64}$/.test(secret)) throw expired()
    await this.ready()
    const [row] = await this
      .sql`select account from guest_sessions where digest=${digest(secret)} and expires_at>${this.now()}`
    if (!row) throw expired()
    this.analytics.active(String(row.account))
    return String(row.account)
  }
  async logout(secret: string) {
    await this.ready()
    const [revoked] = await this
      .sql`delete from guest_sessions where digest=${digest(secret)} returning account`
    return revoked ? String(revoked.account) : undefined
  }
  async ticket(account: string, secret: string) {
    const issued = token(),
      now = this.now()
    await this.transact(async (tx) => {
      await tx`delete from arena_tickets where expires_at<=${now}`
      const inserted = await tx`insert into arena_tickets(digest,session_digest,expires_at)
        select ${digest(issued)},digest,${new Date(now.getTime() + rules.admissionSeconds * 1000)} from guest_sessions
        where digest=${digest(secret)} and account=${account} and expires_at>${now} returning digest`
      if (!inserted.length) throw expired()
    })
    return issued
  }
  async admit(ticket: string) {
    return this.transact(async (tx) => {
      const [row] = await tx`delete from arena_tickets t using guest_sessions s, profiles p
        where p.id=s.account and t.digest=${digest(ticket)} and t.session_digest=s.digest and t.expires_at>${this.now()} and s.expires_at>${this.now()}
        returning s.account,s.digest,s.authenticated_at,s.expires_at,p.duel_rating`
      if (!row) throw new AccountError(401, 'Arena credential expired. Please rejoin.')
      const account = String(row.account)
      return {
        ...(row.authenticated_at && row.duel_rating != null
          ? { duelRating: Number(row.duel_rating) }
          : {}),
        account,
        sessionDigest: String(row.digest),
        ...(row.authenticated_at ? { expiresAt: new Date(row.expires_at).getTime() } : {}),
        appearance: await appearance(tx, account, this.now()),
        growth: await this.growth(tx, account).then(({ level, priority }) => ({ level, priority })),
        ...((await scoutUntil(tx, account, this.now())) ? { scout: true } : {}),
        packs: await packWallet(tx, account),
        ...(await clanMark(tx, account).then((clan) => (clan ? { clan } : {}))),
      }
    })
  }
  async buyArenaPack(account: string, pack: unknown) {
    return buyArenaPack(this.sql, account, pack, this.now())
  }
  async returnArenaPack(account: string, purchase: string) {
    return returnArenaPack(this.sql, account, purchase, this.now())
  }
  async useLifeBoosts(account: string) {
    return useLifeBoosts(this.sql, account, this.now())
  }
  async restoreLifeBoosts(account: string, uses: readonly string[]) {
    return restoreLifeBoosts(this.sql, account, uses)
  }
  async armLifeBoost(account: string, slot: unknown, product: unknown) {
    await this.transact((tx) => armLifeBoost(tx, account, slot, product))
    return lifeBoosts(this.sql, account)
  }
  async recordDuel(duel: CompetitiveReceipt) {
    if (duel.kind !== 'duel' || duel.season !== undefined) {
      await this.ready()
      await this.rankings.settle(duel)
      return
    }
    const [a, b] = duel.accounts
    await this.transact(async (tx) => {
      // One lock order for concurrent matches. The unique result and both ratings commit together.
      const rows =
        await tx`select id,duel_rating,closed_at from profiles where id in (${a},${b}) order by id for update`
      if (rows.length !== 2 || rows.some((r) => r.closed_at)) return
      const balance = (id: string) =>
        Number(rows.find((r) => r.id === id)!.duel_rating ?? duelConfig.initialRating)
      const first = balance(a),
        second = balance(b)
      const expected = 1 / (1 + 10 ** ((second - first) / duelConfig.ratingScale))
      const change = Math.round(duelConfig.ratingK * (duel.firstScore - expected))
      const inserted =
        await tx`insert into duel_results(id,first_account,second_account,first_score,first_rating,second_rating)
        values(${duel.id},${a},${b},${duel.firstScore},${first + change},${second - change}) on conflict(id) do nothing returning id`
      if (inserted.length) {
        for (const [account, rating, score] of [
          [a, first + change, duel.firstScore],
          [b, second - change, 1 - duel.firstScore],
        ] as const)
          await tx`insert into competitive_ratings(account,mode,season,rating,wins,losses,draws) values(${account},'ranked-duel','preseason',${rating},${Number(score === 1)},${Number(score === 0)},${Number(score === 0.5)}) on conflict(account,mode,season) do update set rating=excluded.rating,wins=competitive_ratings.wins+excluded.wins,losses=competitive_ratings.losses+excluded.losses,draws=competitive_ratings.draws+excluded.draws`
        await tx`update profiles set duel_rating=case when id=${a} then ${first + change}::int else ${second - change}::int end where id in (${a},${b})`
      }
    })
  }
  async publicStats(account: string) {
    await this.ready()
    return this.sql.begin('isolation level repeatable read read only', (tx) =>
      validatedStats(tx, account),
    )
  }
  async accountProgress(tx: TransactionSql, account: string) {
    const [p] =
      await tx`select coins,crystals from profiles where id=${account} and closed_at is null`
    if (!p) throw expired()
    const publicStats = await validatedStats(tx, account)
    const now = this.now()
    return {
      day: utcDay(now),
      ...publicStats,
      coins: p.coins,
      crystals: p.crystals,
      missions: await dailyMissionViews(tx, account, now, this.availableModes),
      login: await loginView(tx, account, now),
    }
  }
  /** Payment mode whose purchases raise priority. Null while payments are disabled: no priority. */
  paymentMode: 'sandbox' | 'live' | null = null
  /** The account's Endless growth boost from its level and net spending. */
  async growth(db: TransactionSql | Sql, account: string) {
    const [x] =
      await db`select coalesce(sum(permanent),0)::bigint as xp from xp_events where account=${account}`
    const level = xpLevel(Number(x?.xp ?? 0), seasonDefaults.accountCurve).level
    const spentMinor = this.paymentMode ? await netSpend(db, account, this.paymentMode) : 0
    const priority = priorityFor(spentMinor)
    return {
      ...growthBoost(level, priority),
      spentMinor,
      nextPriorityMinor: growthRules.priorityThresholdsMinor[priority] ?? null,
    }
  }
  async profile(account: string): Promise<GuestProfile> {
    await this.ready()
    return this.sql.begin('isolation level repeatable read read only', async (tx) => {
      const progress = await this.accountProgress(tx, account)
      const inventory = await tx`select item from inventory where account=${account} order by item`
      const now = this.now()
      const seasons = await seasonOverview(tx, now, account, progress.xp)
      const listed = new Set((await activeCollections(tx, now)).flatMap((c) => c.items))
      const listings = await tx`select id, price, rarity, currency from cosmetic_catalog`
      // Battle Pass designs appear once owned. They are never sold. Owned designs always appear.
      const catalog = cosmeticCatalog.flatMap((design) => {
        const item = listings.find((row) => row.id === design.id)
        if (item?.currency === 'pass')
          return inventory.some((row) => row.item === design.id) ? [design] : []
        return item && (listed.has(design.id) || inventory.some((row) => row.item === design.id))
          ? [{ ...design, price: item.price, rarity: item.rarity }]
          : []
      })
      return {
        catalog,
        seasons,
        ...progress,
        owned: inventory.map((i) => String(i.item)),
        developmentGrants: false,
        growth: await this.growth(tx, account),
        premium: {
          scoutUntil: (await scoutUntil(tx, account, now))?.toISOString() ?? null,
          boosts: await lifeBoosts(tx, account),
        },
        packCredits: (await packWallet(tx, account)).credits,
      }
    })
  }
  async record(life: LifeReceipt) {
    const day = utcDay(life.endedAt)
    await this.transact(async (tx) => {
      const owner = await lock(tx, life.account, true)
      if (owner.closed_at) return
      if (life.mode === 'private') {
        await tx`insert into private_lives(id,account,ended_at,seconds,peak,humans,bots,rank,species,mutations,abilities,cause)
          values(${life.id},${life.account},${life.endedAt},${life.seconds},${life.peak},${life.humans},${life.bots},${life.rank},
          ${life.species}::text[],${life.mutations ?? null}::text[],${life.abilities ? tx.json(life.abilities) : null},${life.cause ?? null}) on conflict(id) do nothing`
        return
      }
      if (life.mode !== undefined && life.mode !== 'public') return
      if ((await tx`select 1 from life_receipts where id=${life.id}`).length) return
      // Fix this window's missions before the life can change which ones a new player receives.
      await currentMissions(tx, life.account, life.endedAt, this.availableModes, true)
      const season = await seasonAt(tx, new Date(life.startedAtMs ?? life.endedAt.getTime()))
      const activeSeconds = Math.min(
        life.seconds,
        life.activeSeconds ??
          Math.min(
            life.seconds,
            (life.food + life.humans + life.bots + life.events + life.species.length) *
              seasonDefaults.activeWindowSeconds,
          ),
      )
      let creditedHumans = life.humans
      if (life.opponents) {
        const ids = [...new Set(life.opponents)].filter((id) => id !== life.account)
        creditedHumans = ids.length
          ? (
              await tx`insert into xp_opponents(account,opponent,day) select ${life.account},id,${day} from profiles where id in ${tx(ids)} on conflict do nothing returning opponent`
            ).length
          : 0
      }
      const objectives = Math.min(life.events, life.objectives ?? 0)
      let bonusXp = 0,
        bonusCoins = 0
      if (life.grants?.length) {
        const [count] =
          await tx`select count(*)::int as n from field_grants where account=${life.account} and day=${day}`
        let remaining = fieldLimits.dailyGrants - Number(count!.n)
        for (const grant of life.grants.slice(0, fieldLimits.maxLifeGrants)) {
          if (remaining <= 0) break
          const survival = grant.role === 'bounty-survive'
          if (!survival && (!grant.opponent || grant.opponent === life.account)) continue
          const key = survival
            ? 'survive/' + life.account
            : [life.account, grant.opponent!].sort().join('/')
          const inserted =
            await tx`insert into field_grants(source,account,day,role,pair_key) values(${grant.source},${life.account},${day},${grant.role},${key}) on conflict do nothing returning source`
          if (inserted.length) {
            remaining--
            bonusXp += fieldRewards[grant.role].xp
            bonusCoins += fieldRewards[grant.role].coins
          }
        }
      }
      const [used] =
        await tx`select coalesce(sum(xp),0)::int as xp, coalesce(sum(coins),0)::int as coins
        from life_receipts where account=${life.account} and day=${day}`
      const species = [...new Set(life.species)]
      const { xp: earned } = lifeEarnings({
        activeSeconds,
        food: life.food,
        creditedHumans,
        humans: life.humans,
        bots: life.bots,
        events: life.events,
        objectives,
        species: species.length,
      })
      const xp = Math.max(0, Math.min(earned + bonusXp, rules.dailyGameplayXp - used!.xp))
      const coins = Math.max(
        0,
        Math.min(
          Math.floor(earned / rules.xpPerCoin) + bonusCoins,
          rules.dailyGameplayCoins - used!.coins,
        ),
      )
      const saved =
        await tx`insert into life_receipts(id,account,ended_at,day,seconds,food,humans,bots,peak,rank,events,species,xp,coins,ability_casts,first_evolution_seconds,best_streak,best_multi,escapes,cause,abilities,mutations,active_seconds,objectives,credited_humans,counters,event_kinds,gold,boss_hits,void_seconds)
        values(${life.id},${life.account},${life.endedAt},${day},${life.seconds},${life.food},${life.humans},${life.bots},${life.peak},${life.rank},${life.events},${species}::text[],${xp},${coins},${life.abilityCasts ?? null},${life.firstEvolutionSeconds ?? null},${life.bestStreak ?? null},${life.bestMulti ?? null},${life.escapes ?? null},${life.cause ?? null},${life.abilities ? tx.json(life.abilities) : null},${life.mutations ?? null}::text[],${activeSeconds},${objectives},${creditedHumans},${life.counters ?? null},${life.eventKinds ?? null}::text[],${life.gold ?? null},${life.bossHits ?? null},${life.voidSeconds ?? null})
        on conflict(id) do nothing returning id`
      if (saved.length) {
        await unlockAchievements(tx, life.account, life.id, life.endedAt)
        await changeBalance(tx, life.account, 'coins', coins, 'public-life', life.id)
        await awardXp(tx, life.account, season, 'public-life', life.id, life.endedAt, xp)
        if (season) {
          await recordWeek(
            tx,
            life.account,
            season,
            life.endedAt,
            life.food,
            creditedHumans,
            objectives,
          )
        }
      }
    })
  }
  /** `expected` is the price the player confirmed. A different current price is refused. */
  async buy(account: string, id: string, expected?: { price: number; currency: string }) {
    if (!cosmeticsById.has(id)) throw new AccountError(400, 'Unknown cosmetic.')
    await this.transact(async (tx) => {
      const owner = await lock(tx, account)
      await buyCosmetic(
        tx,
        account,
        id,
        this.now(),
        { coins: Number(owner.coins), crystals: Number(owner.crystals) },
        expected,
      )
    })
  }
  async shop(account: string, developmentPurchases = false) {
    await this.ready()
    return this.sql.begin('isolation level repeatable read read only', (tx) =>
      shopView(tx, account, this.now(), developmentPurchases),
    )
  }
  /** Development fixture only. The service refuses to expose it in production. */
  async simulatePurchase(account: string, product: string) {
    await this.ready()
    await fulfillProduct(this.sql, {
      source: randomUUID(),
      account,
      product,
      at: this.now(),
      reason: 'development simulation',
    })
  }
  async equip(account: string, id: string, clear: boolean) {
    const item = cosmeticsById.get(id)
    if (!item) throw new AccountError(400, 'Unknown cosmetic.')
    return this.transact(async (tx) => {
      await lock(tx, account)
      if (!(await tx`select 1 from inventory where account=${account} and item=${id}`).length)
        throw new AccountError(403, 'Own this cosmetic before equipping it.')
      if (!clear && requiresMembership(id) && !(await membershipActive(tx, account, this.now())))
        throw new AccountError(403, 'This design needs an active VIP membership.')
      if (clear) await tx`delete from equipment where account=${account} and item=${id}`
      else
        await tx`insert into equipment(account,slot,item) values(${account},${item.slot},${id})
        on conflict(account,slot) do update set item=excluded.item`
      return appearance(tx, account, this.now())
    }).then((look) => {
      if (!clear) this.analytics.record({ name: 'cosmetic_equipped', account, detail: id })
      return look
    })
  }
  async claim(account: string, day: string, id: string) {
    if (day !== utcDay(this.now()))
      throw new AccountError(409, 'Daily missions changed. Refresh the collection.')
    await this.claimMission(account, 'daily/' + day + '/' + id)
  }
  async missions(account: string) {
    return this.transact(async (tx) => {
      await lock(tx, account)
      return missionBoard(tx, account, this.now(), this.availableModes)
    })
  }
  async claimMission(account: string, key: string | null) {
    return this.transact(async (tx) => {
      await lock(tx, account)
      if (key === null) return claimAllMissions(tx, account, this.now(), this.availableModes)
      await claimMission(tx, account, key, this.now(), this.availableModes)
      return 1
    })
  }
  /** Every visible event with this account's authoritative progress. Locks to fix the read. */
  async seasonalEvents(account: string) {
    return this.transact(async (tx) => {
      await lock(tx, account)
      return seasonalEventBoard(tx, account, this.now(), this.availableModes)
    })
  }
  /** `reward` null claims everything complete. Returns the number paid. */
  async claimSeasonalEvent(account: string, event: string, reward: string | null) {
    return this.transact(async (tx) => {
      await lock(tx, account)
      return claimSeasonalReward(tx, account, event, reward, this.now(), this.availableModes)
    })
  }
  /** Public schedule for the lobby. The same for every caller. */
  async seasonalEventSummaries() {
    await this.ready()
    return seasonalEventSummaries(this.sql, this.now(), this.availableModes)
  }
  /** Arena rules a public Endless room applies now. */
  async activeArenaEvent() {
    await this.ready()
    return activeArenaEvent(this.sql, this.now())
  }
  /** Pays end-of-season ranked rewards once ratings are final. Idempotent across processes. */
  async settleRankedSeasons() {
    await this.ready()
    return settleEndedSeasons(this.sql, this.rankedSettings, this.now())
  }
  async claimLogin(account: string) {
    return this.transact(async (tx) => {
      await lock(tx, account)
      await claimLogin(tx, account, this.now())
      return loginView(tx, account, this.now())
    })
  }
  async missionBaseline(account: string) {
    await this.ready()
    return this.sql.begin('isolation level repeatable read read only', (tx) =>
      missionBaseline(tx, account, this.now(), this.availableModes),
    )
  }
  async seasonHistory(account: string, before: string | null) {
    await this.ready()
    return this.sql.begin('isolation level repeatable read read only', (tx) =>
      seasonArchive(tx, account, this.now(), before),
    )
  }
  async battlePass(account: string, season: string | null) {
    await this.ready()
    return this.sql.begin('isolation level repeatable read read only', async (tx) => {
      const [owner] = await tx`select 1 from profiles where id=${account} and closed_at is null`
      if (!owner) throw expired()
      return battlePassView(tx, account, season, this.now())
    })
  }
  async claimPass(account: string, season: string, tier: number | null, track: PassTrack | null) {
    return this.transact(async (tx) => {
      await lock(tx, account)
      return claimPass(tx, account, season, tier, track, this.now())
    })
  }
  async grantDevelopmentPass(account: string, season: string) {
    await this.ready()
    await grantPremiumPass(this.sql, {
      source: randomUUID(),
      account,
      season,
      at: this.now(),
      reason: 'development fixture',
    })
  }
  async claimSeason(account: string, season: string, reward: string) {
    await this.transact(async (tx) => {
      await lock(tx, account)
      await claimSeasonReward(tx, account, season, reward, this.now())
    })
  }
}
