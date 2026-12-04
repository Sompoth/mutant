import { SeasonalRatings } from '../ranked/ratings.js'
import { readRankedSettings } from '../ranked/config.js'
import { randomUUID } from 'node:crypto'
import { digest, token } from './tokens.js'
import type { Sql, TransactionSql } from 'postgres'
import {
  achievements,
  duelConfig,
  fieldLimits,
  fieldRewards,
  cosmeticCatalog,
  cosmeticsById,
  dailyMissions,
  progressionRules as rules,
  type Appearance,
  type MissionId,
} from '@mutant-io/game-config'
import type { GuestProfile, LifeStats } from '@mutant-io/shared'
import {
  AccountError,
  type CompetitiveReceipt,
  type LifeReceipt,
  type ProgressRepository,
} from './contracts.js'
import { migrate } from './schema.js'

const utcDay = (time: Date) => time.toISOString().slice(0, 10)
const expired = () => new AccountError(401, 'Guest session expired. Start a new guest to continue.')
async function lock(tx: TransactionSql, account: string, includeClosed = false) {
  const [owner] =
    await tx`select coins, crystals,closed_at from profiles where id=${account} for update`
  if (!owner || (owner.closed_at && !includeClosed)) throw expired()
  return owner
}
async function changeBalance(
  tx: TransactionSql,
  account: string,
  currency: 'coins' | 'crystals',
  amount: number,
  reason: string,
  source: string,
) {
  if (!amount) return
  const added =
    await tx`insert into currency_ledger(account,currency,amount,reason,source_event,idempotency_key)
    values (${account},${currency},${amount},${reason},${source},${reason + '/' + source})
    on conflict (account,idempotency_key) do nothing returning entry`
  if (added.length)
    await tx`update profiles set ${tx(currency)}=${tx(currency)}+${amount} where id=${account}`
}
async function appearance(tx: TransactionSql, account: string): Promise<Appearance> {
  const rows = await tx`select slot,item from equipment where account=${account}`
  return Object.fromEntries(rows.map((row) => [row.slot, row.item]))
}
async function daily(
  tx: TransactionSql,
  account: string,
  day: string,
): Promise<Record<MissionId, number>> {
  const [r] =
    await tx`select coalesce(sum(humans),0)::int as hunt, coalesce(sum(seconds),0)::int as survive,
    coalesce(sum(events),0)::int as event, coalesce(max(peak),0)::int as grow,
    (select count(distinct s)::int from life_receipts, unnest(species) s where account=${account} and day=${day}) as adapt
    from life_receipts where account=${account} and day=${day}`
  return { hunt: r!.hunt, survive: r!.survive, event: r!.event, grow: r!.grow, adapt: r!.adapt }
}
async function validatedStats(tx: TransactionSql, account: string) {
  const [s] = await tx`select count(*)::int as lives, coalesce(sum(seconds),0)::int as seconds,
        coalesce(sum(food),0)::int as food, coalesce(sum(humans),0)::int as humans,
        coalesce(sum(bots),0)::int as bots, coalesce(sum(events),0)::int as events,
        coalesce(max(peak),0)::int as peak, coalesce(max(seconds),0)::int as "bestSeconds", min(rank) as "bestRank",coalesce(max(best_streak),0)::int as "bestStreak",coalesce(max(best_multi),0)::int as "bestMulti",coalesce(sum(escapes),0)::int as escapes,
        (coalesce(sum(xp),0)+(select coalesce(sum(xp),0) from mission_claims where account=${account})+(select coalesce(sum(xp),0) from survival_awards where account=${account} and not reversed))::int as xp
        from life_receipts where account=${account}`
  const { xp, ...stats } = s as LifeStats & { xp: number }
  return {
    xp,
    stats,
    level: 1 + Math.floor(xp / rules.xpPerLevel),
    equipped: await appearance(tx, account),
    achievements: achievements.filter((a) => (stats[a.metric] ?? 0) >= a.target).map((a) => a.id),
  }
}
export class PostgresProgress implements ProgressRepository {
  readonly rankings: SeasonalRatings
  private migration: Promise<void> | undefined
  constructor(
    readonly sql: Sql,
    readonly developmentGrants = false,
    private now = () => new Date(),
    rankedSettings = readRankedSettings(),
  ) {
    this.rankings = new SeasonalRatings(sql, rankedSettings)
  }
  ready() {
    return (this.migration ??= migrate(this.sql).catch((error: unknown) => {
      this.migration = undefined
      throw error
    }))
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
    return issued
  }
  async authenticate(secret: string | undefined) {
    if (!secret || !/^[0-9a-f]{64}$/.test(secret)) throw expired()
    await this.ready()
    const [row] = await this
      .sql`select account from guest_sessions where digest=${digest(secret)} and expires_at>${this.now()}`
    if (!row) throw expired()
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
        appearance: await appearance(tx, account),
      }
    })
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
  async profile(account: string): Promise<GuestProfile> {
    await this.ready()
    return this.sql.begin('isolation level repeatable read read only', async (tx) => {
      const [p] =
        await tx`select coins,crystals from profiles where id=${account} and closed_at is null`
      if (!p) throw expired()
      const publicStats = await validatedStats(tx, account)
      const day = utcDay(this.now())
      const progress = await daily(tx, account, day)
      const claims =
        await tx`select mission from mission_claims where account=${account} and day=${day}`
      const inventory = await tx`select item from inventory where account=${account} order by item`
      const listings =
        await tx`select id, price, rarity from cosmetic_catalog where currency='coins'`
      const catalog = cosmeticCatalog.flatMap((design) => {
        const item = listings.find((row) => row.id === design.id)
        return item ? [{ ...design, price: item.price, rarity: item.rarity }] : []
      })
      return {
        catalog,
        day,
        ...publicStats,
        coins: p.coins,
        crystals: p.crystals,
        owned: inventory.map((i) => String(i.item)),
        missions: dailyMissions.map((m) => ({
          id: m.id,
          progress: Math.min(m.target, progress[m.id]),
          claimed: claims.some((c) => c.mission === m.id),
        })),
        developmentGrants: this.developmentGrants,
      }
    })
  }
  async record(life: LifeReceipt) {
    const day = utcDay(life.endedAt),
      r = rules.xp
    await this.transact(async (tx) => {
      const owner = await lock(tx, life.account, true)
      if (owner.closed_at) return
      if (life.mode === 'private') {
        await tx`insert into private_lives(id,account,ended_at,seconds,peak,humans,bots,rank,species,mutations,abilities,cause)
          values(${life.id},${life.account},${life.endedAt},${life.seconds},${life.peak},${life.humans},${life.bots},${life.rank},
          ${life.species}::text[],${life.mutations ?? null}::text[],${life.abilities ? tx.json(life.abilities) : null},${life.cause ?? null}) on conflict(id) do nothing`
        return
      }
      if ((await tx`select 1 from life_receipts where id=${life.id}`).length) return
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
      const active = life.food > 0 || life.humans + life.bots + life.events + species.length > 0
      const earned = active
        ? Math.floor(life.seconds / r.survivalInterval) +
          Math.floor(life.food / r.foodInterval) +
          life.humans * r.human +
          life.bots * r.bot +
          species.length * r.species +
          life.events * r.event
        : 0
      const xp = Math.max(0, Math.min(earned + bonusXp, rules.dailyGameplayXp - used!.xp))
      const coins = Math.max(
        0,
        Math.min(
          Math.floor(earned / rules.xpPerCoin) + bonusCoins,
          rules.dailyGameplayCoins - used!.coins,
        ),
      )
      const saved =
        await tx`insert into life_receipts(id,account,ended_at,day,seconds,food,humans,bots,peak,rank,events,species,xp,coins,ability_casts,first_evolution_seconds,best_streak,best_multi,escapes,cause,abilities,mutations)
        values(${life.id},${life.account},${life.endedAt},${day},${life.seconds},${life.food},${life.humans},${life.bots},${life.peak},${life.rank},${life.events},${species}::text[],${xp},${coins},${life.abilityCasts ?? null},${life.firstEvolutionSeconds ?? null},${life.bestStreak ?? null},${life.bestMulti ?? null},${life.escapes ?? null},${life.cause ?? null},${life.abilities ? tx.json(life.abilities) : null},${life.mutations ?? null}::text[])
        on conflict(id) do nothing returning id`
      if (saved.length)
        await changeBalance(tx, life.account, 'coins', coins, 'public-life', life.id)
    })
  }
  async buy(account: string, id: string) {
    if (!cosmeticsById.has(id)) throw new AccountError(400, 'Unknown cosmetic.')
    await this.transact(async (tx) => {
      const owner = await lock(tx, account)
      const [item] = await tx`select price,currency from cosmetic_catalog where id=${id}`
      if (!item || item.currency !== 'coins') throw new AccountError(409, 'Item unavailable.')
      if ((await tx`select 1 from inventory where account=${account} and item=${id}`).length) return
      if (owner.coins < item.price) throw new AccountError(409, 'Insufficient coins.')
      await changeBalance(tx, account, 'coins', -item.price, 'cosmetic-purchase', id)
      await tx`insert into inventory(account,item) values(${account},${id})`
    })
  }
  async equip(account: string, id: string, clear: boolean) {
    const item = cosmeticsById.get(id)
    if (!item) throw new AccountError(400, 'Unknown cosmetic.')
    return this.transact(async (tx) => {
      await lock(tx, account)
      if (!(await tx`select 1 from inventory where account=${account} and item=${id}`).length)
        throw new AccountError(403, 'Own this cosmetic before equipping it.')
      if (clear) await tx`delete from equipment where account=${account} and item=${id}`
      else
        await tx`insert into equipment(account,slot,item) values(${account},${item.slot},${id})
        on conflict(account,slot) do update set item=excluded.item`
      return appearance(tx, account)
    })
  }
  async claim(account: string, day: string, id: string) {
    const mission = dailyMissions.find((m) => m.id === id)
    if (!mission || day !== utcDay(this.now()))
      throw new AccountError(409, 'Daily missions changed. Refresh the collection.')
    await this.transact(async (tx) => {
      await lock(tx, account)
      if ((await daily(tx, account, day))[mission.id] < mission.target)
        throw new AccountError(409, 'Mission is still in progress.')
      const saved =
        await tx`insert into mission_claims(account,day,mission,xp) values(${account},${day},${id},${mission.xp})
        on conflict do nothing returning mission`
      if (saved.length)
        await changeBalance(tx, account, 'coins', mission.coins, 'mission', day + '/' + id)
    })
  }
  async grantCrystals(account: string) {
    if (!this.developmentGrants) throw new AccountError(404, 'Unknown account action.')
    await this.transact(async (tx) => {
      await lock(tx, account)
      await changeBalance(
        tx,
        account,
        'crystals',
        rules.devCrystals,
        'development-grant',
        utcDay(this.now()),
      )
    })
  }
}
