#!/bin/sh
# Dexter `biome` check: Biome with .dexter/quality/web/biome.jsonc on the given files (paths relative to the
# repository root, as Dexter passes them). Biome runs from turbollm/, where it is installed: from the repository root
# it would also find turbollm/biome.jsonc and refuse two root configurations. Prints one GitHub-format line per
# finding, carrying the file's absolute path; warnings fail like errors. The configuration path stays relative:
# with an absolute one Biome 2.5.15 skips the project scan, and the type-aware rules (noFloatingPromises,
# noMisusedPromises) then report nothing.
set -e
root=$(cd "$(dirname "$0")/../../.." && pwd)
count=$#
for file do
  set -- "$@" "$root/$file"
done
shift "$count"
cd "$root/turbollm"
exec node_modules/.bin/biome lint --config-path ../.dexter/quality/web --reporter=github \
  --diagnostic-level=warn --error-on-warnings --max-diagnostics=none --no-errors-on-unmatched "$@"
