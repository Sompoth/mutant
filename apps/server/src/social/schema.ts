/** Additive migrations. Economy and authenticated identities share the original profile UUID. */
export const socialMigrations = [
  [
    6,
    `
alter table profiles add column closed_at timestamptz;
alter table guest_sessions add column authenticated_at timestamptz;
create index sessions_account on guest_sessions(account);
create index sessions_expiry on guest_sessions(expires_at);
create table identities (
 account uuid primary key references profiles, email text not null unique,
 password_hash text, google_sub text unique, verified_at timestamptz not null default now(),
 check(password_hash is not null or google_sub is not null)
);
create table auth_challenges (
 digest text primary key, account uuid not null references profiles, purpose text not null,
 email text, verifier text, session_digest text references guest_sessions(digest) on delete cascade,
 expires_at timestamptz not null
);
create index challenge_expiry on auth_challenges(expires_at);
create index challenge_owner on auth_challenges(account,purpose);
create table request_limits (bucket text primary key, uses int not null, expires_at timestamptz not null);
create index limit_expiry on request_limits(expires_at);
create table social_players (
 account uuid primary key references profiles, username text unique, label text not null default 'Field guest',
 avatar text not null default 'protoform', visibility text not null default 'private' check(visibility in ('public','friends','private')),
 restricted boolean not null default false,show_presence boolean not null default true, accept_requests boolean not null default true
);
create index social_search on social_players(username text_pattern_ops);
create table entitlement_grants (
 source uuid primary key, account uuid not null references profiles, product text not null,
 starts_at timestamptz not null, ends_at timestamptz, reason text not null,
 check(ends_at is null or ends_at>starts_at)
);
create index entitlement_owner on entitlement_grants(account,product);
create trigger immutable_entitlements before update or delete or truncate on entitlement_grants
for each statement execute function reject_ledger_change();
`,
  ],
  [
    7,
    `
alter table life_receipts add column cause text, add column abilities jsonb, add column mutations text[];
create index life_history on life_receipts(account,ended_at desc,id desc);
create table private_lives(
 id uuid primary key, account uuid not null references profiles, ended_at timestamptz not null,
 seconds int not null, peak int not null, humans int not null, bots int not null, rank int,
 species text[] not null, mutations text[], abilities jsonb, cause text
);
create index private_history on private_lives(account,ended_at desc,id desc);
create view match_history as
 select id,account,ended_at,seconds,peak,humans,bots,rank,species,mutations,abilities,cause,
 xp,coins,'public'::text as mode,ability_casts from life_receipts
 union all select id,account,ended_at,seconds,peak,humans,bots,rank,species,mutations,abilities,cause,
 0,0,'private'::text,null::int from private_lives;
create table relations (
 a uuid not null references social_players on delete cascade,b uuid not null references social_players on delete cascade,
 requester uuid not null, accepted boolean not null default false,primary key(a,b),
 check(a<b and requester in(a,b))
);
create index relations_recipient on relations(b);
create table blocks (
 actor uuid not null references social_players on delete cascade,target uuid not null references social_players on delete cascade,
 primary key(actor,target),check(actor<>target)
);
create index blocked_target on blocks(target);
create table social_groups (
 id uuid primary key,kind text not null check(kind in('party','clan')),name text,tag text,
 unique(kind,id),check((kind='party' and name is null and tag is null) or (kind='clan' and name is not null and tag is not null))
);
create unique index clan_name on social_groups(lower(name));create unique index clan_tag on social_groups(tag);
create table group_members (
 kind text not null,group_id uuid not null,account uuid not null references social_players on delete cascade,
 role text not null check(role in('leader','officer','member')),ready boolean not null default false,ready_until timestamptz,
 joined_at timestamptz not null default now(),primary key(kind,account),unique(group_id,account),
 foreign key(kind,group_id) references social_groups(kind,id) on delete cascade
);
create unique index group_lead on group_members(group_id) where role='leader';
create table group_offers (
 group_id uuid not null references social_groups on delete cascade,target uuid not null references social_players on delete cascade,
 sender uuid not null references social_players on delete cascade,application boolean not null,
 expires_at timestamptz not null,primary key(group_id,target)
);
create index offered_player on group_offers(target,expires_at);
create table social_notices (
 id bigint generated always as identity primary key,recipient uuid not null references social_players on delete cascade,
 actor uuid references social_players on delete cascade,kind text not null,created_at timestamptz not null default now(), seen boolean not null default false
);
create index notice_inbox on social_notices(recipient,id desc);
create table player_reports (
 id uuid primary key,actor uuid not null references profiles,target uuid not null references profiles,
 reason text not null,day date not null default current_date,status text not null default 'open' check(status in('open','dismiss','restrict','restore')),reviewed_at timestamptz,
 unique(actor,target,day),check(actor<>target)
);create index report_review on player_reports(status,day);
`,
  ],
] as const
