"""TSUP-C-001.1 and TSUP-C-001.2: every test that passed on the base passes on the candidate.

Input: {"before": {test name: outcome}, "after": {test name: outcome}, "retired": [test names], "renamed": {old: new}}
with outcome "pass", "fail", "skip" or "todo". A test retired under TSUP-C-044 may vanish; a renamed test is
compared under its new name. Tests that did not pass on the base are not judged.
Output: {"holds": bool, "regressed": [names], "vanished": [names]}, names sorted.
"""


def evaluate(request: dict) -> dict:
    after, renamed, retired = request["after"], request.get("renamed", {}), set(request.get("retired", []))
    passed_before = [name for name, outcome in request["before"].items() if outcome == "pass" and name not in retired]
    vanished = sorted(name for name in passed_before if renamed.get(name, name) not in after)
    regressed = sorted(name for name in passed_before
                       if renamed.get(name, name) in after and after[renamed.get(name, name)] != "pass")
    return {"holds": not vanished and not regressed, "regressed": regressed, "vanished": vanished}
