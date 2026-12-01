#!/bin/sh
# Execute only in the disposable verification project's PostgreSQL container.
set -eu
umask 077
name="mutant_restore_check_$$"
dump=$(mktemp /tmp/mutant-restore-XXXXXX)
createdb -U mutant "$name"
cleanup() { dropdb -U mutant "$name"; rm -f "$dump"; }
trap cleanup EXIT
pg_dump -U mutant -d mutant -Fc -f "$dump"
pg_restore -U mutant -d "$name" --exit-on-error --no-owner "$dump"
sql="select (select count(*) from schema_versions), (select count(*) from life_receipts), (select count(*) from equipment where item='tidal-ink'), (select count(*) from profiles p where p.coins<>(select coalesce(sum(amount),0) from currency_ledger l where l.account=p.id and currency='coins'))"
result=$(psql -X -U mutant -d "$name" -Atc "$sql")
printf 'Restored migration versions | lives | equipped Tidal Ink | ledger mismatches: %s\n' "$result"
psql -X -v ON_ERROR_STOP=1 -U mutant -d "$name" -c "do \$\$ begin if not exists(select 1 from life_receipts) or not exists(select 1 from equipment where item='tidal-ink') or exists(select 1 from profiles p where p.coins<>(select coalesce(sum(amount),0) from currency_ledger l where l.account=p.id and currency='coins')) then raise exception 'Restored progression verification failed'; end if; end \$\$;"
