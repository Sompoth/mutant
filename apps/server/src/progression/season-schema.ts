/** Existing receipts retain their original amounts. Migration grants permanent XP only. */
export const seasonSchema = `
create table seasons (
 id text primary key, starts_at timestamptz not null, ends_at timestamptz not null, claim_until timestamptz not null,
 definition jsonb not null, check(starts_at<ends_at and ends_at<=claim_until),
 exclude using gist (tstzrange(starts_at,ends_at,'[)') with &&)
);
create unique index season_starts on seasons(starts_at);
create index season_expiry on seasons(claim_until,ends_at);
create trigger immutable_seasons before update or delete or truncate on seasons for each statement execute function reject_ledger_change();
create table xp_events (
 entry bigint generated always as identity primary key, account uuid not null references profiles,
 season text references seasons, reason text not null, source_event text not null, idempotency_key text not null,
 permanent integer not null, seasonal integer not null, pass integer not null, occurred_at timestamptz not null,
 recorded_at timestamptz not null default now(), unique(account,idempotency_key), unique(account,reason,source_event),
 check(season is not null or (seasonal=0 and pass=0))
);
create index xp_account_day on xp_events(account,reason,occurred_at);
create index xp_qualified_finish on xp_events(account,season,source_event) where reason='ranked-match';
create table player_seasons (
 account uuid not null references profiles, season text not null references seasons, xp bigint not null default 0 check(xp>=0),
 pass_xp bigint not null default 0 check(pass_xp>=0), primary key(account,season)
);
create table season_weeks (
 account uuid not null references profiles, season text not null references seasons, week integer not null check(week>=0),
 food bigint not null, humans bigint not null, objectives bigint not null, primary key(account,season,week)
);
create table achievement_unlocks(account uuid not null references profiles,achievement text not null,source_event uuid not null references life_receipts,earned_at timestamptz not null,primary key(account,achievement));
create trigger immutable_achievement_unlocks before update or delete or truncate on achievement_unlocks for each statement execute function reject_ledger_change();
create table daily_earnings (account uuid not null references profiles, day date not null, mission text not null, season text not null references seasons, xp integer not null, coins integer not null, primary key(account,day,mission));
create index daily_season_earnings on daily_earnings(account,season,day);
create table season_claims (
 account uuid not null references profiles, season text not null references seasons, reward text not null,
 source_event text not null, xp integer not null, coins integer not null, claimed_at timestamptz not null,
 primary key(account,season,reward), unique(account,source_event)
);
alter table life_receipts add column active_seconds integer, add column objectives integer, add column credited_humans integer;
create table xp_opponents(account uuid not null references profiles, opponent uuid not null references profiles, day date not null, primary key(account,opponent,day), check(account<>opponent));
insert into xp_events(account,reason,source_event,idempotency_key,permanent,seasonal,pass,occurred_at)
 select account,'public-life',id::text,'public-life/'||id,xp,0,0,ended_at from life_receipts where xp<>0
 union all select account,'mission',day||'/'||mission,'mission/'||day||'/'||mission,xp,0,0,day::timestamp at time zone 'UTC' from mission_claims where xp<>0
 union all select account,'survival-placement',match_id::text,'survival-placement/'||match_id,xp,0,0,day::timestamp at time zone 'UTC' from survival_awards where not reversed;
create trigger immutable_xp before update or delete or truncate on xp_events for each statement execute function reject_ledger_change();
create trigger immutable_season_claims before update or delete or truncate on season_claims for each statement execute function reject_ledger_change();
`
