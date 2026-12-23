#!/usr/bin/env bash
#
# Gives the images a release has built and checked their version: joins the two architectures under
# the release's tags (docs/agents/release-versioning.md). Nothing is built here.
#
#   scripts/ci/publish-image.sh <image> <directory> <tag>...
#
# `<directory>` has one empty file per architecture, named by the digest of what was built, without
# `sha256:`. Afterwards every tag must name one and the same list, and that list exactly the images
# behind those digests, for linux/amd64 and linux/arm64. Running it again changes nothing.
#
# Needs `docker buildx` and a login that may write the package.
set -euo pipefail
shopt -s inherit_errexit

usage="usage: scripts/ci/publish-image.sh <image> <directory> <tag>..."
image=${1:?$usage}
directory=${2:?$usage}
shift 2
[ $# -gt 0 ] || { echo "$usage" >&2; exit 1; }

fail() {
  echo "::error::$*" >&2
  exit 1
}

mapfile -t digests < <(cd "$directory" && ls)
[ ${#digests[@]} -eq 2 ] || fail "expected 2 digests (amd64, arm64), found ${#digests[@]}"
sources=()
for digest in "${digests[@]}"; do
  [[ "$digest" =~ ^[0-9a-f]{64}$ ]] || fail "not a digest: $digest"
  sources+=("$image@sha256:$digest")
done

# images_in <reference>: "<platform> <digest>" of each image in that list. The attestations of a build
# stand in it as unknown/unknown, and are not images.
images_in() {
  docker buildx imagetools inspect --raw "$1" |
    jq -r '.manifests[] | select(.platform.os != "unknown") | "\(.platform.os)/\(.platform.architecture) \(.digest)"'
}

checked=$(for source in "${sources[@]}"; do images_in "$source"; done | sort)
platforms=$(cut -d' ' -f1 <<<"$checked" | paste -sd,)
[ "$platforms" = "linux/amd64,linux/arm64" ] || fail "the digests are of [$platforms], expected linux/amd64,linux/arm64"

names=()
for tag in "$@"; do names+=(--tag "$image:$tag"); done
docker buildx imagetools create "${names[@]}" "${sources[@]}"

list=""
for tag in "$@"; do
  digest=$(docker buildx imagetools inspect --format '{{.Manifest.Digest}}' "$image:$tag")
  [ "${list:=$digest}" = "$digest" ] || fail "$image:$tag is $digest, but $image:$1 is $list"
done
published=$(images_in "$image:$1" | sort)
[ "$published" = "$checked" ] || fail "$image:$1 is not made of the images that were checked:"$'\n'"$published"$'\n'"checked:"$'\n'"$checked"
echo "published $image ($list) as $*"
echo "$published"
