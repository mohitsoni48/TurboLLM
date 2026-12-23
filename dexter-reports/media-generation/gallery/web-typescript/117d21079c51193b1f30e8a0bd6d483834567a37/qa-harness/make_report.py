"""Writes the per-criterion report (Markdown) and evidence JSON for media-generation/gallery web-typescript QA from
the run logs in this candidate's evidence folder and the overrides file (special criteria decided by the QA runs)."""
import json, sys, collections
from pathlib import Path
CAND = '117d21079c51193b1f30e8a0bd6d483834567a37'
BASE = Path('/Users/manish/Documents/TurboLLM/dexter-reports/media-generation/gallery/web-typescript')
E = BASE / CAND
REPORT_REL = f'dexter-reports/media-generation/gallery/web-typescript/{CAND}.md'
state = json.loads((E / 'state.json').read_text())['state']
mapping = state['mapping']
tests = json.loads((E / 'criterion-tests.json').read_text())
over = json.loads((E / 'qa-harness' / 'overrides.json').read_text())
header = (E / 'qa-harness' / 'report-header.md').read_text()
CMD = {
  'd1-vectors.tap': 'cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-concurrency=1 --test-reporter=tap --test-timeout=300000 src/media/gallery/test/vectors-*.test.ts (exit 0; d1-vectors.tap)',
  'd2-gallery.tap': 'cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-concurrency=1 --test-reporter=tap --test-timeout=300000 <10 gallery daemon files + chat-import-routes.characterisation> (exit 0; d2-gallery.tap)',
  'w1-gallery.json': 'cd turbollm/web && npx vitest run src/media/gallery <+2 characterisation files> (exit 1, only MGGL-C-061.1 failing; w1-gallery.log/.json)',
  'w1-strings-rerun.json': 'cd turbollm/web && npx vitest run src/media/gallery/gallery-strings.test.tsx (rerun, exit 1; w1-strings-rerun.log/.json)',
  'ia-run1.tap': 'cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test ... src/media/gallery/test/import-archive.test.ts (repeat 1, exit 0)',
  'ia-run2.tap': 'same, repeat 2 (exit 0)',
  'ia-run3.tap': 'same, repeat 3 (exit 0)',
  'l-020.5.tap': 'cd turbollm && QA_ONLY=020.5 npx tsx --test ... <evidence>/qa-harness/large.qa.ts (exit 0)',
  'l-rest.tap': 'cd turbollm && QA_ONLY=033,036.1,036.2,042.2,042.8,043.1 npx tsx --test ... <evidence>/qa-harness/large.qa.ts (exit 1, only the 033 test not ok)',
  'l-rerun-033.tap': 'cd turbollm && QA_ONLY=033 npx tsx --test ... <evidence>/qa-harness/large.qa.ts (rerun, exit 1)',
  'b-W-002.2.tap': 'cd turbollm && QA_ONLY=W-002.2 npx tsx --test ... <evidence>/qa-harness/browser.qa.ts (exit 0)',
  'b-003.4.tap': 'cd turbollm && QA_ONLY=003.4 npx tsx --test ... <evidence>/qa-harness/browser.qa.ts (exit 0)',
  'b-W-003.2.tap': 'cd turbollm && QA_ONLY=W-003.2 npx tsx --test ... <evidence>/qa-harness/browser.qa.ts (exit 0)',
}
out = [header]
evidence = {}
for c in mapping:
  m = mapping[c]
  rows = tests[c]
  if c in over:
    o = over[c]
    result = o['result']
  else:
    sts = collections.Counter(r[2] for r in rows)
    result = 'pass' if rows and set(sts) == {'pass'} else ('not run' if not rows else 'fail')
    o = {}
  evidence[c] = {'result': result, 'report': f'{REPORT_REL}#{c}'}
  out.append(f'\n## {c}\n')
  out.append(f'<a id="{c}"></a>\n')
  out.append(f'- Result: **{result}**\n- Method: `{m["method"]}`\n')
  srcs = sorted({r[0] for r in rows})
  if srcs:
    out.append('- Commands and exit: ' + ' | '.join(CMD.get(s, s) for s in srcs) + '\n')
    out.append(f'- Tests carrying this ID ({len(rows)}):\n')
    for r in rows:
      out.append(f'  - [{r[2]}] {r[0]}: {r[1][:220]}\n')
  if o.get('notes'):
    out.append('- QA notes:\n')
    for n in o['notes']:
      out.append(f'  - {n}\n')
  out.append('- Environment: macOS (Darwin 25.6.0, Apple Silicon), Node via tsx, core stub (TURBOLLM_CORE_PATH), jsdom for web tests, ffmpeg 9.0.2 on PATH; candidate ' + CAND + '.\n')
(BASE / f'{CAND}.md').write_text(''.join(out))
(BASE / f'{CAND}.json').write_text(json.dumps(evidence, indent=1) + '\n')
print(collections.Counter(v['result'] for v in evidence.values()))
