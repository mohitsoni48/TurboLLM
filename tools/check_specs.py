#!/usr/bin/env python3
r"""Spec checker for the Dexter spec set under specs/ (Python 3 standard library only).

Usage:
    python3 -B tools/check_specs.py specs [--config cfg.json] [--scope <dir under specs>] [--trace]
    python3 -B tools/check_specs.py specs --changes-since <old-specs-dir>

A pass is structural only: it proves the spec set is consistent, never that an app behaves.

Findings (one line each, `path:line: message`; exit code 1 when any is in scope):
  - requirement and criterion IDs: format and duplicates (`**AREA-C-001**`, `**AREA-C-001.1**`)
  - every live requirement has one trace line in some `<feature>/validation/trace.md`
  - every trace line names a known, live requirement, once
  - trace refs use a known kind; method refs name a `### kind:name` block in a checks.md,
    vector refs `vector:<stem>/<case>` name an existing vector case
  - every declared method and vector case is used by a trace line
  - every criterion ID is written somewhere in its feature's validation folder
  - `string:` and `value:` citations resolve, either against catalogue files or against the
    `| \`string:key\` | ... |` and `| \`value:key\` | ... |` tables that spec files declare
  - banned stack terms in spec files, outside validation folders and allowlisted paths
  - heading-only platform stubs
  - vectors/<stem>.json cases agree with tools/reference/<stem>.py `evaluate(input)`, which must exist
  - test ID selectors in a checks.md (`{id: <test-id>}`, and `within: <test-id>` or any other key listed in
    the `test_id_keys` setting, inside a `{...}` step) are declared in that folder's test-ids.json
  - `Engineering.` requirements serve a live requirement

Notes (printed, never failing):
  - `deferred:<reason>` trace refs, so an open owner question stays visible in every run.

--scope limits reported findings to files under one feature folder, excluding nested
sub-feature folders (a nested folder that has its own common.md), so parallel authors of
sub-features do not block each other. Requirement IDs are still read from the whole set.
"""
import argparse
import fnmatch
import importlib.util
import json
import re
import sys
from dataclasses import dataclass
from pathlib import Path

sys.dont_write_bytecode = True

DEFAULTS = {
    "tokens": "foundation/tokens.json",
    "strings_dir": "localisation/strings",
    "reference_dir": "../tools/reference",
    "requirement_pattern": r"^[A-Z][A-Z0-9]*-[CAIW]-\d{3}$",
    "criterion_pattern": r"^[A-Z][A-Z0-9]*-[CAIW]-\d{3}\.\d+$",
    "trace_exempt_prefixes": ["VER-"],
    "stub_files": ["ios.md"],
    "stub_allowed_lines": [r"^Status: stub\b.*$"],
    "stack_terms": [
        "jetpack compose", "kotlin", "java", "swiftui", "uikit", "flutter", "dart",
        "react native", "javascript", "typescript", "xamarin", "maui", "expo", "ionic", "cordova",
        "capacitor", "electron", "angular", "vue", "svelte", "skia", "impeller", "hermes",
        "lazycolumn", "statefulwidget", "statelesswidget", "flatlist", "viewmodel", "setstate",
    ],
    "stack_terms_case_sensitive": ["Compose", "React", "Swift", "Material"],
    "stack_terms_exempt": ["*/validation/*", "spec-checker.json"],
    "scan_suffixes": [".md", ".json"],
    "ref_kinds": ["vector", "flow", "golden", "measure", "inspect", "review", "contract", "a11y",
                  "checker", "deferred"],
    "method_kinds": ["flow", "measure", "inspect", "contract", "a11y", "review"],
    "test_id_keys": ["id", "within"],
}

