#!/usr/bin/env bash
#
# The version tag of a release: every step of `.github/workflows/release.yml` that touches it
# (docs/agents/release-versioning.md).
#
#   scripts/ci/release-tag.sh check  X.Y.Z <commit>   may this commit be released as X.Y.Z?
#   scripts/ci/release-tag.sh create X.Y.Z <commit>   makes the annotated tag, unless it is there
#   scripts/ci/release-tag.sh ci     X.Y.Z <commit>   runs CI on the tag, publishing, and waits for it
#
# **A version tag is permanent**: once made it is never moved and never deleted, whatever comes of
# it, and a ruleset holds everybody to that. So a tag whose CI run is red stays, without a Release:
#   - the same commit may be tried again under the same version, for a run that failed for a passing
#     reason. The release then goes on with the tag that is there;
#   - another commit, a fix, takes the next version. That leaves a gap in the numbers, which is fine.
#
# `ci` counts only a run that this call started, on this very commit, and it is green only when the
# job that publishes is. It writes `tag_run=<id>` to GITHUB_OUTPUT.
#
# Environment: R (`repos/<owner>/<name>`), GH_TOKEN (contents and actions, write), PUBLISH_INPUT (the
# input of ci.yml that turns publishing on), PUBLISH_JOB (the name of the job that publishes),
# POLL_SECONDS (between looks at the run, default 30).
set -euo pipefail
# Without it a failed read inside `$(…)` would pass for "there is no such tag".
shopt -s inherit_errexit

usage="usage: scripts/ci/release-tag.sh check|create|ci X.Y.Z <full commit sha>"
command=${1:?$usage}
version=${2:?$usage}
commit=${3:?$usage}
: "${R:?R is not set}"
tag="v$version"
poll=${POLL_SECONDS:-30}

fail() {
  echo "::error::$*" >&2
  exit 1
}

[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "version must be X.Y.Z, got '$version'"
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || fail "not a full commit: '$commit'"

# read_or_404 <path> <jq filter>: the answer; nothing when GitHub says there is no such thing. Any
# other failure is no answer and stops the release.
read_or_404() {
  local out errors
  errors=$(mktemp)
  if out=$(gh api "$1" --jq "$2" 2>"$errors"); then
    rm -f "$errors"
    printf '%s' "$out"
  elif grep -q 'HTTP 404' "$errors"; then
    rm -f "$errors"
  else
    cat "$errors" >&2
    rm -f "$errors"
    fail "could not read $1"
  fi
}

# The commit the tag names; nothing when there is no such tag.
tag_commit() {
  local object
  object=$(read_or_404 "$R/git/ref/tags/$tag" '"\(.object.type) \(.object.sha)"')
  case "$object" in
    "") ;;
    "tag "*) gh api "$R/git/tags/${object#tag }" --jq .object.sha ;;
    *) printf '%s' "${object#* }" ;;
  esac
}

# The newest dispatched CI run on the tag at this commit; 0 when there is none.
newest_run() {
  gh api "$R/actions/workflows/ci.yml/runs?branch=$tag&event=workflow_dispatch&head_sha=$commit" \
    --jq '[.workflow_runs[].id] | max // 0'
}

case "$command" in
  check | create)
    present=$(tag_commit)
    if [ -n "$present" ] && [ "$present" != "$commit" ]; then
      fail "tag $tag is there already, on $present. A version tag never moves: release $commit as the next version"
    fi
    if [ "$command" = check ]; then
      released=$(read_or_404 "$R/releases/tags/$tag" .tag_name)
      if [ -n "$released" ]; then
        fail "$tag is released already"
      elif [ -z "$present" ]; then
        echo "$tag is new."
      else
        echo "$tag is on this commit already and was not released: the release goes on with it."
      fi
    elif [ -n "$present" ]; then
      echo "$tag is on this commit already."
    else
      object=$(gh api -X POST "$R/git/tags" -f tag="$tag" -f message="$tag" -f object="$commit" -f type=commit --jq .sha)
      gh api -X POST "$R/git/refs" -f ref="refs/tags/$tag" -f sha="$object" --jq .ref
    fi
    ;;

  ci)
    : "${PUBLISH_INPUT:?PUBLISH_INPUT is not set}" "${PUBLISH_JOB:?PUBLISH_JOB is not set}"
    again="$tag stays, without a Release. Release the same commit again as $version, or a fix as the next version"

    before=$(newest_run)
    gh api -X POST "$R/actions/workflows/ci.yml/dispatches" -f ref="$tag" -f "inputs[$PUBLISH_INPUT]=true"
    id=0
    for _ in $(seq 1 30); do
      sleep "$((poll < 10 ? poll : 10))"
      id=$(newest_run) || id=0
      [ "$id" -le "$before" ] || break
    done
    [ "$id" -gt "$before" ] || fail "no CI run appeared for $tag on $commit. $again"
    echo "Tag run: https://github.com/${R#repos/}/actions/runs/$id"

    # A look that fails is not a result: the run goes on, and so does the wait (the job has a limit).
    while :; do
      if line=$(gh api "$R/actions/runs/$id" --jq '"\(.status) \(.conclusion)"'); then
        read -r status conclusion <<<"$line"
        [ "$status" != completed ] || break
      fi
      sleep "$poll"
    done
    published=$(gh api --paginate "$R/actions/runs/$id/jobs?per_page=100" |
      jq -rs --arg job "$PUBLISH_JOB" '[.[].jobs[] | select(.name == $job) | .conclusion] | last // "missing"')
    if [ "$conclusion" != success ] || [ "$published" != success ]; then
      fail "tag run $id is $conclusion ($PUBLISH_JOB: $published); nothing is released. $again"
    fi
    echo "Tag run $id: success, published."
    echo "tag_run=$id" >>"${GITHUB_OUTPUT:-/dev/null}"
    ;;

  *) fail "$usage" ;;
esac
