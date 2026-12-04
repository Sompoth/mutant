#!/bin/sh
# Restore a previously verified release checkpoint to a fresh disposable database on the game host.
set -eu
umask 077
root=/opt/mutant-io
checkpoint=$(realpath "$1")
[ "$(dirname "$checkpoint")" = "$root/backups" ] || exit 2
cd "$checkpoint"
sha256sum -c SHA256SUMS
release=$(cat "$root/current-release")
compose() { RELEASE="$release" docker compose -p mutant-io --env-file "$root/production.env" -f "$root/releases/$release/compose.production.yaml" "$@"; }
scratch=stage9_restore_$(date -u +%Y%m%d%H%M%S)_$$
compose exec -T db createdb -U mutant "$scratch"
cleanup() { compose exec -T db dropdb -U mutant "$scratch"; }
trap cleanup EXIT
compose exec -T db pg_restore --exit-on-error --no-owner -U mutant -d "$scratch" < progression.dump
compose exec -T db psql -X -v ON_ERROR_STOP=1 -U mutant -d "$scratch" <<'SQL'
select max(version) as restored_schema from schema_versions;
do $$ begin
  if exists(select 1 from profiles p where
    p.coins <> (select coalesce(sum(amount),0) from currency_ledger l where l.account=p.id and l.currency='coins')
    or p.crystals <> (select coalesce(sum(amount),0) from currency_ledger l where l.account=p.id and l.currency='crystals'))
  then raise exception 'Currency ledger mismatch in restored database'; end if;
end $$;
SQL
printf 'Restored checkpoint and reconciled both currencies.\n'
