#!/usr/bin/env python3
"""Starter spec checker for a dexter (spec-driven development) spec set (Python 3 standard library only).

Usage:
    python3 -B starter-checker.py <specs-dir> [--config cfg.json] [--changes-since <old-specs-dir>]

Checks (each finding is printed as `path:line: message`; exit code 1 if any):
  - requirement ID format and duplicates (`**AREA-C-001**` at the start of a list item or heading)
  - every non-retired, non-exempt ID is traced (a trace line, or a `golden:` ref in its own block)
  - every trace line names a known, non-retired ID, at most once
  - `token:` / `string:` citations resolve against tokens.json and strings/*.json
  - banned stack terms (configurable) in spec files, outside exempt paths
  - stub platform files contain only headings, blank lines and allowed stub lines
  - vectors/<stem>.json cases match tools/reference/<stem>.py `evaluate(input)` when that file exists
  - trace refs use a known kind (vector, flow, golden, measure, inspect, review, contract, a11y, checker, deferred)
  - method refs (flow, measure, inspect, contract, a11y) name a `### <kind>:<name>` block in a checks file,
    and vector refs `vector:<stem>/<case>` name an existing vector case
  - every declared method and vector case is used by at least one trace line (no orphans)
  - `**ID** Engineering. Serves: <ID>` requirements serve a live ID; a missing `Serves:` is a finding
  - optional `required_captures`: each declared screen state has a golden named `...-<screen>-...-<state>...`
Each feature keeps its validations beside its spec: <feature>/validation/{checks.md,trace.md,vectors/},
and a sub-feature the same under <feature>/<sub>/validation/. The central verification/trace and
verification/vectors folders are still read, for older spec sets.
A pass is structural only: it proves the spec set is consistent, never that an app behaves.
--changes-since prints a requirement-level change summary (added, changed, retired, values) and does not fail.

Copy this file into your repository's tools/ folder and adapt it; the full checker grows from here.
"""
import argparse
import fnmatch
import importlib.util
import json
import re
import sys
from pathlib import Path

sys.dont_write_bytecode = True  # never leave __pycache__ inside the spec tooling

DEFAULTS = {
    "tokens": "foundation/tokens.json",
    "strings_dir": "localisation/strings",
    "trace_dir": "verification/trace",
    "vectors_dir": "verification/vectors",
    "reference_dir": "../tools/reference",          # relative to the specs dir
    "id_pattern": r"^[A-Z][A-Z0-9]*-[ACILMW]-\d{3}$",
    "trace_exempt_prefixes": ["VER-"],              # areas that are proven by the checker itself
    "stub_files": ["ios.md"],                       # platform files not yet in scope
    "stub_allowed_lines": [r"^Status: stub\b.*$"],
    "stack_terms": [
        "jetpack compose", "kotlin", "java", "swiftui", "uikit", "flutter", "dart",
        "react native", "javascript", "typescript", "xamarin", "maui", "expo", "ionic", "cordova",
        "capacitor", "electron", "angular", "vue", "svelte", "skia", "impeller", "hermes",
        "lazycolumn", "statefulwidget", "statelesswidget", "flatlist", "viewmodel", "setstate",
    ],
    "stack_terms_case_sensitive": ["Compose", "React", "Swift", "Material"],  # common English words otherwise
    "stack_terms_exempt": ["verification/*", "*/validation/*", "stack/android.md", "stack/ios.md"],
    "scan_suffixes": [".md", ".json"],
    "ref_kinds": ["vector", "flow", "golden", "measure", "inspect", "review", "contract", "a11y", "checker", "deferred"],
    "goldens_manifest": "goldens/manifest.md",
    "method_kinds": ["flow", "measure", "inspect", "contract", "a11y"],  # trace refs that must name a checks block
    "required_captures": {},  # {"<screen>": ["loading", "empty", "error"]}: a golden named with both must exist
}

