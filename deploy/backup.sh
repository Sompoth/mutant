#!/bin/sh
# Run during a quiet period. Stopping the arena finalizes active lives.
set -eu
umask 077
cd "$(dirname "$0")"
release_dir=$(pwd -P)
root=$(dirname "$(dirname "$release_dir")")
RELEASE=${release_dir##*/}
export RELEASE
compose() { docker compose -p mutant-io --env-file "$root/production.env" -f "$release_dir/compose.production.yaml" "$@"; }
exec 9>"$root/deployment.lock"
flock -n 9 || { echo 'Another operational task is running.' >&2; exit 1; }
[ "$(cat "$root/current-release")" = "$RELEASE" ] || { echo 'Run the active release backup script.' >&2; exit 1; }
mkdir -p "$root/backups"
dest=$(mktemp -d "$root/backups/$(date -u +%Y%m%dT%H%M%SZ)-XXXXXX")
database=$(compose exec -T server node -p "new URL(process.env.DATABASE_URL).pathname.slice(1)")
compose stop -t 45 server
trap 'compose start server >&2' EXIT
compose exec -T db pg_dump -U mutant -d "$database" -Fc > "$dest/progression.dump"
compose run --rm --no-deps -T --entrypoint tar server -C /app/.receipts -cf - . > "$dest/receipts.tar"
compose exec -T db pg_restore -l < "$dest/progression.dump" > /dev/null
(cd "$dest" && sha256sum progression.dump receipts.tar > SHA256SUMS)
printf '%s\n' "$RELEASE" > "$dest/revision"
printf 'Backup: %s\n' "$dest"
