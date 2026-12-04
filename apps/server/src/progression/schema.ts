import { readFileSync } from 'node:fs'
import postgres, { type Sql } from 'postgres'
import { cosmeticCatalog } from '@mutant-io/game-config'

import { rankedSchema } from '../ranked/schema.js'
import { socialMigrations } from '../social/schema.js'

export const localDatabase = 'postgresql://mutant:mutant_local@127.0.0.1:15432/mutant'
export function connectDatabase(url?: string, schema = 'public') {
  const connection = new URL(url || process.env.DATABASE_URL || localDatabase)
  if (!url && process.env.DATABASE_PASSWORD_FILE)
    connection.password = readFileSync(process.env.DATABASE_PASSWORD_FILE, 'utf8').trim()
  return postgres(connection.href, {
    max: 6,
    connect_timeout: 3,
    idle_timeout: 20,
    onnotice: () => {},
    connection: { search_path: schema, timezone: 'UTC', statement_timeout: 6000 },
  })
}

const initial = `
create table profiles (
  id uuid primary key, created_at timestamptz not null default now(),
  coins integer not null default 0 check (coins >= 0),
  crystals integer not null default 0 check (crystals >= 0)
);
create table guest_sessions (
  digest text primary key, account uuid not null references profiles, expires_at timestamptz not null
);
create table arena_tickets (
  digest text primary key, session_digest text not null references guest_sessions on delete cascade,
  expires_at timestamptz not null
);
create index arena_ticket_expiry on arena_tickets(expires_at);
create table cosmetic_catalog (
  id text primary key, slot text not null, rarity text not null,
  price integer not null check (price >= 0), currency text not null check (currency = 'coins'),
  unique(id,slot)
);
create table inventory (
  account uuid not null references profiles, item text not null references cosmetic_catalog,
  primary key (account,item)
);
create table equipment (
  account uuid not null, slot text not null, item text not null,
  primary key (account,slot), foreign key (account,item) references inventory,
  foreign key (item,slot) references cosmetic_catalog(id,slot)
);
create table currency_ledger (
  entry bigint generated always as identity primary key,
  account uuid not null references profiles, reason text not null, amount integer not null check(amount <> 0),
  currency text not null check(currency in ('coins','crystals')), recorded_at timestamptz not null default now(),
  source_event text not null, idempotency_key text not null, unique(account,idempotency_key)
);
create function reject_ledger_change() returns trigger language plpgsql as $$
begin raise exception 'Ledger is append only'; end $$;
create trigger immutable_currency_ledger before update or delete or truncate on currency_ledger
for each statement execute function reject_ledger_change();
create table life_receipts (
  id uuid primary key, account uuid not null references profiles, ended_at timestamptz not null, day date not null,
  seconds integer not null, food integer not null, humans integer not null, bots integer not null,
  peak integer not null, rank integer, events integer not null, species text[] not null,
  xp integer not null, coins integer not null
);
create index life_account_day on life_receipts(account,day);
create table mission_claims (
  account uuid not null references profiles, day date not null, mission text not null,
  xp integer not null, primary key(account,day,mission)
);`
export async function migrate(sql: Sql) {
  await sql.begin(async (tx) => {
    // Keep the established public lock during rolling upgrades. Independent schemas migrate separately.
    await tx`select pg_advisory_xact_lock(case when current_schema() = 'public' then 64926081::bigint
      else hashtextextended('mutant-migration/' || current_schema(), 64926081) end)`
    await tx`create table if not exists schema_versions (version integer primary key, applied_at timestamptz not null default now())`
    const versions = await tx<{ version: number }[]>`select version from schema_versions`
    if (!versions.some((row) => row.version === 1)) {
      await tx.unsafe(initial)
      for (const item of cosmeticCatalog) {
        await tx`insert into cosmetic_catalog(id,slot,rarity,price,currency) values
        (${item.id},${item.slot},${item.rarity},${item.price},'coins')`
      }
      await tx`insert into schema_versions(version) values (1)`
    }
    if (!versions.some((row) => row.version === 2)) {
      await tx`create table playtest_visits (
        id uuid primary key, day date not null default (now() at time zone 'UTC')::date,
        cohort text not null check (cohort in ('public','internal')),
        seen integer not null, seconds integer not null
      )`
      await tx`create index playtest_day on playtest_visits(day)`
      await tx`insert into schema_versions(version) values (2)`
    }
    if (!versions.some((row) => row.version === 3)) {
      await tx`alter table life_receipts add column ability_casts integer, add column first_evolution_seconds integer`
      await tx`insert into schema_versions(version) values (3)`
    }
    if (!versions.some((row) => row.version === 4)) {
      await tx`create table field_grants(source uuid primary key, account uuid not null references profiles, day date not null, role text not null, pair_key text not null, unique(day,pair_key))`
      await tx`create index field_daily on field_grants(account,day)`
      await tx`insert into schema_versions(version) values(4)`
    }
    if (!versions.some((row) => row.version === 5)) {
      await tx`alter table life_receipts add column best_streak integer,add column best_multi integer,add column escapes integer`
      await tx`insert into schema_versions(version) values(5)`
    }
    for (const [version, ddl] of socialMigrations) {
      if (versions.some((entry) => entry.version === version)) continue
      await tx.unsafe(ddl)
      await tx`insert into schema_versions(version) values(${version})`
    }
    if (!versions.some((row) => row.version === 8)) {
      await tx`alter table profiles add column duel_rating integer`
      await tx`create table duel_results (
        id uuid primary key, first_account uuid not null references profiles, second_account uuid not null references profiles,
        first_score numeric not null check(first_score in (0, 0.5, 1)), first_rating integer not null, second_rating integer not null,
        check(first_account <> second_account))`
      await tx`insert into schema_versions(version) values (8)`
    }
    if (!versions.some((row) => row.version === 9)) {
      await tx.unsafe(rankedSchema)
      await tx`insert into schema_versions(version) values (9)`
    }
    if (!versions.some((row) => row.version === 10)) {
      await tx`alter table ranked_queue add column partner uuid references profiles`
      await tx`create table ranked_team_seats(match_id uuid not null references ranked_matches, account uuid not null references profiles,
        side smallint not null check(side in (1,2)), hold_until timestamptz, primary key(match_id,account))`
      await tx`create index ranked_team_opponents on ranked_team_seats(account,match_id)`
      await tx`insert into schema_versions(version) values (10)`
    }
    if (!versions.some((v) => v.version === 11)) {
      await tx`create table survival_seats(match_id uuid not null references ranked_matches, account uuid not null references profiles, place smallint check(place between 1 and 16), hold_until timestamptz, primary key(match_id,account))`
      await tx`create index survival_opponents on survival_seats(account,match_id)`
      await tx`create table survival_awards(match_id uuid not null, account uuid not null, day date not null, xp integer not null check(xp>0), reversed boolean not null default false, primary key(match_id,account),foreign key(match_id,account) references survival_seats)`
      await tx`create unique index survival_daily_xp on survival_awards(account,day) where not reversed`
      await tx`insert into schema_versions(version) values(11)`
    }
  })
}
export async function reconcile(sql: Sql) {
  return sql`select p.id as account, p.coins, p.crystals,
    coalesce(sum(amount) filter (where currency='coins'),0)::int as ledger_coins,
    coalesce(sum(amount) filter (where currency='crystals'),0)::int as ledger_crystals
    from profiles p left join currency_ledger l on p.id=l.account group by p.id
    having p.coins<>coalesce(sum(amount) filter(where currency='coins'),0)
        or p.crystals<>coalesce(sum(amount) filter(where currency='crystals'),0)`
}