ID_DECL = re.compile(r"^\s*(?:[-*]\s+|#+\s+)\*\*([A-Za-z0-9-]+)\*\*")
RETIRED = re.compile(r"^\s*(?:[-*]\s+|#+\s+)\*\*[A-Za-z0-9-]+\*\*\s+Retired:")
TOKEN_REF = re.compile(r"`token:([A-Za-z0-9_.-]+)`")
STRING_REF = re.compile(r"`string:([A-Za-z0-9_.-]+)`")
GOLDEN_REF = re.compile(r"golden:([a-z0-9-]+)")
TRACE_LINE = re.compile(r"^- ([A-Za-z0-9-]+):\s+(\S.*?)\s*$")


METHOD_BLOCK = re.compile(r"^###\s+([a-z0-9]+):([A-Za-z0-9_./-]+)\s*$")


def is_validation(specs: Path, path: Path, cfg: dict) -> bool:
    rel = path.relative_to(specs).parts
    central = Path(cfg["trace_dir"]).parts
    return "validation" in rel[:-1] or rel[:len(central)] == central


def trace_files(specs: Path, cfg: dict) -> list[Path]:
    return sorted({*(specs / cfg["trace_dir"]).glob("*.md"), *specs.glob("**/validation/trace.md")})


def vector_files(specs: Path, cfg: dict) -> list[Path]:
    return sorted({*(specs / cfg["vectors_dir"]).glob("*.json"), *specs.glob("**/validation/vectors/*.json")})


def declared_methods(specs: Path) -> set[str]:
    """Every `### kind:name` test method, from feature checks files and the older verification/areas files."""
    found = set()
    for md in sorted({*specs.glob("**/validation/checks.md"), *specs.glob("verification/areas/*.md")}):
        for _, line, fence in md_lines(md.read_text(encoding="utf-8")):
            m = METHOD_BLOCK.match(line)
            if m and not fence:
                found.add(f"{m.group(1)}:{m.group(2)}")
    return found


def vector_cases(specs: Path, cfg: dict) -> set[str]:
    found = set()
    for vf in vector_files(specs, cfg):
        try:
            found |= {f"{vf.stem}/{c.get('id')}" for c in json.loads(vf.read_text(encoding="utf-8"))["cases"]}
        except (ValueError, KeyError, TypeError, AttributeError):
            continue  # check_vectors reports the malformed file
    return found


def load_config(specs: Path, path: str | None) -> dict:
    cfg = dict(DEFAULTS)
    cfg_file = Path(path) if path else specs / "spec-checker.json"
    if cfg_file.exists():
        cfg.update(json.loads(cfg_file.read_text(encoding="utf-8")))
    return cfg


def flatten(obj, prefix=""):
    out = {}
    if isinstance(obj, dict):
        for k, v in obj.items():
            out.update(flatten(v, f"{prefix}{k}."))
            out[f"{prefix}{k}"] = v
    return out


def load_values(specs: Path, cfg: dict):
    tf = specs / cfg["tokens"]
    tokens = flatten(json.loads(tf.read_text(encoding="utf-8"))) if tf.exists() else {}
    strings = {}
    sd = specs / cfg["strings_dir"]
    for f in sorted(sd.glob("*.json")) if sd.is_dir() else []:
        strings[f.stem] = flatten(json.loads(f.read_text(encoding="utf-8")))
    return tokens, strings


def md_lines(text: str):
    """Yield (line_no, line, in_fence) for a Markdown file."""
    in_fence = False
    for n, line in enumerate(text.splitlines(), start=1):
        if line.strip().startswith("```"):
            in_fence = not in_fence
            continue
        yield n, line, in_fence


