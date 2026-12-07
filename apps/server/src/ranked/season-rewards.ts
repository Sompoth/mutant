import type { Sql } from 'postgres'
import {
  rankedSeasonRewards as rules,
  ratingTier,
  type RankedSettings,
  type SeasonDefinition,
} from '@mutant-io/game-config'
import type { RankedSeasonReward } from '@mutant-io/shared'
import { changeBalance } from '../progression/ledger.js'
import type { SeasonDb } from '../progression/season-calendar.js'

/** Part of schema version 16. Both tables are append-only. */
export const rankedRewardSchema = `
create table ranked_season_settlements (
 season text not null references seasons, mode text not null, settled_at timestamptz not null,
 accounts integer not null, rewarded integer not null, primary key(season,mode)
);
create trigger immutable_ranked_settlements before update or delete or truncate on ranked_season_settlements
 for each statement execute function reject_ledger_change();
create table ranked_season_rewards (
 account uuid not null references profiles, season text not null, mode text not null, tier text not null,
 rating integer not null, matches integer not null, opponents integer not null, coins integer not null check(coins>=0),
 item text references cosmetic_catalog, settled_at timestamptz not null, primary key(account,season,mode),
 foreign key(season,mode) references ranked_season_settlements
);
create trigger immutable_ranked_rewards before update or delete or truncate on ranked_season_rewards
 for each statement execute function reject_ledger_change();
`

/**
 * Legitimate matches for one account in one season and mode: finished, never reversed, and at
 * most `perOpponentLimit` against the same opponents. Survival and team matches use every
 * opposing seat. Returns the counted matches and the distinct opponents among them.
 */
async function legitimate(db: SeasonDb, account: string, season: string, mode: string) {
  const rows = await db`select h.match_id, h.at,
      coalesce(
        nullif(array(select s.account::text from survival_seats s where s.match_id=h.match_id and s.account<>h.account order by 1), '{}'),
        nullif(array(select t.account::text from ranked_team_seats t join ranked_team_seats me on me.match_id=t.match_id and me.account=h.account
          where t.match_id=h.match_id and t.side<>me.side order by 1), '{}'),
        array(select case when m.a=h.account then m.b else m.a end::text from ranked_matches m where m.id=h.match_id)
      ) opponents
    from competitive_history h join ranked_matches m on m.id=h.match_id
    where h.account=${account} and h.season=${season} and h.mode=${mode} and h.reason in ('win','loss','draw')
      and m.phase='completed'
      and not exists(select 1 from competitive_history v where v.match_id=h.match_id and v.account=h.account and v.reason='reversal')
    order by h.seq`
  const perKey = new Map<string, number>(),
    opponents = new Set<string>()
  let matches = 0
  for (const r of rows) {
    const list = r.opponents as string[]
    const key = list.join(',')
    const n = perKey.get(key) ?? 0
    // Repeated games against the same opponents beyond the limit do not count toward rewards.
    if (n >= rules.perOpponentLimit) continue
    perKey.set(key, n + 1)
    matches++
    for (const o of list) opponents.add(o)
  }
  return { matches, opponents: opponents.size }
}

/**
 * Pays every ranked season reward for one ended season, once. A settlement row per mode is
 * inserted under an advisory lock, so concurrent settlers and restarts pay each account once.
 * Returns the number of rewards paid by this call.
 */
export async function settleRankedSeason(
  sql: Sql,
  season: SeasonDefinition,
  settings: RankedSettings,
  at: Date,
) {
  if (at.getTime() < Date.parse(season.endsAt) + rules.settleAfterMinutes * 60_000) return 0
  return sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtextextended('ranked-season-rewards/' || ${season.id}, 0))`
    const modes = await tx`select distinct mode from competitive_ratings r where season=${season.id}
      and not exists(select 1 from ranked_season_settlements s where s.season=r.season and s.mode=r.mode) order by mode`
    let paid = 0
    for (const { mode } of modes) {
      const ratings =
        await tx`select account,rating from competitive_ratings where season=${season.id} and mode=${mode} order by account`
      const rewards: {
        account: string
        tier: string
        rating: number
        matches: number
        opponents: number
        coins: number
        item: string | null
      }[] = []
      for (const r of ratings) {
        const { matches, opponents } = await legitimate(tx, r.account, season.id, mode)
        if (matches < rules.minimumMatches || opponents < rules.minimumOpponents) continue
        const tier = ratingTier(r.rating, matches, settings)
        const reward = rules.tiers[tier as keyof typeof rules.tiers]
        if (!reward) continue
        rewards.push({
          account: r.account,
          tier,
          rating: r.rating,
          matches,
          opponents,
          coins: reward.coins,
          item: reward.item,
        })
      }
      await tx`insert into ranked_season_settlements(season,mode,settled_at,accounts,rewarded)
        values(${season.id},${mode},${at},${ratings.length},${rewards.length})`
      for (const r of rewards) {
        await tx`select 1 from profiles where id=${r.account} for update`
        await tx`insert into ranked_season_rewards(account,season,mode,tier,rating,matches,opponents,coins,item,settled_at)
          values(${r.account},${season.id},${mode},${r.tier},${r.rating},${r.matches},${r.opponents},${r.coins},${r.item},${at})`
        await changeBalance(
          tx,
          r.account,
          'coins',
          r.coins,
          'ranked-season',
          season.id + '/' + mode,
        )
        // A badge already earned in another mode stays a single inventory item.
        if (r.item)
          await tx`insert into inventory(account,item) values(${r.account},${r.item}) on conflict do nothing`
        paid++
      }
    }
    return paid
  })
}

/** Settles every season whose ratings are final. Safe to call from every server process. */
export async function settleEndedSeasons(sql: Sql, settings: RankedSettings, at: Date) {
  const due =
    await sql`select definition from seasons s where ends_at<=${new Date(at.getTime() - rules.settleAfterMinutes * 60_000)}
    and exists(select 1 from competitive_ratings r where r.season=s.id
      and not exists(select 1 from ranked_season_settlements x where x.season=r.season and x.mode=r.mode))
    order by ends_at`
  let paid = 0
  for (const row of due) paid += await settleRankedSeason(sql, row.definition, settings, at)
  return paid
}

export async function rankedRewardsFor(
  db: SeasonDb,
  account: string,
  seasons: string[],
): Promise<RankedSeasonReward[]> {
  if (!seasons.length) return []
  const rows =
    await db`select * from ranked_season_rewards where account=${account} and season in ${db(seasons)} order by season,mode`
  return rows.map((r) => ({
    season: r.season,
    mode: r.mode,
    tier: r.tier,
    rating: r.rating,
    matches: r.matches,
    opponents: r.opponents,
    coins: r.coins,
    item: r.item,
    settledAt: new Date(r.settled_at).toISOString(),
  }))
}

/** Every reward has its ledger credit and badge. */
export async function reconcileRankedRewards(sql: SeasonDb) {
  return sql`select r.account,r.season,r.mode from ranked_season_rewards r
    where (r.coins>0 and not exists(select 1 from currency_ledger l where l.account=r.account and l.reason='ranked-season' and l.source_event=r.season||'/'||r.mode and l.amount=r.coins))
    or (r.item is not null and not exists(select 1 from inventory v where v.account=r.account and v.item=r.item))`
}
