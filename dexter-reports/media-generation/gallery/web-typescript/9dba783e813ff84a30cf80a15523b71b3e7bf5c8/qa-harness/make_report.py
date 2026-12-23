"""Writes the per-criterion report (Markdown) and evidence JSON for media-generation/gallery web-typescript QA from
the run logs in this candidate's evidence folder and the overrides file (special criteria decided by the QA runs)."""
import json, sys, collections
from pathlib import Path
CAND = '9dba783e813ff84a30cf80a15523b71b3e7bf5c8'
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
  'w1-gallery.json': 'cd turbollm/web && npx vitest run src/media/gallery <+3 characterisation files> (exit 1, only MGGL-C-061.1 failing; w1-gallery.log/.json)',
  'w1-strings-rerun.json': 'cd turbollm/web && npx vitest run src/media/gallery/gallery-strings.test.tsx (rerun, exit 1; w1-strings-rerun.log/.json)',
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
  out.append('- Environment: macOS (Darwin 25.6.0, Apple Silicon), Node via tsx, core stub (TURBOLLM_CORE_PATH), jsdom for web tests; candidate ' + CAND + '.\n')
(BASE / f'{CAND}.md').write_text(''.join(out))
(BASE / f'{CAND}.json').write_text(json.dumps(evidence, indent=1) + '\n')
print(collections.Counter(v['result'] for v in evidence.values()))
