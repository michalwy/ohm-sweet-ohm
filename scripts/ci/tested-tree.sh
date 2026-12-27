#!/usr/bin/env bash
#
# Has a green CI run already tested this very tree? `main` asks before it runs the suites, so that it
# does not repeat what a pull request has just shown, and a release asks before anything else
# (docs/agents/testing.md § One test per tree, docs/agents/release-versioning.md § The release gate).
#
#   scripts/ci/tested-tree.sh find <tree>     looks once: which run tested it?
#   scripts/ci/tested-tree.sh gate <commit>   what release.yml calls: refuses a commit whose run on
#                                             `main` is red or still going, then does the same as `find`
#   scripts/ci/tested-tree.sh wait <commit>   waits for `main`'s run to end, then does the same as
#                                             `gate`: for whoever cuts the release, before the
#                                             dispatch. Never for a workflow: no job waits for a run
#
# Every CI run keeps the artifact `tested-tree-<tree>`, named after what it checked out. For a pull
# request that is its merge with `main` at that moment, not the branch's head. The artifact only says
# where to look; what counts is the run it belongs to:
#   - it is a run of ci.yml and it is green;
#   - it is `main`'s own push, or a pull request from a branch of this repository. A fork's does not
#     count: after one, `main` runs everything;
#   - every suite in it really ran and succeeded. The suites are the required checks of
#     `.github/rulesets/main.json`, without the one that only a pull request has.
#
# One line, and an exit status:
#   0  tested      GITHUB_OUTPUT gets `tested=true`
#   0  not tested  nobody knows, and the line says why: the suites have to run. `tested=false`
#   1  refused     (`gate`, `wait`) the run on `main` is red or still going, or could not be read
#   2  timeout     (`wait`) still going after WAIT_TIMEOUT seconds; what then:
#                  docs/agents/merge-checklist.md § 1
#
# Environment: R (`repos/<owner>/<name>`, default this repository), GH_TOKEN (actions and contents,
# read), RULESET (default .github/rulesets/main.json), WAIT_INTERVAL (default 30), WAIT_TIMEOUT
# (default 540: it ends before the 10 minutes one command of a session may take).
set -euo pipefail
shopt -s inherit_errexit

usage="usage: scripts/ci/tested-tree.sh find <tree> | gate|wait <commit> (all forty characters)"
command=${1:?$usage}
object=${2:?$usage}
R=${R:-repos/michalwy/ohm-sweet-ohm}
root=$(cd "$(dirname "$0")/../.." && pwd)
ruleset=${RULESET:-$root/.github/rulesets/main.json}

fail() {
  echo "::error::$*" >&2
  exit 1
}

answer() {
  echo "tested=$1" >>"${GITHUB_OUTPUT:-/dev/null}"
  echo "$2"
  exit 0
}

[[ "$command" =~ ^(find|gate|wait)$ && "$object" =~ ^[0-9a-f]{40}$ ]] || fail "$usage"

suites=$(jq -c '[.rules[] | select(.type == "required_status_checks")
  | .parameters.required_status_checks[].context | select(. != "Closing reference check")]
  | if length > 0 then . else error("none") end' "$ruleset") || fail "cannot read the suites from $ruleset"

# The newest push run on `main` for the commit; nothing when there is none.
main_run() {
  gh api "$R/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=$object" \
    --jq '.workflow_runs | max_by(.id) // empty | "\(.id) \(.status) \(.conclusion)"' ||
    fail "could not read main's CI run for $object"
}

if [ "$command" = find ]; then
  tree=$object
else
  started=$SECONDS
  while :; do
    line=$(main_run)
    read -r id status conclusion <<<"$line" || true
    [ "$command" = wait ] && [ -n "$id" ] && [ "$status" != completed ] || break
    if [ $((SECONDS - started)) -ge "${WAIT_TIMEOUT:-540}" ]; then
      echo "timeout $object: main's run $id is still $status"
      exit 2
    fi
    sleep "${WAIT_INTERVAL:-30}"
  done
  if [ -n "$id" ]; then
    [ "$status" = completed ] ||
      fail "main's run $id for $object is still $status. Nothing was released: wait for it with 'scripts/ci/tested-tree.sh wait $object', then dispatch again"
    # Cancelled says nothing about the commit: a later push to `main` cancels a run.
    case "$conclusion" in
      success | cancelled) ;;
      *) fail "main's run $id for $object is $conclusion: nothing is released from it" ;;
    esac
  fi
  tree=$(gh api "$R/git/commits/$object" --jq .tree.sha) || fail "could not read the tree of $object"
fi

# From here on a failed read is no reason to stop: the suites run, and that is always right.
runs=$(gh api "$R/actions/artifacts?name=tested-tree-$tree&per_page=100" \
  --jq '[.artifacts[] | select(.expired | not) | .workflow_run.id] | unique | reverse | .[0:10][]') ||
  answer false "not tested $tree: could not look for its runs"

why="no run has had this tree"
for run in $runs; do
  about=$(gh api "$R/actions/runs/$run" \
    --jq '"\(.path) \(.conclusion) \(.event) \(.head_branch) \(.head_repository.full_name)"') || about=""
  case "$about" in
    ".github/workflows/ci.yml success pull_request "*" ${R#repos/}") ;;
    ".github/workflows/ci.yml success push main ${R#repos/}") ;;
    *) why="run $run does not count (${about:-could not be read})"; continue ;;
  esac
  missing=$(gh api --paginate "$R/actions/runs/$run/jobs?per_page=100" |
    jq -rs --argjson suites "$suites" \
      '$suites - [.[].jobs[] | select(.conclusion == "success") | .name] | join(", ")') ||
    missing="could not be read"
  [ -z "$missing" ] && answer true "tested $tree: run $run is green, every suite ran"
  why="run $run did not run every suite ($missing)"
done
answer false "not tested $tree: $why"
