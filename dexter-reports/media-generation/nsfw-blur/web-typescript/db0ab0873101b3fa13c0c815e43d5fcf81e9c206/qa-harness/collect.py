# Collects every test result of this QA run and maps each bound criterion to the tests carrying its ID.
import json, re, sys, os
E = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
state = json.load(open(os.path.join(E, 'dexter-state.json')))['state']
mapping = state['mapping']

def tap(name):
    out = []
    for line in open(os.path.join(E, name), encoding='utf-8', errors='replace'):
        m = re.match(r'^(not ok|ok) \d+ - (.*?)(\s+#\s*(SKIP|TODO).*)?$', line.rstrip('\n'))
        if m:
            status = 'skip' if m.group(4) else ('pass' if m.group(1) == 'ok' else 'fail')
            out.append((name, m.group(2), status))
    return out

def vitest(name):
    d = json.load(open(os.path.join(E, name)))
    out = []
    for f in d['testResults']:
        for a in f['assertionResults']:
            st = {'passed': 'pass', 'failed': 'fail'}.get(a['status'], 'skip')
            out.append((name, a['fullName'], st))
    return out

def pw(name):
    d = json.load(open(os.path.join(E, name)))
    out = []
    def walk(s):
        for sp in s.get('specs', []):
            for t in sp['tests']:
                st = 'pass' if t['status'] == 'expected' else ('skip' if t['status'] == 'skipped' else 'fail')
                out.append((name, sp['title'], st))
        for c in s.get('suites', []): walk(c)
    for s in d['suites']: walk(s)
    return out

results = tap('d1-vectors.tap') + tap('d2-nsfw.tap') + vitest('w0-vectors.json') + vitest('w1-nsfw.json') + pw('e2e-results.json') \
    + tap('inspect-tuning-run1.tap') + tap('inspect-tuning-run2.tap') + tap('measure-offline-run1.tap') + tap('measure-offline-run2.tap')
crit = {}
for cid in mapping:
    rx = re.compile(re.escape(cid) + r'(?![\d])')
    crit[cid] = [{'source': s, 'name': n, 'status': st} for (s, n, st) in results if rx.search(n)]
json.dump(crit, open(os.path.join(E, 'criterion-tests.json'), 'w'), indent=1, ensure_ascii=False)
for cid, ts in crit.items():
    c = {}
    for t in ts: c[t['status']] = c.get(t['status'], 0) + 1
    print(cid, c)
