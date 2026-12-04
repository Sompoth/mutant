export const rankedSchema = `
create table competitive_ratings (
 account uuid not null references profiles, mode text not null, season text not null, rating integer not null,
 wins integer not null default 0 check(wins>=0), losses integer not null default 0 check(losses>=0), draws integer not null default 0 check(draws>=0),
 primary key(account,mode,season)
);
create index competitive_ladder on competitive_ratings(mode,season,rating desc,account);
create table ranked_matches (
 id uuid primary key, mode text not null, season text not null, region text not null, host uuid not null,
 a uuid not null references profiles,b uuid not null references profiles, check(a<>b),
 phase text not null check(phase in ('ready','creating','reserved','playing','completed','void')),
 rules jsonb not null, deadline timestamptz not null,created_at timestamptz not null default now(), played_at timestamptz,
 room text, ended_at timestamptz, reason text,
 result_reason text check(result_reason in ('elimination','time-limit','forfeit')),
 departure text check(departure in ('left','grace-expired')),
 withdrawn uuid check(withdrawn in (a,b)), hold_until timestamptz
);
create index ranked_pair on ranked_matches(least(a,b),greatest(a,b),played_at desc);
create index ranked_withdrawal on ranked_matches(withdrawn,hold_until desc) where withdrawn is not null;
create index ranked_expiry on ranked_matches(deadline) where phase in ('ready','creating','reserved','playing');
create table ranked_queue (
 account uuid primary key references profiles, binding text not null, host uuid not null,
 mode text not null,season text not null, region text not null, rating integer not null, latency integer not null,
 joined_at timestamptz not null default now(), touched timestamptz not null default now(),
 match_id uuid references ranked_matches, accepted boolean not null default false, admitted boolean not null default false
);
create index ranked_waiting on ranked_queue(host,region,mode,season,joined_at) where match_id is null;
create index ranked_seats on ranked_queue(match_id);
create table competitive_history (
 seq bigint generated always as identity primary key, match_id uuid not null references ranked_matches,
 account uuid not null references profiles, mode text not null,season text not null,
 reason text not null check(reason in ('win','loss','draw','reversal')), before_rating integer not null,after_rating integer not null,
 from_tier text not null,to_tier text not null,k integer not null, at timestamptz not null default now(),
 unique(match_id,account,reason)
);
create unique index competitive_outcome on competitive_history(match_id,account) where reason<>'reversal';
create trigger immutable_competitive_history before update or delete or truncate on competitive_history
for each statement execute function reject_ledger_change();
create index competitive_recent on competitive_history(account,mode,season,seq desc);
insert into competitive_ratings(account,mode,season,rating,wins,losses,draws)
 select p.id,'ranked-duel','preseason',p.duel_rating,count(*) filter(where s.score=1),count(*) filter(where s.score=0),count(*) filter(where s.score=0.5)
 from profiles p left join (select first_account account,first_score score from duel_results union all select second_account,1-first_score from duel_results) s on s.account=p.id
 where p.duel_rating is not null group by p.id;
`
