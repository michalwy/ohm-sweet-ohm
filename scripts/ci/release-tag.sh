#!/usr/bin/env bash
#
# The version tag of a release: every step of `.github/workflows/release.yml` that touches it
# (docs/agents/release-versioning.md).
#
#   scripts/ci/release-tag.sh check  X.Y.Z <commit>   may this commit be released as X.Y.Z?
#   scripts/ci/release-tag.sh create X.Y.Z <commit>   makes the annotated tag, unless it is there
#
# **A version tag is permanent**: once made it is never moved and never deleted, whatever comes of
# it, and a ruleset holds everybody to that. It is made last, when nothing can refuse the version any
# more. If the Release after it still fails:
#   - the same commit may be tried again under the same version. The release then goes on with the tag
#     that is there;
#   - another commit, a fix, takes the next version. That leaves a gap in the numbers, which is fine.
#
# **A version is not released once a higher one is published**: both commands refuse it, because a job of
# an old run can be repeated for 30 days, and would move `latest` back. A Release that is public already
# is done, whatever came after it.
#
# Environment: R (`repos/<owner>/<name>`), GH_TOKEN (contents, read; `create` writes).
set -euo pipefail
# Without it a failed read inside `$(…)` would pass for "there is no such tag".
shopt -s inherit_errexit

usage="usage: scripts/ci/release-tag.sh check|create X.Y.Z <full commit sha>"
command=${1:?$usage}
version=${2:?$usage}
commit=${3:?$usage}
: "${R:?R is not set}"
tag="v$version"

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

# The highest published version, as its tag; nothing when there is none. From the list and not from the
# "latest" mark, which says what was marked last. The newest hundred are enough: versions only go up.
highest_release() {
  local tags
  tags=$(gh api "$R/releases?per_page=100" --jq '.[] | select(.draft | not) | .tag_name') ||
    fail "could not read the releases"
  sed -nE '/^v[0-9]+\.[0-9]+\.[0-9]+$/p' <<<"$tags" | sort -V | tail -n1
}

case "$command" in
  check | create)
    present=$(tag_commit)
    if [ -n "$present" ] && [ "$present" != "$commit" ]; then
      fail "tag $tag is there already, on $present. A version tag never moves: release $commit as the next version"
    fi
    released=$(read_or_404 "$R/releases/tags/$tag" .tag_name)
    if [ -z "$released" ]; then
      highest=$(highest_release)
      if [ -n "$highest" ] && [ "$(printf '%s\n' "$tag" "$highest" | sort -V | tail -n1)" != "$tag" ]; then
        fail "$highest is published, and $tag is older: it is not released any more. Its number stays a gap"
      fi
    fi
    if [ "$command" = check ]; then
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

  *) fail "$usage" ;;
esac