def parse_requirements(specs: Path, cfg: dict):
    """Returns ({id: {file, line, text, retired, goldens}}, findings)."""
    reqs, findings = {}, []
    id_ok = re.compile(cfg["id_pattern"])
    for md in sorted(specs.rglob("*.md")):
        if is_validation(specs, md, cfg):
            continue
        rel = md.relative_to(specs).as_posix()
        current = None
        for n, line, fence in md_lines(md.read_text(encoding="utf-8")):
            if fence:
                continue
            m = ID_DECL.match(line)
            if m:
                rid = m.group(1)
                current = None
                if not id_ok.match(rid):
                    findings.append(f"{rel}:{n}: bad requirement id '{rid}'")
                elif rid in reqs:
                    findings.append(f"{rel}:{n}: duplicate id '{rid}' (first at {reqs[rid]['file']}:{reqs[rid]['line']})")
                else:
                    current = rid
                    reqs[rid] = {"file": rel, "line": n, "text": re.sub(r"^\s*(?:[-*]|#+)\s+", "", line),
                                 "retired": bool(RETIRED.match(line)), "goldens": GOLDEN_REF.findall(line)}
            elif current and line.startswith((" ", "\t")) and line.strip():
                reqs[current]["text"] += " " + line.strip()          # continuation of the same item
                reqs[current]["goldens"] += GOLDEN_REF.findall(line)
            elif line.startswith(("#", "- ", "* ")) or not line.strip():
                current = None
    return reqs, findings


def check_trace(specs: Path, cfg: dict, reqs: dict) -> list[str]:
    findings, traced, used = [], {}, set()
    methods, vectors = declared_methods(specs), vector_cases(specs, cfg)
    for md in trace_files(specs, cfg):
        rel = md.relative_to(specs).as_posix()
        for n, line, fence in md_lines(md.read_text(encoding="utf-8")):
            if fence or not line.startswith("- "):
                continue
            m = TRACE_LINE.match(line)
            if not m:
                findings.append(f"{rel}:{n}: malformed trace line")
                continue
            rid = m.group(1)
            if rid not in reqs:
                findings.append(f"{rel}:{n}: trace for unknown id '{rid}'")
            elif reqs[rid]["retired"]:
                findings.append(f"{rel}:{n}: trace for retired id '{rid}'")
            elif rid in traced:
                findings.append(f"{rel}:{n}: duplicate trace for '{rid}' (first at {traced[rid]})")
            else:
                traced[rid] = f"{rel}:{n}"
            for ref in (r.strip() for r in m.group(2).split(",")):
                kind, sep, value = ref.partition(":")
                used.add(ref)
                if not sep or not value.strip() or kind not in cfg["ref_kinds"]:
                    findings.append(f"{rel}:{n}: bad trace ref '{ref}'")
                elif kind in cfg["method_kinds"] and ref not in methods:
                    findings.append(f"{rel}:{n}: trace ref '{ref}' names no '### {ref}' block in a checks file")
                elif kind == "vector" and value not in vectors:
                    findings.append(f"{rel}:{n}: trace ref '{ref}' names no vector case")
    for orphan in sorted(methods - used):
        findings.append(f"checks:0: method '{orphan}' is used by no trace line")
    for orphan in sorted(vectors - {r.partition(":")[2] for r in used if r.startswith("vector:")}):
        findings.append(f"vectors:0: vector case '{orphan}' is used by no trace line")
    exempt = tuple(cfg["trace_exempt_prefixes"])
    for rid, r in reqs.items():
        if r["retired"] or rid.startswith(exempt) or rid in traced or r["goldens"]:
            continue
        findings.append(f"{r['file']}:{r['line']}: untraced requirement '{rid}'")
    return findings


ENGINEERING = re.compile(r"\*\*\s+Engineering\.")
SERVES = re.compile(r"Serves:\s*([A-Za-z0-9-]+(?:\s*,\s*[A-Za-z0-9-]+)*)")


