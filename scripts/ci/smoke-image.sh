#!/usr/bin/env bash
#
# Starts the container image the way an installation does and checks what docs/agents/deployment.md
# promises of it. The suites cannot see any of this: they run the sources, not the image.
#
#   scripts/ci/smoke-image.sh <image> [version]   the image, by tag or by digest, and the version it
#                                                 has to report (default `dev`)
#
#   - the migration step runs on an empty database and exits, and running it again changes nothing;
#   - the app becomes ready (/api/health/ready) on that database and serves its first page;
#   - the worker starts its queues;
#   - told to stop, the app and the worker end by themselves instead of being killed.
#
# Needs Docker. Everything it starts is on a network of its own and is removed at the end; the
# passwords are throwaway ones.
set -euo pipefail

image=${1:?usage: scripts/ci/smoke-image.sh <image> [version]}
version=${2:-dev}
name="oso-smoke-$$"

cleanup() {
  docker rm -f -v "$name-app" "$name-worker" "$name-db" >/dev/null 2>&1 || true
  docker network rm "$name" >/dev/null 2>&1 || true
}
trap cleanup EXIT

fail() {
  echo "FAIL $*" >&2
  for part in app worker; do
    docker container inspect "$name-$part" >/dev/null 2>&1 || continue
    echo "--- the $part's log" >&2
    docker logs --tail 50 "$name-$part" >&2 || true
  done
  exit 1
}

# until_true <seconds> <command...>
until_true() {
  local end=$((SECONDS + $1))
  shift
  until "$@"; do
    [ $SECONDS -lt $end ] || return 1
    sleep 1
  done
}

docker image inspect "$image" >/dev/null 2>&1 || docker pull --quiet "$image" >/dev/null || fail "no image $image"

reported=$(docker image inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$image" | sed -n 's/^OSO_VERSION=//p')
[ "$reported" = "$version" ] || fail "the image says it is '$reported', not '$version'"

docker network create "$name" >/dev/null
docker run -d --name "$name-db" --network "$name" --tmpfs /var/lib/postgresql \
  -e POSTGRES_USER=oso -e POSTGRES_PASSWORD=smoke_password -e POSTGRES_DB=ohm_sweet_ohm \
  postgres:18-alpine >/dev/null
# Over TCP: while the image sets the database up, the server listens on its socket only.
until_true 60 docker exec "$name-db" pg_isready -q -h 127.0.0.1 -U oso -d ohm_sweet_ohm || fail "the database did not start"

settings=(
  --network "$name"
  -e "DATABASE_URL=postgresql://oso:smoke_password@$name-db:5432/ohm_sweet_ohm?schema=public"
  -e BETTER_AUTH_URL=http://localhost:3000
  -e BETTER_AUTH_SECRET=smoke-test-throwaway-auth-secret-not-a-secret
)

for time in first second; do
  docker run --rm "${settings[@]}" "$image" pnpm migrate || fail "the migration step failed the $time time"
done

docker run -d --name "$name-app" "${settings[@]}" -p 127.0.0.1:0:3000 "$image" >/dev/null
docker run -d --name "$name-worker" "${settings[@]}" "$image" \
  node node_modules/tsx/dist/cli.mjs --tsconfig scripts/tsconfig.json scripts/workspace-deletion-worker.ts >/dev/null

published=$(docker port "$name-app" 3000/tcp | head -n1)
base="http://127.0.0.1:${published##*:}"
until_true 90 curl -fsS -o /dev/null "$base/api/health/ready" 2>/dev/null || fail "the app did not become ready"
code=$(curl -sS -L -o /dev/null -w '%{http_code}' "$base/sign-in")
[ "$code" = 200 ] || fail "the sign-in page answered $code"

worker_started() { grep -q '"event":"worker-started"' <<<"$(docker logs "$name-worker" 2>&1)"; }
until_true 60 worker_started || fail "the worker did not start"

# 0, or 143 from Next.js, which finishes the running requests and then ends with the signal's status.
# 137 would mean it had to be killed.
for part in app worker; do
  docker stop -t 30 "$name-$part" >/dev/null
  code=$(docker inspect -f '{{.State.ExitCode}}' "$name-$part")
  [ "$code" = 0 ] || [ "$code" = 143 ] || fail "the $part stopped with status $code"
done

echo "ok $image: version $reported, $(docker image inspect -f '{{.Os}}/{{.Architecture}}' "$image")"