ID_DECL = re.compile(r"^\s*(?:[-*]\s+|#+\s+)\*\*([A-Z][A-Z0-9]*-[A-Za-z0-9.-]+)\*\*")
RETIRED_MARK = re.compile(r"\*\*[A-Za-z0-9.-]+\*\*\s+Retired:")
ENGINEERING = re.compile(r"\*\*\s+Engineering\.")
SERVES = re.compile(r"Serves:\s*([A-Za-z0-9-]+(?:\s*,\s*[A-Za-z0-9-]+)*)")
STRING_REF = re.compile(r"`string:([A-Za-z0-9_.*-]+)`")
VALUE_REF = re.compile(r"`value:([A-Za-z0-9_.-]+)`")
TOKEN_REF = re.compile(r"`token:([A-Za-z0-9_.-]+)`")
TABLE_DECL = re.compile(r"^\|\s*`(string|value):([A-Za-z0-9_.-]+)`\s*\|")
TRACE_LINE = re.compile(r"^- ([A-Za-z0-9-]+):\s+(\S.*?)\s*$")
METHOD_BLOCK = re.compile(r"^###\s+([a-z0-9]+):([A-Za-z0-9_./-]+)\s*$")


@dataclass(frozen=True)
class Finding:
    path: str
    line: int
    message: str

    def __str__(self) -> str:
        return f"{self.path}:{self.line}: {self.message}"


@dataclass
class Requirement:
    path: str
    line: int
    text: str
    is_retired: bool
    is_criterion: bool


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Dexter spec checker")
    parser.add_argument("specs")
    parser.add_argument("--config")
    parser.add_argument("--scope", help="report findings only for this feature folder, relative to specs")
    parser.add_argument("--trace", action="store_true", help="print the requirement-to-check table")
    parser.add_argument("--changes-since", metavar="OLD_SPECS_DIR")
    args = parser.parse_args(argv)
    specs = Path(args.specs)
    if not specs.is_dir():
        print(f"not a directory: {specs}", file=sys.stderr)
        return 2
    config = load_config(specs, args.config)
    if args.changes_since:
        print(change_summary(Path(args.changes_since), specs, config))
        return 0
    findings = collect_findings(specs, config)
    reported = [f for f in findings if in_scope(specs, f.path, args.scope)]
    for finding in reported:
        print(finding)
    trace, _ = read_trace(specs)
    for path, line, note in deferred_refs(trace):
        if in_scope(specs, path, args.scope):
            print(f"note: {path}:{line}: {note}")
    if args.trace:
        print_trace_table(trace, args.scope, specs)
    print(f"{'FAIL' if reported else 'OK'}: {len(reported)} findings{' in ' + args.scope if args.scope else ''}"
          " (structural checks of the spec set, not a test of any app)")
    return 1 if reported else 0


def collect_findings(specs: Path, config: dict) -> list["Finding"]:
    requirements, findings = parse_requirements(specs, config)
    trace, trace_findings = read_trace(specs)
    findings += trace_findings
    findings += check_trace(specs, config, requirements, trace)
    findings += check_criteria_written(specs, config, requirements)
    findings += check_citations(specs, config)
    findings += check_stack_terms_and_stubs(specs, config)
    findings += check_vectors(specs, config)
    findings += check_test_ids(specs, config)
    findings += check_serves(requirements)
    return findings


def load_config(specs: Path, path: str | None) -> dict:
    config = dict(DEFAULTS)
    config_file = Path(path) if path else specs / "spec-checker.json"
    if config_file.exists():
        config.update(json.loads(config_file.read_text(encoding="utf-8")))
    return config


def in_scope(specs: Path, path: str, scope: str | None) -> bool:
    if not scope:
        return True
    scope_parts = Path(scope).parts
    parts = Path(path).parts
    if parts[:len(scope_parts)] != scope_parts:
        return False
    nested = parts[len(scope_parts):-1]
    return not any((specs.joinpath(*scope_parts, *nested[:depth + 1]) / "common.md").exists()
                   for depth in range(len(nested)))


def is_validation_file(specs: Path, path: Path) -> bool:
    return "validation" in path.relative_to(specs).parts[:-1]


def spec_files(specs: Path) -> list[Path]:
    return [md for md in sorted(specs.rglob("*.md")) if not is_validation_file(specs, md)]


def markdown_lines(text: str):
    """Yield (line_number, line, is_in_fence) for a Markdown text."""
    is_in_fence = False
    for number, line in enumerate(text.splitlines(), start=1):
        if line.strip().startswith("```"):
            is_in_fence = not is_in_fence
            continue
        yield number, line, is_in_fence


