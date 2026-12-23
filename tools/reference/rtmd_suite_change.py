"""Whether one change to an existing test file, judged by its diff against the base commit, is of a kind RTMD-C-002.11
to RTMD-C-002.14 allow (RTMD-C-002.10, RTMD-C-101). Applied to every changed hunk of the existing suites.

Input: one change, by "kind":
  import          {"before": [{"module", "names"}], "after": [...]}: every import statement of the test file at the
                  base commit and at the candidate, names as the test binds them (`a as b` is `b`).
  assertion       {"pinnedBefore": "old_malformed_reading" | "other", "changedBy": requirement IDs the corpus lists
                  for the case of that route and body, "pinsAfter": "malformed_answer" | "capped_reader_malformed"
                  | "other"}
  source_reading  {"before": the line at the base commit, "after": the line at the candidate}
  removed_check   {"asserts": "decision_call_line_count" | "other"}: a whole test removed, by what it asserted.
  anything else   any other change (an assertion, test name, skip marker or timeout changed, a test removed).
Output: {"allowed": bool, "reasons": sorted names of what makes it not allowed}:
  names_changed            the union of imported names differs
  not_malformed_reading    the assertion did not pin the old reading of a malformed body
  not_listed_by_rtmd_c_011 the corpus does not list RTMD-C-011 for that route and body
  wrong_new_answer         the assertion does not now pin RTMD-C-011's answer or the capped reader's malformed result
  not_path_only            the lines differ in more than file path literals and lists of them
  not_the_retired_check    the removed test is not the one counting the code-routine decision's call lines
  not_allowed              a change of no allowed kind
"""
import re

FIX_REQUIREMENT = "RTMD-C-011"
NEW_MALFORMED_ANSWERS = {"malformed_answer", "capped_reader_malformed"}
RETIRED_CHECK = "decision_call_line_count"
STRING_LITERAL = re.compile(r"""'[^'\\]*'|"[^"\\]*"|`[^`\\$]*`""")
FILE_PATH = re.compile(r"[\w.\-/]*[\w\-]\.(?:ts|tsx|js|mjs|cjs|json)")
PATH_PLACEHOLDER = "<path>"
PATH_LIST = re.compile(rf"\[\s*{re.escape(PATH_PLACEHOLDER)}(?:\s*,\s*{re.escape(PATH_PLACEHOLDER)})*\s*,?\s*\]")


def evaluate(change: dict) -> dict:
    judge = JUDGES.get(change["kind"], lambda _: {"not_allowed"})
    reasons = judge(change)
    return {"allowed": not reasons, "reasons": sorted(reasons)}


def import_reasons(change: dict) -> set[str]:
    return set() if imported_names(change["before"]) == imported_names(change["after"]) else {"names_changed"}


def imported_names(statements: list[dict]) -> set[str]:
    return {name for statement in statements for name in statement["names"]}


def assertion_reasons(change: dict) -> set[str]:
    reasons = set()
    if change["pinnedBefore"] != "old_malformed_reading":
        reasons.add("not_malformed_reading")
    if FIX_REQUIREMENT not in change["changedBy"]:
        reasons.add("not_listed_by_rtmd_c_011")
    if change["pinsAfter"] not in NEW_MALFORMED_ANSWERS:
        reasons.add("wrong_new_answer")
    return reasons


def source_reading_reasons(change: dict) -> set[str]:
    return set() if without_paths(change["before"]) == without_paths(change["after"]) else {"not_path_only"}


def without_paths(line: str) -> str:
    replaced = STRING_LITERAL.sub(lambda literal: path_or_literal(literal.group(0)), line)
    return PATH_LIST.sub(f"[{PATH_PLACEHOLDER}...]", replaced)


def path_or_literal(literal: str) -> str:
    return PATH_PLACEHOLDER if FILE_PATH.fullmatch(literal[1:-1]) else literal


def removed_check_reasons(change: dict) -> set[str]:
    return set() if change["asserts"] == RETIRED_CHECK else {"not_the_retired_check"}


JUDGES = {
    "import": import_reasons,
    "assertion": assertion_reasons,
    "source_reading": source_reading_reasons,
    "removed_check": removed_check_reasons,
}
