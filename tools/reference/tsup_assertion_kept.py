"""TSUP-C-001.5 and TSUP-C-002.4: the mechanical first pass of the assertion review.

Input: {"before": {test name: [assertion source]}, "after": {test name: [assertion source]},
        "retired": [test names], "renamed": {old: new}}.
An assertion is one assertion statement's source text; whitespace runs are collapsed before comparing. Every
assertion a test had on the base must still be in that test (under its new name if renamed); a retired test's
assertions are judged by TSUP-C-044.2 instead. A lost assertion goes to the reviewer, who passes it only when a
replacement in the same test asserts the same or more.
Output: {"kept": bool, "lost": [{"test": name, "assertion": normalised source}]}, in base order.
"""
import re

WHITESPACE = re.compile(r"\s+")


def evaluate(request: dict) -> dict:
    after, renamed, retired = request["after"], request.get("renamed", {}), set(request.get("retired", []))
    lost = []
    for test, assertions in request["before"].items():
        if test in retired:
            continue
        remaining = [normalised(a) for a in after.get(renamed.get(test, test), [])]
        for assertion in map(normalised, assertions):
            if assertion in remaining:
                remaining.remove(assertion)
            else:
                lost.append({"test": test, "assertion": assertion})
    return {"kept": not lost, "lost": lost}


def normalised(source: str) -> str:
    return WHITESPACE.sub(" ", source).strip()
