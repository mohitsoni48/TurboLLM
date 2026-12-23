#!/bin/bash
# measure:mgap-long-holds at scale 1 (55 + 15 minutes) on the in-process daemon. Usage: measure.sh
cd /Users/manish/Documents/TurboLLM/turbollm
export TURBOLLM_CORE_PATH=/private/tmp/claude-501/s/198593537894/scratchpad/corestub/core-stub.node
MGAP_MEASURE_LONG_HOLDS=1 MGAP_LONG_HOLDS_SCALE=1 npx tsx --test --test-concurrency=1 --test-timeout=0 --test-reporter=tap src/media/api/test/held-long-holds.test.ts > /Users/manish/Documents/TurboLLM/dexter-reports/media-generation/api/web-typescript/a8dfa60eaf9bba01ce65bbf207e125574aa7856b/m-held-long-holds.tap 2>&1; echo $? > /Users/manish/Documents/TurboLLM/dexter-reports/media-generation/api/web-typescript/a8dfa60eaf9bba01ce65bbf207e125574aa7856b/m-held-long-holds.exit
MGAP_LONG_HOLD_MINUTES=15 npx tsx --test --test-concurrency=1 --test-timeout=0 --test-reporter=tap src/media/api/test/images-long-hold.measure.ts > /Users/manish/Documents/TurboLLM/dexter-reports/media-generation/api/web-typescript/a8dfa60eaf9bba01ce65bbf207e125574aa7856b/m-images-long-hold.tap 2>&1; echo $? > /Users/manish/Documents/TurboLLM/dexter-reports/media-generation/api/web-typescript/a8dfa60eaf9bba01ce65bbf207e125574aa7856b/m-images-long-hold.exit
