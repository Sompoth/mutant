#!/bin/sh
# Non-disruptive database checkpoint. Run on the existing game host before approval.
set -eu
umask 077
root=/opt/mutant-io
cd "$root"
RELEASE=$(cat current-release)
export RELEASE
compose() { docker compose -p mutant-io --env-file "$root/production.env" -f "$root/releases/$RELEASE/compose.production.yaml" "$@"; }
exec 9>"$root/deployment.lock"
flock -n 9 || { echo 'Deployment lock is in use.' >&2; exit 1; }
database=$(compose exec -T server node -p 'new URL(process.env.DATABASE_URL).pathname.slice(1)')
test -n "$database"
mkdir -p "$root/backups"
dest=$(mktemp -d "$root/backups/online-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXX")
compose exec -T db pg_dump --lock-wait-timeout=3s -U mutant -d "$database" -Fc > "$dest/progression.dump"
compose exec -T db pg_restore -l < "$dest/progression.dump" > /dev/null
printf '%s\n' "$RELEASE" > "$dest/revision"
(cd "$dest" && sha256sum progression.dump revision > SHA256SUMS && sha256sum -c SHA256SUMS)
printf 'Database checkpoint: %s\n' "$dest"
exit 0
