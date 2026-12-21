#!/bin/sh
# Dexter `react` check: ESLint with .dexter/quality/web/eslint.config.mjs on the given web UI files (paths relative
# to the repository root, as Dexter passes them). ESLint runs from turbollm/web, where it and its plugins are
# installed, so the config's `src/**` patterns match. Prints one unix-format line per finding with the file's
# absolute path.
set -e
root=$(cd "$(dirname "$0")/../../.." && pwd)
count=$#
for file do
  set -- "$@" "$root/$file"
done
shift "$count"
cd "$root/turbollm/web"
exec node_modules/.bin/eslint --config "$root/.dexter/quality/web/eslint.config.mjs" --format unix \
  --max-warnings 0 --no-warn-ignored "$@"
