"""Maps every bound criterion to the test results carrying its ID, from node TAP logs and vitest JSON reports in the
candidate's evidence folder. Writes criterion-tests.json: {criterion: [[source, test name, pass|fail|skip], ...]}.
Usage: python3 -B build_tests.py <evidence dir> <source file>..."""
import json, re, sys
from pathlib import Path

E = Path(sys.argv[1])
mapping = json.loads((E / 'state.json').read_text())['state']['mapping']
ids = sorted(mapping, key=len, reverse=True)
results = []  # (source, name, status)
for src in sys.argv[2:]:
    p = E / src
    if src.endswith('.json'):
        data = json.loads(p.read_text())
        for f in data['testResults']:
            for a in f['assertionResults']:
                st = {'passed': 'pass', 'failed': 'fail'}.get(a['status'], 'skip')
                results.append((src, a['fullName'], st))
    else:
        for line in p.read_text().splitlines():
            m = re.match(r'^(\s*)(not ok|ok) \d+ - (.*?)(\s+#\s*(SKIP|TODO).*)?$', line)
            if not m:
                continue
            if m.group(5):
                continue  # QA harness tests skipped by QA_ONLY in that run
            st = 'pass' if m.group(2) == 'ok' else 'fail'
            results.append((src, m.group(3), st))
out = {}
for c in mapping:
    pat = re.compile(re.escape(c) + r'(?![\d.])')
    out[c] = [list(r) for r in results if pat.search(r[1])]
(E / 'criterion-tests.json').write_text(json.dumps(out, indent=1))
missing = [c for c, v in out.items() if not v]
fails = {c: [r for r in v if r[2] != 'pass'] for c, v in out.items() if any(r[2] != 'pass' for r in v)}
print('criteria without a test:', missing)
print('criteria with a non-pass:', json.dumps(fails, indent=1))
