#!/bin/bash
# usage: run-daemon.sh <logdir> <listfile>   runs each test file in its own process, 2 at a time, under heavy.sh
LOGDIR=$1; LIST=$2
mkdir -p "$LOGDIR"
cd /Users/manish/Documents/TurboLLM/turbollm
export TURBOLLM_CORE_PATH=/private/tmp/claude-501/s/198593537894/scratchpad/corestub/core-stub.node
one() {
  f=$1; LOGDIR=$2
  name=$(echo "$f" | tr '/' '_')
  /private/tmp/claude-501/s/198593537894/scratchpad/heavy.sh npx tsx --test --test-concurrency=1 --test-reporter=tap --test-timeout=300000 "$f" > "$LOGDIR/$name.log" 2>&1
  echo "$? $f" >> "$LOGDIR/exits.txt"
}
export -f one
xargs -P 2 -I{} bash -c 'one "$@"' _ {} "$LOGDIR" < "$LIST"
echo DONE >> "$LOGDIR/exits.txt"
