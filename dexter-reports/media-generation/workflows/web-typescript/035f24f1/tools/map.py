"""Map criterion IDs to executed tests from TAP logs (daemon) and vitest JSON (web).
Usage: python3 map.py <out.json> <id-prefix-regex> <tap-dir-or-json>...  Later inputs override earlier ones for the
same (file, test name) pair, so a rerun log listed after the first run replaces it."""
import json, re, sys, os, glob
out, prefix, inputs = sys.argv[1], sys.argv[2], sys.argv[3:]
idre = re.compile(r'\b(' + prefix + r')\b')
results = {}  # (file, name) -> status
def add(file, name, status):
    results[(file, name)] = status
for inp in inputs:
    if inp.endswith('.json'):
        d = json.load(open(inp))
        for tf in d['testResults']:
            f = os.path.relpath(tf['name'], '/Users/manish/Documents/TurboLLM/turbollm/web')
            for a in tf['assertionResults']:
                st = {'passed': 'pass', 'failed': 'fail'}.get(a['status'], a['status'])
                add(f, a['fullName'], st)
    else:
        for log in sorted(glob.glob(os.path.join(inp, '*.log'))):
            f = os.path.basename(log)
            for line in open(log, errors='replace'):
                m = re.match(r'^(\s*)(not ok|ok) \d+ - (.*?)(\s+# (SKIP|TODO).*)?$', line.rstrip('\n'))
                if not m: continue
                name = m.group(3)
                st = 'pass' if m.group(2) == 'ok' else 'fail'
                if m.group(5): st = m.group(5).lower()
                add(f, name, st)
crit = {}
for (f, name), st in results.items():
    for c in set(idre.findall(name)):
        crit.setdefault(c, []).append([f, st, name])
json.dump(dict(sorted(crit.items())), open(out, 'w'), indent=1)
print(len(crit), 'criteria with tests')
