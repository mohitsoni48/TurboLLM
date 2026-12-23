#!/bin/bash
# Daemon regression in 3 batches of 75 files (regress-batch-00..02, written from regress-daemon-all.txt beforehand).
E=/Users/manish/Documents/TurboLLM/dexter-reports/media-generation/api/web-typescript/a8dfa60eaf9bba01ce65bbf207e125574aa7856b
cd /Users/manish/Documents/TurboLLM/turbollm
export TURBOLLM_CORE_PATH=/private/tmp/claude-501/s/198593537894/scratchpad/corestub/core-stub.node
for b in 00 01 02; do
  [ -s $E/regress-batch-$b ] || { echo "$b missing-list" >> $E/d3.exit; continue; }
  /private/tmp/claude-501/s/198593537894/scratchpad/heavy.sh npx tsx --test --test-concurrency=1 --test-reporter=tap --test-timeout=300000 $(cat $E/regress-batch-$b) > $E/d3-regress-batch-$b.tap 2>&1; echo "$b $?" >> $E/d3.exit
done
