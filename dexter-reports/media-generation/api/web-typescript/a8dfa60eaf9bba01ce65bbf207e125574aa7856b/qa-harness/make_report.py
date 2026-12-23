"""Writes the per-criterion report (Markdown) and evidence JSON for media-generation/api web-typescript QA from the run
logs in this candidate's evidence folder and overrides.json (criteria decided or annotated by QA runs)."""
import json, collections
from pathlib import Path
CAND = 'a8dfa60eaf9bba01ce65bbf207e125574aa7856b'
BASE = Path('/Users/manish/Documents/TurboLLM/dexter-reports/media-generation/api/web-typescript')
E = BASE / CAND
REPORT_REL = f'dexter-reports/media-generation/api/web-typescript/{CAND}.md'
mapping = json.loads((E / 'state.json').read_text())['state']['mapping']
tests = json.loads((E / 'criterion-tests.json').read_text())
over = json.loads((E / 'qa-harness' / 'overrides.json').read_text())
header = (E / 'qa-harness' / 'report-header.md').read_text()
CORE = 'TURBOLLM_CORE_PATH=<core-stub.node>'
CMD = {
 'd1-vectors.tap': f'cd turbollm && {CORE} npx tsx --test --test-concurrency=1 --test-reporter=tap --test-timeout=300000 src/media/api/test/*-vectors.test.ts (exit 0; d1-vectors.tap)',
 'd2-api.tap': f'cd turbollm && {CORE} npx tsx --test --test-concurrency=1 --test-reporter=tap --test-timeout=300000 <28 files of d2-files.txt> (exit 0; d2-api.tap)',
 'q-041.5-crash.tap': f'cd turbollm && {CORE} npx tsx --test --test-reporter=tap <evidence>/qa-harness/video-crash.qa.ts (exit 0)',
 'q-sdk.tap': f'cd turbollm && {CORE} npx tsx --test --test-concurrency=1 --test-reporter=tap <evidence>/qa-harness/sdk-client.qa.ts (exit 0)',
 'm-held-long-holds.tap': f'cd turbollm && {CORE} MGAP_MEASURE_LONG_HOLDS=1 MGAP_LONG_HOLDS_SCALE=1 npx tsx --test --test-concurrency=1 --test-timeout=0 --test-reporter=tap src/media/api/test/held-long-holds.test.ts (exit 0, 3311 s)',
 'm-images-long-hold.tap': f'cd turbollm && {CORE} MGAP_LONG_HOLD_MINUTES=15 npx tsx --test --test-concurrency=1 --test-timeout=0 --test-reporter=tap src/media/api/test/images-long-hold.measure.ts (exit 0, 915 s)',
}
out = [header]
evidence = {}
for c in sorted(mapping, key=lambda k: [int(x) for x in k.split('-')[-1].split('.')]):
  m = mapping[c]; rows = tests[c]; o = over.get(c, {})
  if 'result' in o:
    result = o['result']
  else:
    sts = {r[2] for r in rows}
    result = 'pass' if rows and sts == {'pass'} else ('not run' if not rows else 'fail')
  evidence[c] = {'result': result, 'report': f'{REPORT_REL}#{c}'}
  out.append(f'\n## {c}\n<a id="{c}"></a>\n\n- Result: **{result}**\n- Method: `{m["method"]}`\n- Scenario: {m["scenario"]}\n')
  srcs = sorted({r[0] for r in rows})
  if srcs:
    out.append('- Commands and exit: ' + ' | '.join(CMD.get(s, s) for s in srcs) + '\n')
    out.append(f'- Tests carrying this ID ({len(rows)}):\n')
    for r in rows:
      out.append(f'  - [{r[2]}] {r[0]}: {r[1][:220]}\n')
  if o.get('notes'):
    out.append('- QA notes:\n' + ''.join(f'  - {n}\n' for n in o['notes']))
  out.append(f'- Environment: macOS Darwin 25.6.0, Apple M4 Pro, Node v26.13.1 with tsx, core stub, in-process api-daemon with test-backend; candidate {CAND}.\n')
(BASE / f'{CAND}.md').write_text(''.join(out))
(BASE / f'{CAND}.json').write_text(json.dumps(evidence, indent=1) + '\n')
print(len(evidence), collections.Counter(v['result'] for v in evidence.values()))
