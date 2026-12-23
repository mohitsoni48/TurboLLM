#!/bin/bash
# Runs the web quality profile checks on the candidate. Usage: static.sh <evidence dir>
cd /Users/manish/Documents/TurboLLM
E=$1
FILES=$(cat $E/changed-src.txt | tr '\n' ' ')
WEBFILES=$(grep '^turbollm/web/src/' $E/changed-src.txt | tr '\n' ' ')
(cd turbollm && npm run typecheck) > $E/static-typecheck.log 2>&1; echo "typecheck $?" > $E/static.exit
(cd turbollm && npm run lint) > $E/static-lint.log 2>&1; echo "lint $?" >> $E/static.exit
(cd turbollm/web && node_modules/.bin/tsc) > $E/static-web-typecheck.log 2>&1; echo "web-typecheck $?" >> $E/static.exit
sh .dexter/quality/web/biome.sh $FILES > $E/static-biome.log 2>&1; echo "biome $?" >> $E/static.exit
if [ -n "$WEBFILES" ]; then sh .dexter/quality/web/eslint.sh $WEBFILES > $E/static-react.log 2>&1; echo "react $?" >> $E/static.exit; else echo "react skipped-no-files" >> $E/static.exit; fi
turbollm/node_modules/.bin/ast-grep scan --config .dexter/quality/web/sgconfig.yml --report-style short $FILES > $E/static-rules.log 2>&1; echo "rules $?" >> $E/static.exit
turbollm/node_modules/.bin/ast-grep test --config .dexter/quality/web/sgconfig.yml > $E/static-rule-tests.log 2>&1; echo "rule-tests $?" >> $E/static.exit