def parse_requirements(specs: Path, config: dict) -> tuple[dict[str, Requirement], list[Finding]]:
    requirements, findings = {}, []
    requirement_id = re.compile(config["requirement_pattern"])
    criterion_id = re.compile(config["criterion_pattern"])
    for md in spec_files(specs):
        rel = md.relative_to(specs).as_posix()
        current = None
        for number, line, is_in_fence in markdown_lines(md.read_text(encoding="utf-8")):
            if is_in_fence:
                continue
            declared = ID_DECL.match(line)
            if declared:
                rid = declared.group(1)
                current = None
                is_criterion = bool(criterion_id.match(rid))
                if not (is_criterion or requirement_id.match(rid)):
                    findings.append(Finding(rel, number, f"bad requirement id '{rid}'"))
                elif rid in requirements:
                    first = requirements[rid]
                    findings.append(Finding(rel, number, f"duplicate id '{rid}' (first at {first.path}:{first.line})"))
                else:
                    current = rid
                    text = re.sub(r"^\s*(?:[-*]|#+)\s+", "", line)
                    requirements[rid] = Requirement(rel, number, text, bool(RETIRED_MARK.search(line)), is_criterion)
            elif current and line.startswith((" ", "\t")) and line.strip():
                requirements[current].text += " " + line.strip()
            elif line.startswith(("#", "- ", "* ")) or not line.strip():
                current = None
    return requirements, findings


def read_trace(specs: Path) -> tuple[list[tuple[str, int, str, list[str]]], list[Finding]]:
    """Every trace line as (path, line, requirement id, refs)."""
    lines, findings = [], []
    for md in sorted(specs.glob("**/validation/trace.md")):
        rel = md.relative_to(specs).as_posix()
        for number, line, is_in_fence in markdown_lines(md.read_text(encoding="utf-8")):
            if is_in_fence or not line.startswith("- "):
                continue
            parsed = TRACE_LINE.match(line)
            if not parsed:
                findings.append(Finding(rel, number, "malformed trace line"))
                continue
            refs = [ref.strip() for ref in parsed.group(2).split(",")]
            lines.append((rel, number, parsed.group(1), refs))
    return lines, findings


def declared_methods(specs: Path) -> dict[str, str]:
    """Every `### kind:name` method, mapped to the checks file that declares it."""
    found = {}
    for md in sorted(specs.glob("**/validation/checks.md")):
        for _, line, is_in_fence in markdown_lines(md.read_text(encoding="utf-8")):
            block = METHOD_BLOCK.match(line)
            if block and not is_in_fence:
                found[f"{block.group(1)}:{block.group(2)}"] = md.relative_to(specs).as_posix()
    return found


def vector_files(specs: Path) -> list[Path]:
    return sorted(specs.glob("**/validation/vectors/*.json"))


def vector_cases(specs: Path) -> dict[str, str]:
    """Every `stem/case-id`, mapped to its vector file."""
    found = {}
    for vector_file in vector_files(specs):
        try:
            cases = json.loads(vector_file.read_text(encoding="utf-8"))["cases"]
        except (ValueError, KeyError, TypeError):
            continue  # check_vectors reports the malformed file
        for case in cases:
            found[f"{vector_file.stem}/{case.get('id')}"] = vector_file.relative_to(specs).as_posix()
    return found


