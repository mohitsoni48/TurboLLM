# Writes <candidate>.md and <candidate>.json from criterion-tests.json, overrides.json and report-header.md.
import json, os
E = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CAND = os.path.basename(E)
OUT = os.path.dirname(E)
REL = 'dexter-reports/media-generation/nsfw-blur/web-typescript/' + CAND + '.md'
state = json.load(open(os.path.join(E, 'dexter-state.json')))['state']
mapping = state['mapping']
crit = json.load(open(os.path.join(E, 'criterion-tests.json')))
over = json.load(open(os.path.join(os.path.dirname(__file__), 'overrides.json')))
header = open(os.path.join(os.path.dirname(__file__), 'report-header.md')).read()
CORE = 'TURBOLLM_CORE_PATH=<core-stub.node>'
CMD = {
 'd1-vectors.tap': f'cd turbollm && {CORE} npx tsx --test --test-concurrency=1 --test-reporter=tap --test-timeout=300000 src/media/nsfw/test/vectors-frame-verdict.test.ts src/media/nsfw/test/vectors-judges.test.ts (exit 0; d1-vectors.tap)',
 'd2-nsfw.tap': f'cd turbollm && {CORE} npx tsx --test --test-concurrency=1 --test-reporter=tap --test-timeout=300000 <10 src/media/nsfw/test/*.test.ts other than vectors> (exit 0; d2-nsfw.tap)',
 'w0-vectors.json': 'cd turbollm/web && npx vitest run src/media/nsfw/blur-decision.vectors.test.ts src/media/nsfw/classifier-line.vectors.test.ts (exit 0; w0-vectors.log/.json)',
 'w1-nsfw.json': 'cd turbollm/web && npx vitest run src/media/nsfw src/media/mgen-strings.test.tsx src/media/mgen-strings.vectors.test.ts (exit 0; w1-nsfw.log/.json)',
 'e2e-results.json': 'cd turbollm/web && npx playwright test --config <scratchpad>/qa-nsfw/pw/qa.config.mjs (Google Chrome channel, headless, e2e/mgnb-card-blur.spec.ts; exit 0; e2e-run1.log, e2e-results.json)',
 'inspect-tuning-run1.tap': f'cd turbollm && {CORE} MGNB_RELEASE_INSTALL=<scratchpad>/qa-nsfw/install npx tsx --test src/media/nsfw/test/inspect-tuning-record.ts (exit 1 twice; inspect-tuning-run1/2.tap)',
 'inspect-tuning-run2.tap': None,
 'measure-offline-run1.tap': f'cd turbollm && {CORE} MGNB_RELEASE_INSTALL=<scratchpad>/qa-nsfw/install MGNB_OFFLINE_SAFE_IMAGE=<safe photo> npx tsx --test src/media/nsfw/test/measure-offline-judging.ts (exit 1 twice; measure-offline-run1/2.tap)',
 'measure-offline-run2.tap': None,
}
ENV = 'macOS Darwin 25.6.0 (Apple M4 Pro, arm64), Node v26 with tsx, core stub (TURBOLLM_CORE_PATH), fake classifier unless stated, jsdom for web unit tests, ffmpeg on PATH; candidate ' + CAND + '.'
counts = {}
lines = [header]
js = {}
for cid in mapping:
    tests = crit.get(cid, [])
    o = over.get(cid, {})
    if 'result' in o:
        result = o['result']
    elif tests and all(t['status'] == 'pass' for t in tests):
        result = 'pass'
    elif not tests:
        result = 'not run'
    else:
        result = 'fail'
    counts[result] = counts.get(result, 0) + 1
    js[cid] = {'result': result, 'report': f'{REL}#{cid}'}
    srcs = []
    for t in tests:
        c = CMD.get(t['source'])
        if c and c not in srcs: srcs.append(c)
    lines.append(f'## {cid}\n<a id="{cid}"></a>\n')
    lines.append(f'- Result: **{result}**')
    lines.append(f"- Method: `{mapping[cid]['method']}`")
    if o.get('reason'): lines.append(f"- Reason: {o['reason']}")
    lines.append('- Commands and exit: ' + (' | '.join(srcs) if srcs else 'none'))
    for extra in o.get('extra', []): lines.append(f'- {extra}')
    lines.append(f'- Tests carrying this ID ({len(tests)}):')
    for t in tests:
        lines.append(f"  - [{t['status']}] {t['source']}: {t['name']}")
    if o.get('failure'): lines.append(f"- First lines of failure: `{o['failure']}`")
    lines.append(f'- Environment: {ENV}\n')
open(os.path.join(OUT, CAND + '.md'), 'w').write('\n'.join(lines).replace('@@COUNTS@@', ', '.join(f'{v} {k}' for k, v in sorted(counts.items()))))
json.dump(js, open(os.path.join(OUT, CAND + '.json'), 'w'), indent=1)
print(counts, len(js))
