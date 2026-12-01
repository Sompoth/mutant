#!/bin/sh
# Run on the Linux host from an uploaded, revision-named release directory.
set -eu
umask 077
cd "$(dirname "$0")"
release_dir=$(pwd -P)
RELEASE=${release_dir##*/}
case "$RELEASE" in *[!0-9a-f]*|'') echo 'Release directory must be a Git commit.' >&2; exit 1;; esac
[ "${#RELEASE}" -eq 40 ] || exit 1
export RELEASE
root=$(dirname "$(dirname "$release_dir")")
envfile="$root/production.env"
[ -r "$envfile" ] || { echo 'Prepare production.env before activation.' >&2; exit 1; }
exec 9>"$root/deployment.lock"
flock -n 9 || { echo 'Another activation is running.' >&2; exit 1; }
sha256sum --check SHA256SUMS
docker load --input images.tar
for image in "mutant-io-server:$RELEASE" "mutant-io-edge:$RELEASE"; do
  [ "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image")" = "$RELEASE" ]
done
compose() { docker compose -p mutant-io --env-file "$envfile" -f "$release_dir/compose.production.yaml" "$@"; }
compose config --quiet
compose up -d --wait --wait-timeout 90 db
compose run --rm --no-deps -T server node apps/server/dist/progression/admin.js migrate
compose up -d --wait --wait-timeout 120
printf '%s\n' "$RELEASE" > "$root/.current-release.new"
mv -f "$root/.current-release.new" "$root/current-release"
compose ps