def check_trace(specs: Path, config: dict, requirements: dict, trace: list) -> list[Finding]:
    findings, traced, used = [], {}, set()
    methods, vectors = declared_methods(specs), vector_cases(specs)
    for path, line, rid, refs in trace:
        requirement = requirements.get(rid)
        if requirement is None or requirement.is_criterion:
            findings.append(Finding(path, line, f"trace for unknown requirement '{rid}'"))
        elif requirement.is_retired:
            findings.append(Finding(path, line, f"trace for retired id '{rid}'"))
        elif rid in traced:
            findings.append(Finding(path, line, f"duplicate trace for '{rid}' (first at {traced[rid]})"))
        else:
            traced[rid] = f"{path}:{line}"
        for ref in refs:
            used.add(ref)
            findings += check_ref(path, line, ref, config, methods, vectors)
    for method, path in sorted(methods.items()):
        if method not in used:
            findings.append(Finding(path, 0, f"method '{method}' is used by no trace line"))
    used_vectors = {ref.partition(":")[2] for ref in used if ref.startswith("vector:")}
    for case, path in sorted(vectors.items()):
        if case not in used_vectors:
            findings.append(Finding(path, 0, f"vector case '{case}' is used by no trace line"))
    exempt = tuple(config["trace_exempt_prefixes"])
    for rid, requirement in requirements.items():
        if requirement.is_criterion or requirement.is_retired or rid.startswith(exempt) or rid in traced:
            continue
        findings.append(Finding(requirement.path, requirement.line, f"untraced requirement '{rid}'"))
    return findings


def check_ref(path: str, line: int, ref: str, config: dict, methods: dict, vectors: dict) -> list[Finding]:
    kind, separator, value = ref.partition(":")
    if not separator or not value.strip() or kind not in config["ref_kinds"]:
        return [Finding(path, line, f"bad trace ref '{ref}'")]
    if kind in config["method_kinds"] and ref not in methods:
        return [Finding(path, line, f"trace ref '{ref}' names no '### {ref}' block in a checks file")]
    if kind == "vector" and value not in vectors:
        return [Finding(path, line, f"trace ref '{ref}' names no vector case")]
    return []


def check_criteria_written(specs: Path, config: dict, requirements: dict) -> list[Finding]:
    """Each criterion ID must appear in the validation folder of the feature that declares it."""
    findings, written = [], {}
    for criterion_id, criterion in requirements.items():
        if not criterion.is_criterion or criterion.is_retired:
            continue
        validation = specs / Path(criterion.path).parent / "validation"
        if validation not in written:
            written[validation] = validation_text(validation, config)
        if not re.search(rf"(?<![\w.-]){re.escape(criterion_id)}(?![\w-]|\.\d)", written[validation]):
            findings.append(Finding(criterion.path, criterion.line,
                                    f"criterion '{criterion_id}' is not written in {validation.relative_to(specs)}"))
    return findings


def validation_text(validation: Path, config: dict) -> str:
    if not validation.is_dir():
        return ""
    return "\n".join(f.read_text(encoding="utf-8") for f in sorted(validation.rglob("*"))
                     if f.is_file() and f.suffix in config["scan_suffixes"])


def declared_keys(specs: Path, config: dict) -> tuple[set[str], set[str], set[str]]:
    """(token keys, string keys, value keys) from catalogue files and spec tables."""
    tokens_file = specs / config["tokens"]
    tokens = set(flatten(json.loads(tokens_file.read_text(encoding="utf-8")))) if tokens_file.exists() else set()
    strings_dir = specs / config["strings_dir"]
    strings = set()
    for catalogue in sorted(strings_dir.glob("*.json")) if strings_dir.is_dir() else []:
        strings |= set(flatten(json.loads(catalogue.read_text(encoding="utf-8"))))
    values = set()
    for md in spec_files(specs):
        for _, line, is_in_fence in markdown_lines(md.read_text(encoding="utf-8")):
            declared = TABLE_DECL.match(line)
            if declared and not is_in_fence:
                (strings if declared.group(1) == "string" else values).add(declared.group(2))
    return tokens, strings, values


def flatten(tree, prefix="") -> dict:
    flat = {}
    if isinstance(tree, dict):
        for key, value in tree.items():
            flat.update(flatten(value, f"{prefix}{key}."))
            flat[f"{prefix}{key}"] = value
    return flat


def check_citations(specs: Path, config: dict) -> list[Finding]:
    tokens, strings, values = declared_keys(specs, config)
    findings = []
    for md in sorted(specs.rglob("*.md")):
        rel = md.relative_to(specs).as_posix()
        for number, line, _ in markdown_lines(md.read_text(encoding="utf-8")):
            findings += [Finding(rel, number, f"unknown token '{k}'") for k in TOKEN_REF.findall(line) if k not in tokens]
            findings += [Finding(rel, number, f"unknown string '{k}'") for k in STRING_REF.findall(line)
                         if not is_declared_key(k, strings)]
            findings += [Finding(rel, number, f"unknown value '{k}'") for k in VALUE_REF.findall(line)
                         if not is_declared_key(k, values)]
    return findings