def check_serves_and_captures(specs: Path, cfg: dict, reqs: dict) -> list[str]:
    """Engineering requirements must serve a live product requirement; declared screen states need goldens."""
    findings = []
    for rid, r in reqs.items():
        if r["retired"] or not ENGINEERING.search(r["text"]):
            continue
        m = SERVES.search(r["text"])
        if not m:
            findings.append(f"{r['file']}:{r['line']}: engineering requirement '{rid}' has no 'Serves: <ID>'")
            continue
        for target in (t.strip() for t in m.group(1).split(",")):
            if target not in reqs or reqs[target]["retired"]:
                findings.append(f"{r['file']}:{r['line']}: '{rid}' serves unknown or retired '{target}'")
    if cfg["required_captures"]:
        manifest = specs / cfg["goldens_manifest"]
        names = set(re.findall(r"[a-z0-9-]+", manifest.read_text(encoding="utf-8"))) if manifest.exists() else set()
        for screen, states in cfg["required_captures"].items():
            for state in states:
                if not any(f"-{screen}-" in f"-{nm}-" and f"-{state}-" in f"-{nm}-" for nm in names):
                    findings.append(f"{cfg['goldens_manifest']}:0: screen '{screen}' has no capture for state '{state}'")
    return findings


def check_citations_terms_stubs(specs: Path, cfg: dict, tokens: dict, strings: dict) -> list[str]:
    findings = []
    string_keys = set().union(*strings.values()) if strings else set()
    terms = sorted(cfg["stack_terms"], key=len, reverse=True)
    term_re = re.compile(r"(?i)\b(" + "|".join(re.escape(t).replace(r"\ ", r"[\s-]+") for t in terms) + r")\b") if terms else None
    cs = cfg["stack_terms_case_sensitive"]
    cs_re = re.compile(r"\b(" + "|".join(re.escape(t) for t in cs) + r")\b") if cs else None
    stub_ok = [re.compile(p) for p in cfg["stub_allowed_lines"]]
    for f in sorted(specs.rglob("*")):
        if not f.is_file() or f.suffix not in cfg["scan_suffixes"]:
            continue
        rel = f.relative_to(specs).as_posix()
        text = f.read_text(encoding="utf-8")
        exempt = any(fnmatch.fnmatch(rel, g) for g in cfg["stack_terms_exempt"])
        if f.name in cfg["stub_files"]:
            for n, line in enumerate(text.splitlines(), start=1):
                if line.strip() and not line.startswith("#") and not any(p.match(line) for p in stub_ok):
                    findings.append(f"{rel}:{n}: stub platform file has content beyond its heading")
                    break
        for n, line in enumerate(text.splitlines(), start=1):
            if f.suffix == ".md":
                for key in TOKEN_REF.findall(line):
                    if key not in tokens:
                        findings.append(f"{rel}:{n}: unknown token '{key}'")
                for key in STRING_REF.findall(line):
                    if key not in string_keys:
                        findings.append(f"{rel}:{n}: unknown string '{key}'")
            if not exempt:
                spans = []  # longest match wins, so "Jetpack Compose" is not also reported as "Compose"
                for m in sorted((m for r in (term_re, cs_re) if r for m in r.finditer(line)),
                                key=lambda m: (m.start(), -len(m.group(1)))):
                    if not spans or m.start() >= spans[-1].end():
                        spans.append(m)
                findings += [f"{rel}:{n}: banned stack term '{m.group(1)}'" for m in spans]
    return findings


def check_vectors(specs: Path, cfg: dict) -> list[str]:
    findings = []
    ref_dir = (specs / cfg["reference_dir"]).resolve()
    for vf in vector_files(specs, cfg):
        rel = vf.relative_to(specs).as_posix()
        try:
            cases = json.loads(vf.read_text(encoding="utf-8"))["cases"]
        except (ValueError, KeyError, TypeError) as e:
            findings.append(f"{rel}:0: vector file is malformed ({type(e).__name__}: {e})")
            continue
        ref = ref_dir / f"{vf.stem}.py"
        if not ref.exists():
            continue  # a reference is optional in the starter; the full checker should require one
        try:
            spec = importlib.util.spec_from_file_location(f"_ref_{vf.stem}", ref)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            evaluate = mod.evaluate
        except Exception as e:  # noqa: BLE001 - any load failure is a finding
            findings.append(f"{rel}:0: reference '{ref.name}' failed to load: {type(e).__name__}: {e}")
            continue
        for case in cases:
            cid = case.get("id", "?")
            try:
                got = evaluate(case["input"])
            except Exception as e:  # noqa: BLE001
                findings.append(f"{rel}:0: vector '{cid}' raised {type(e).__name__}: {e}")
                continue
            if got != case.get("expect"):
                findings.append(f"{rel}:0: vector '{cid}' expected {json.dumps(case.get('expect'), ensure_ascii=False)}"
                                f" got {json.dumps(got, ensure_ascii=False)}")
    return findings


