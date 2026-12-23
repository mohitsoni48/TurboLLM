"""TSUP-C-011.1 and TSUP-C-011.2: fixed delays used as waits in a test file (or a test-only module it imports).

A fixed delay is a promise the test awaits that settles on a real timer instead of on an observable effect:
`new Promise(... => setTimeout(...))` with any delay, including 0, and calls of delay helpers (`sleep`, `delay`,
`pause`, `settle`, or `wait` given a number). Advancing a controlled clock (`advanceTimersByTime` and the like) and
condition waits (`waitFor`) are not fixed delays. Comments are ignored.
Input: {"source": text}. Output: {"fixed_delays": [{"line": n, "kind": "timer_promise" | "delay_helper"}]} by line.
"""
import re

from tsup_source_text import line_of, without_comments

PATTERNS = (
    ("timer_promise", re.compile(r"new\s+Promise\s*(?:<[^>]*>)?\s*\(\s*\(?\s*\w*\s*\)?\s*=>\s*\{?\s*setTimeout\s*\(")),
    ("delay_helper", re.compile(r"(?<![\w.])(?:sleep|delay|pause|settle)\s*\(|(?<![\w.])wait\s*\(\s*\d")),
)


def evaluate(request: dict) -> dict:
    text = without_comments(request["source"])
    found = [{"line": line_of(text, match.start()), "kind": kind}
             for kind, pattern in PATTERNS for match in pattern.finditer(text)]
    return {"fixed_delays": sorted(found, key=lambda f: f["line"])}
