"""Judge of a captured log for one forced failure (ERRS-C-101, ERRS-W-001), used on every flow that forces a failure.

Input: {"lines": [{"source": "daemon_stderr" | "daemon_stdout" | "browser_console", "level": "warn" | "info" | "error"
                   | "log", "text": str}],
        "expect": {"source": str, "count": int, "names": [str], "forbidden": [str]}}
A line is the site's warn line when it contains every one of `names` (the component, what was being done and the
error's message or code, plus any identifier the criterion names).
Output: {"verdict": "pass" | "fail", "violations": sorted unique names}:
  count_mismatch  the number of warn-level lines at the expected source that are the site's line is not `count`
  wrong_channel   the site's line was written at another source or another level
  leak            some line, at any source, contains a forbidden text (token, prompt, contents, keys, event data)
"""


def evaluate(case: dict) -> dict:
    expect, lines = case["expect"], case["lines"]
    site_lines = [line for line in lines if all(name in line["text"] for name in expect["names"])]
    on_channel = [line for line in site_lines if line["source"] == expect["source"] and line["level"] == "warn"]
    violations = set()
    if len(on_channel) != expect["count"]:
        violations.add("count_mismatch")
    if len(on_channel) != len(site_lines):
        violations.add("wrong_channel")
    if any(secret in line["text"] for line in lines for secret in expect["forbidden"]):
        violations.add("leak")
    return {"verdict": "fail" if violations else "pass", "violations": sorted(violations)}
