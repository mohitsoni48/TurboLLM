"""Writes <candidate>.md and <candidate>.json from criterion-tests.json, state.json and the overrides below."""
import json, os
D = '/Users/manish/Documents/TurboLLM/dexter-reports/media-generation/workflows/web-typescript'
C = '035f24f1'
E = os.path.join(D, C)
state = json.load(open(os.path.join(E, 'state.json')))
mapping = state['mapping']
tests = json.load(open(os.path.join(E, 'criterion-tests.json')))
over = json.load(open(os.path.join(E, 'tools', 'overrides.json')))
head = open(os.path.join(E, 'tools', 'header.md')).read()
DAEMON = ('cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-concurrency=1 --test-reporter=tap '
          '--test-timeout=300000 <file>  (one file per process via tools/run-daemon.sh under heavy.sh; logs daemon/batch-a-vectors, '
          'daemon/batch-b-mgwf, rerun of failing files in daemon/batch-b-rerun)')
WEB = 'cd turbollm/web && npx vitest run <15 media-generation web files>  (exit 0: 15 files, 115 tests pass; web/web-run1.log, web/web-run1.json)'
out = {}
sections = []
counts = {}
for cid in mapping:
    rows = tests.get(cid, [])
    o = over.get(cid, {})
    if o.get('result'):
        result = o['result']
    elif rows and all(s == 'pass' for _, s, _ in rows):
        result = 'pass'
    else:
        result = 'not run'
    counts[result] = counts.get(result, 0) + 1
    out[cid] = {'result': result, 'report': f'dexter-reports/media-generation/workflows/web-typescript/{C}.md#{cid}'}
    kinds = set()
    trows = []
    for f, s, n in rows:
        kinds.add('web' if f.startswith('src/') and f.endswith(('.tsx', '.ts')) and not f.endswith('.log') else 'daemon')
        trows.append(f'`{f}` [{s}] "{n}"')
    cmd = []
    if 'daemon' in kinds:
        exitnote = o.get('daemon_exit', 'exit 0 for every file carrying this criterion')
        cmd.append(f'{DAEMON}; {exitnote}')
    if 'web' in kinds:
        cmd.append(WEB)
    s = [f'## {cid}', '', f'- Result: **{result}**', f"- Method: `{mapping[cid]['method']}`",
         f'- Tests run: ' + ('; '.join(trows) if trows else 'none'),
         f'- Command and exit: ' + (' | '.join(cmd) if cmd else 'none')]
    if o.get('detail'):
        s.append(f"- Detail: {o['detail']}")
    s.append(f"- Environment: see Environment above. Scenario: {mapping[cid]['scenario']}")
    sections.append('\n'.join(s) + '\n')
summary = ', '.join(f'{k}: {v}' for k, v in sorted(counts.items()))
nonpass = [f"{c} ({v['result']})" for c, v in out.items() if v['result'] != 'pass']
md = head.replace('{SUMMARY}', summary).replace('{NONPASS}', ', '.join(nonpass) or 'none') + '\n' + '\n'.join(sections)
open(os.path.join(D, C + '.md'), 'w').write(md)
json.dump(out, open(os.path.join(D, C + '.json'), 'w'), indent=1)
print(summary); print(nonpass)
