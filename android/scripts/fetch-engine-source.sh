#!/usr/bin/env bash
# Fetches llama.cpp from the pin's repo (the TurboLLM fork, ADR-498) at the pin's commit and applies the pin's patches,
# in list order; the list is normally empty or absent (ADR-496 mechanism kept for emergencies).
#   fetch-engine-source.sh <pin.json> <dest> <patches-dir> [url]
# `url` defaults to https://github.com/<pin repo>.git; tests pass a local repository. Every patch is checked with
# `git apply --check` first, so a patch that no longer applies fails the build naming that patch file.
set -euo pipefail

die() { echo "::error::$*" >&2; exit 1; }

[ $# -ge 3 ] || die "usage: $0 <pin.json> <dest> <patches-dir> [url]"
pin=$1
dest=$2
patches_dir=$(cd "$3" && pwd)

pin_field() {
  node -e 'const p = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); const v = p[process.argv[2]]; console.log(Array.isArray(v) ? v.join("\n") : (v ?? ""))' "$pin" "$1"
}

repo=$(pin_field repo)
commit=$(pin_field commit)
[ -n "$commit" ] || die "$pin has no commit yet"
url=${4:-https://github.com/$repo.git}

rm -rf "$dest"
mkdir -p "$dest"
git -C "$dest" init -q
git -C "$dest" remote add origin "$url"
git -C "$dest" fetch -q --depth 1 origin "$commit"
git -C "$dest" checkout -q --detach FETCH_HEAD
[ "$(git -C "$dest" rev-parse HEAD)" = "$commit" ] || die "fetched $(git -C "$dest" rev-parse HEAD), expected $commit"

while IFS= read -r name; do
  [ -n "$name" ] || continue
  file=$patches_dir/$name
  [ -f "$file" ] || die "patch $name not found in $patches_dir"
  git -C "$dest" apply --check "$file" || die "patch $name does not apply to $repo@$commit"
  git -C "$dest" apply "$file"
  echo "applied $name"
done < <(pin_field patches)
echo "source ready: $repo@$commit in $dest"
