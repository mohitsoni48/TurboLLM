#!/bin/bash
# Usage: run-daemon.sh <logdir> <file>...   Runs each daemon test file in its own process (holding a heavy slot),
# one log per file, and appends "<file> exit <code> start end" to <logdir>/summary.txt.
LOGDIR=$1; shift
H=/private/tmp/claude-501/s/198593537894/scratchpad/heavy.sh
CORE=/private/tmp/claude-501/s/198593537894/scratchpad/corestub/core-stub.node
mkdir -p "$LOGDIR"
cd /Users/manish/Documents/TurboLLM/turbollm || exit 9
for f in "$@"; do
  log="$LOGDIR/$(echo "$f" | tr '/' '_').log"
  start=$(date +%H:%M:%S)
  $H env TURBOLLM_CORE_PATH=$CORE npx tsx --test --test-concurrency=1 --test-reporter=tap --test-timeout=300000 "$f" > "$log" 2>&1
  code=$?
  echo "$f exit $code $start $(date +%H:%M:%S)" >> "$LOGDIR/summary.txt"
done
echo DONE >> "$LOGDIR/summary.txt"