def is_declared_key(key: str, declared: set[str]) -> bool:
    """A key, or a `prefix.*` or `prefix.` family of keys of which at least one is declared."""
    if key.endswith(("*", ".")):
        return any(name.startswith(key.rstrip("*")) for name in declared)
    return key in declared


def check_stack_terms_and_stubs(specs: Path, config: dict) -> list[Finding]:
    findings = []
    terms = sorted(config["stack_terms"], key=len, reverse=True)
    any_case = re.compile(r"(?i)\b(" + "|".join(re.escape(t).replace(r"\ ", r"[\s-]+") for t in terms) + r")\b")
    exact_case = re.compile(r"\b(" + "|".join(re.escape(t) for t in config["stack_terms_case_sensitive"]) + r")\b")
    stub_lines = [re.compile(p) for p in config["stub_allowed_lines"]]
    for spec_file in sorted(specs.rglob("*")):
        if not spec_file.is_file() or spec_file.suffix not in config["scan_suffixes"]:
            continue
        rel = spec_file.relative_to(specs).as_posix()
        text = spec_file.read_text(encoding="utf-8")
        if spec_file.name in config["stub_files"]:
            findings += stub_findings(rel, text, stub_lines)
        if any(fnmatch.fnmatch(rel, pattern) for pattern in config["stack_terms_exempt"]):
            continue
        for number, line in enumerate(text.splitlines(), start=1):
            findings += [Finding(rel, number, f"banned stack term '{term}'")
                         for term in longest_matches(line, any_case, exact_case)]
    return findings


def stub_findings(rel: str, text: str, allowed: list) -> list[Finding]:
    for number, line in enumerate(text.splitlines(), start=1):
        if line.strip() and not line.startswith("#") and not any(p.match(line) for p in allowed):
            return [Finding(rel, number, "stub platform file has content beyond its heading")]
    return []


def longest_matches(line: str, *patterns) -> list[str]:
    """Matched terms, longest first at each position, so "Jetpack Compose" is not also "Compose"."""
    spans = []
    for match in sorted((m for p in patterns for m in p.finditer(line)), key=lambda m: (m.start(), -len(m.group(1)))):
        if not spans or match.start() >= spans[-1].end():
            spans.append(match)
    return [m.group(1) for m in spans]


def check_vectors(specs: Path, config: dict) -> list[Finding]:
    findings = []
    reference_dir = (specs / config["reference_dir"]).resolve()
    if str(reference_dir) not in sys.path:
        sys.path.insert(0, str(reference_dir))  # references share spec_values.py
    for vector_file in vector_files(specs):
        rel = vector_file.relative_to(specs).as_posix()
        try:
            cases = json.loads(vector_file.read_text(encoding="utf-8"))["cases"]
        except (ValueError, KeyError, TypeError) as error:
            findings.append(Finding(rel, 0, f"vector file is malformed ({type(error).__name__}: {error})"))
            continue
        evaluate = load_reference(reference_dir / f"{vector_file.stem}.py")
        if isinstance(evaluate, str):
            findings.append(Finding(rel, 0, evaluate))
            continue
        findings += [Finding(rel, 0, message) for message in disagreements(cases, evaluate)]
    return findings


def load_reference(path: Path):
    """The reference's evaluate function, or a message saying why it cannot be used."""
    if not path.exists():
        return f"no reference implementation at {path.name}"
    try:
        module_spec = importlib.util.spec_from_file_location(f"_reference_{path.stem}", path)
        module = importlib.util.module_from_spec(module_spec)
        module_spec.loader.exec_module(module)
        return module.evaluate
    except Exception as error:  # a reference that cannot load is reported, never a crash of the checker
        return f"reference '{path.name}' failed to load: {type(error).__name__}: {error}"


