# Sourced by the stand-ins for `gh` and `docker` beside it (../release-repeat.test.ts): what GitHub and
# the registry remember is a directory, $WORLD. $LOSE says when the machine is lost, `before N` or
# `after N`, the N-th write of this attempt. From then on nothing gets through until the next one.
set -euo pipefail

[ ! -e "$WORLD/lost" ] || exit 137

lose() {
  touch "$WORLD/lost"
  exit 137
}

# write <command...>: does it, unless the machine is lost right before.
write() {
  local n
  n=$(($(cat "$WORLD/writes") + 1))
  echo "$n" >"$WORLD/writes"
  [ "$LOSE" != "before $n" ] || lose
  "$@"
  [ "$LOSE" != "after $n" ] || lose
}

store() { printf '%s\n' "$2" >"$WORLD/$1"; }

unexpected() {
  echo "stand-in: unexpected call: $*" >&2
  exit 97
}
