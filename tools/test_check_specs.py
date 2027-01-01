"""Tests of tools/check_specs.py: one valid spec set, and one broken variant per rule.

Run: python3 -B tools/test_check_specs.py
"""
import contextlib
import importlib.util
import io
import json
import tempfile
import unittest
from pathlib import Path

CHECKER_PATH = Path(__file__).resolve().parent / "check_specs.py"
module_spec = importlib.util.spec_from_file_location("check_specs", CHECKER_PATH)
check_specs = importlib.util.module_from_spec(module_spec)
module_spec.loader.exec_module(check_specs)

COMMON = """# Demo · common

Scope: demo. Not in scope: nothing.

| Key | English |
|---|---|
| `string:demo.title` | Demo |

| Key | Value |
|---|---|
| `value:demo.max` | 3 |

- **DEMO-C-001** Shows `string:demo.title` up to `value:demo.max` times.
  - **DEMO-C-001.1** `DEMO-C-101` The title shows.
- **DEMO-C-101** Engineering. Serves: DEMO-C-001. The title comes from the catalogue.
"""
CHECKS = """# Checks

### flow:demo-title
**Criteria:** DEMO-C-001.1
```yaml
- assertVisible: {id: demo.title}
```
"""
TRACE = """# Trace

- DEMO-C-001: flow:demo-title, vector:demo_double/d-1
- DEMO-C-101: flow:demo-title
"""
VECTORS = {"function": "demo_double", "cases": [{"id": "d-1", "input": {"n": 2}, "expect": {"n": 4}}]}
REFERENCE = "def evaluate(case):\n    return {'n': case['n'] * 2}\n"


class CheckSpecsTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        root = Path(self.temporary.name)
        self.specs = root / "specs"
        self.reference = root / "tools" / "reference" / "demo_double.py"
        self.write("demo/common.md", COMMON)
        self.write("demo/validation/checks.md", CHECKS)
        self.write("demo/validation/trace.md", TRACE)
        self.write("demo/validation/test-ids.json", json.dumps({"ids": ["demo.title"]}))
        self.write("demo/validation/vectors/demo_double.json", json.dumps(VECTORS))
        self.reference.parent.mkdir(parents=True)
        self.reference.write_text(REFERENCE, encoding="utf-8")

    def tearDown(self):
        self.temporary.cleanup()

    def write(self, relative: str, text: str) -> None:
        path = self.specs / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")

    def edit(self, relative: str, old: str, new: str) -> None:
        path = self.specs / relative
        text = path.read_text(encoding="utf-8")
        self.assertIn(old, text)
        path.write_text(text.replace(old, new), encoding="utf-8")

    def run_checker(self, *arguments: str) -> tuple[int, str]:
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            code = check_specs.main([str(self.specs), *arguments])
        return code, output.getvalue()

    def assert_finding(self, fragment: str) -> None:
        code, output = self.run_checker()
        self.assertEqual(code, 1, output)
        self.assertIn(fragment, output)

    def test_valid_set_passes(self):
        code, output = self.run_checker()
        self.assertEqual(code, 0, output)

    def test_untraced_requirement(self):
        self.edit("demo/validation/trace.md", "- DEMO-C-101: flow:demo-title\n", "")
        self.assert_finding("untraced requirement 'DEMO-C-101'")

    def test_criterion_not_written(self):
        self.edit("demo/validation/checks.md", "**Criteria:** DEMO-C-001.1", "**Criteria:** none")
        self.assert_finding("criterion 'DEMO-C-001.1' is not written")

    def test_longer_criterion_id_does_not_count_as_written(self):
        self.edit("demo/validation/checks.md", "**Criteria:** DEMO-C-001.1", "**Criteria:** DEMO-C-001.12")
        self.assert_finding("criterion 'DEMO-C-001.1' is not written")

    def test_unknown_method(self):
        self.edit("demo/validation/trace.md", "- DEMO-C-101: flow:demo-title", "- DEMO-C-101: flow:missing")
        self.assert_finding("names no '### flow:missing' block")

    def test_orphan_method(self):
        self.write("demo/validation/checks.md", CHECKS + "\n### inspect:unused\n")
        self.assert_finding("method 'inspect:unused' is used by no trace line")

    def test_vector_disagrees_with_reference(self):
        wrong = {"function": "demo_double", "cases": [{"id": "d-1", "input": {"n": 2}, "expect": {"n": 5}}]}
        self.write("demo/validation/vectors/demo_double.json", json.dumps(wrong))
        self.assert_finding("vector 'd-1' expected")

    def test_vector_without_reference(self):
        self.reference.unlink()
        self.assert_finding("no reference implementation")

    def test_unknown_string(self):
        self.edit("demo/common.md", "Shows `string:demo.title`", "Shows `string:demo.subtitle`")
        self.assert_finding("unknown string 'demo.subtitle'")

    def test_unknown_value(self):
        self.edit("demo/common.md", "`value:demo.max` times", "`value:demo.min` times")
        self.assert_finding("unknown value 'demo.min'")

    def test_string_family_citation_resolves(self):
        self.edit("demo/common.md", "Scope: demo.", "Scope: demo, text from `string:demo.` keys.")
        code, output = self.run_checker()
        self.assertEqual(code, 0, output)

    def test_unknown_test_id(self):
        self.edit("demo/validation/checks.md", "{id: demo.title}", "{id: demo.missing}")
        self.assert_finding("unknown test id 'demo.missing'")

    def test_unknown_test_id_in_within(self):
        self.edit("demo/validation/checks.md", "{id: demo.title}", "{id: demo.title, within: demo.panel}")
        self.assert_finding("unknown test id 'demo.panel'")

    def test_id_key_not_first_in_step_is_checked(self):
        self.edit("demo/validation/checks.md", "{id: demo.title}", "{text: shown, id: demo.missing}")
        self.assert_finding("unknown test id 'demo.missing'")

    def test_word_ending_in_id_is_not_a_selector(self):
        self.edit("demo/validation/checks.md", "{id: demo.title}", "{id: demo.title, job_id: anything}")
        code, output = self.run_checker()
        self.assertEqual(code, 0, output)

    def test_engineering_without_serves(self):
        self.edit("demo/common.md", "Serves: DEMO-C-001. ", "")
        self.assert_finding("has no 'Serves:'")

    def test_banned_stack_term(self):
        self.edit("demo/common.md", "Scope: demo.", "Scope: demo in Kotlin.")
        self.assert_finding("banned stack term 'Kotlin'")

    def test_duplicate_id(self):
        self.edit("demo/common.md", "- **DEMO-C-101**", "- **DEMO-C-001**")
        self.assert_finding("duplicate id 'DEMO-C-001'")

    def test_deferred_ref_is_a_note_not_a_finding(self):
        self.edit("demo/validation/trace.md", "- DEMO-C-101: flow:demo-title",
                  "- DEMO-C-101: flow:demo-title, deferred:owner-question")
        code, output = self.run_checker()
        self.assertEqual(code, 0, output)
        self.assertIn("note: demo/validation/trace.md", output)

    def test_scope_excludes_nested_sub_feature(self):
        self.write("demo/sub/common.md", "# Sub\n\n- **SUB-C-001** Untraced.\n")
        self.assertEqual(self.run_checker()[0], 1)
        code, output = self.run_checker("--scope", "demo")
        self.assertEqual(code, 0, output)
        self.assertEqual(self.run_checker("--scope", "demo/sub")[0], 1)


if __name__ == "__main__":
    unittest.main()