def disagreements(cases: list, evaluate) -> list[str]:
    messages, seen = [], set()
    for case in cases:
        case_id = case.get("id", "?")
        if case_id in seen:
            messages.append(f"duplicate vector case id '{case_id}'")
        seen.add(case_id)
        try:
            got = evaluate(case["input"])
        except Exception as error:  # a raising reference is a finding, never a crash of the checker
            messages.append(f"vector '{case_id}' raised {type(error).__name__}: {error}")
            continue
        if got != case.get("expect"):
            messages.append(f"vector '{case_id}' expected {json.dumps(case.get('expect'), ensure_ascii=False)}"
                            f" got {json.dumps(got, ensure_ascii=False)}")
    return messages


def test_id_selector(config: dict) -> re.Pattern:
    """A `key: <test-id>` pair inside a `{...}` step, for each key named in `test_id_keys`."""
    keys = "|".join(re.escape(key) for key in config["test_id_keys"])
    return re.compile(rf"[{{,]\s*(?:{keys}):\s*([A-Za-z0-9_.-]+)")


def check_test_ids(specs: Path, config: dict) -> list[Finding]:
    findings, selector = [], test_id_selector(config)
    for checks in sorted(specs.glob("**/validation/checks.md")):
        ids_file = checks.parent / "test-ids.json"
        declared = set(json.loads(ids_file.read_text(encoding="utf-8"))["ids"]) if ids_file.exists() else set()
        rel = checks.relative_to(specs).as_posix()
        for number, line, _ in markdown_lines(checks.read_text(encoding="utf-8")):
            findings += [Finding(rel, number, f"unknown test id '{test_id}'")
                         for test_id in selector.findall(line) if test_id not in declared]
    return findings


def check_serves(requirements: dict) -> list[Finding]:
    findings = []
    for rid, requirement in requirements.items():
        if requirement.is_retired or requirement.is_criterion or not ENGINEERING.search(requirement.text):
            continue
        serves = SERVES.search(requirement.text)
        if not serves:
            findings.append(Finding(requirement.path, requirement.line, f"engineering requirement '{rid}' has no 'Serves:'"))
            continue
        for target in (t.strip() for t in serves.group(1).split(",")):
            if target not in requirements or requirements[target].is_retired:
                findings.append(Finding(requirement.path, requirement.line,
                                        f"'{rid}' serves unknown or retired '{target}'"))
    return findings


def deferred_refs(trace: list):
    for path, line, rid, refs in trace:
        for ref in refs:
            if ref.startswith("deferred:"):
                yield path, line, f"{rid} {ref}"


def print_trace_table(trace: list, scope: str | None, specs: Path) -> None:
    print("| Requirement | Checks |")
    print("|---|---|")
    for path, _, rid, refs in trace:
        if in_scope(specs, path, scope):
            print(f"| {rid} | {', '.join(refs)} |")


def change_summary(old: Path, new: Path, config: dict) -> str:
    old_requirements, _ = parse_requirements(old, config)
    new_requirements, _ = parse_requirements(new, config)
    added = [i for i in new_requirements if i not in old_requirements]
    retired = [i for i in new_requirements if new_requirements[i].is_retired
               and i in old_requirements and not old_requirements[i].is_retired]
    removed = [i for i in old_requirements if i not in new_requirements]
    changed = [i for i in new_requirements if i in old_requirements and i not in retired
               and new_requirements[i].text != old_requirements[i].text]
    out = [f"# Spec changes since {old}", "", f"## Added ({len(added)})"]
    out += [f"- {i} [{new_requirements[i].path}] {new_requirements[i].text}" for i in added]
    out += ["", f"## Changed ({len(changed)})"]
    for i in changed:
        out += [f"- {i} [{new_requirements[i].path}]", f"  - old: {old_requirements[i].text}",
                f"  + new: {new_requirements[i].text}"]
    out += ["", f"## Retired ({len(retired)})"] + [f"- {new_requirements[i].text}" for i in retired]
    if removed:
        out += ["", f"## Removed without retiring ({len(removed)}): IDs must be kept as Retired"]
        out += [f"- {i}" for i in removed]
    return "\n".join(out)


if __name__ == "__main__":
    sys.exit(main())