def change_summary(old: Path, new: Path, cfg: dict) -> str:
    old_reqs, _ = parse_requirements(old, cfg)
    new_reqs, _ = parse_requirements(new, cfg)
    added = [i for i in new_reqs if i not in old_reqs]
    retired = [i for i in new_reqs if new_reqs[i]["retired"] and i in old_reqs and not old_reqs[i]["retired"]]
    removed = [i for i in old_reqs if i not in new_reqs]
    changed = [i for i in new_reqs if i in old_reqs and i not in retired and new_reqs[i]["text"] != old_reqs[i]["text"]]
    out = [f"# Spec changes since {old}", ""]
    out += [f"## Added ({len(added)})"] + [f"- {i} [{new_reqs[i]['file']}] {new_reqs[i]['text']}" for i in added] + [""]
    out += [f"## Changed ({len(changed)})"]
    for i in changed:
        out += [f"- {i} [{new_reqs[i]['file']}]", f"  - old: {old_reqs[i]['text']}", f"  + new: {new_reqs[i]['text']}"]
    out += ["", f"## Retired ({len(retired)})"] + [f"- {new_reqs[i]['text']}" for i in retired] + [""]
    if removed:
        out += [f"## Removed without retiring ({len(removed)}): IDs must be kept as Retired"] + [f"- {i}" for i in removed] + [""]
    (ot, os_), (nt, ns) = load_values(old, cfg), load_values(new, cfg)
    vals = [f"- token:{k}  {json.dumps(ot.get(k))} -> {json.dumps(nt.get(k))}"
            for k in sorted(set(ot) | set(nt)) if not isinstance(nt.get(k, ot.get(k)), dict) and ot.get(k) != nt.get(k)]
    for lang in sorted(set(os_) | set(ns)):
        o, n = os_.get(lang, {}), ns.get(lang, {})
        vals += [f"- string:{k} ({lang})  {json.dumps(o.get(k), ensure_ascii=False)} -> {json.dumps(n.get(k), ensure_ascii=False)}"
                 for k in sorted(set(o) | set(n)) if not isinstance(n.get(k, o.get(k)), dict) and o.get(k) != n.get(k)]
    out += [f"## Values ({len(vals)})"] + vals
    return "\n".join(out)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Starter spec checker")
    ap.add_argument("specs")
    ap.add_argument("--config")
    ap.add_argument("--changes-since", metavar="OLD_SPECS_DIR")
    args = ap.parse_args(argv)
    specs = Path(args.specs)
    if not specs.is_dir():
        print(f"not a directory: {specs}", file=sys.stderr)
        return 2
    cfg = load_config(specs, args.config)
    if args.changes_since:
        print(change_summary(Path(args.changes_since), specs, cfg))
        return 0
    tokens, strings = load_values(specs, cfg)
    reqs, findings = parse_requirements(specs, cfg)
    findings += check_trace(specs, cfg, reqs)
    findings += check_citations_terms_stubs(specs, cfg, tokens, strings)
    findings += check_vectors(specs, cfg)
    findings += check_serves_and_captures(specs, cfg, reqs)
    for f in findings:
        print(f)
    live = sum(1 for r in reqs.values() if not r["retired"])
    print(f"{'FAIL' if findings else 'OK'}: {len(reqs)} requirement IDs ({live} live), {len(findings)} findings"
          " (structural checks of the spec set, not a test of any app)")
    return 1 if findings else 0


if __name__ == "__main__":
    sys.exit(main())
