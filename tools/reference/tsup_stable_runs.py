"""TSUP-C-002.1 to TSUP-C-002.3: a formerly flaky test is stable over value:tsup.stable_runs consecutive clean runs.

Input: {"expected": [test names that must run and pass], "runs": [{"exit": int, "retries": int,
        "outcomes": {test name: "pass" | "fail" | "skip" | "todo"}}]} in run order.
A run is clean when the runner exited 0, retried nothing, every expected test passed and no test failed. A name
pattern that selects nothing is caught because the expected test is then missing from the outcomes.
Output: {"stable": bool, "clean_runs": consecutive clean runs from the first, "first_unclean": 1-based run or null}.
"""
from tsup_spec_tables import number


def evaluate(request: dict) -> dict:
    expected = request["expected"]
    clean_runs = 0
    for run in request["runs"]:
        if not is_clean(run, expected):
            return {"stable": False, "clean_runs": clean_runs, "first_unclean": clean_runs + 1}
        clean_runs += 1
    return {"stable": clean_runs >= number("tsup.stable_runs"), "clean_runs": clean_runs, "first_unclean": None}


def is_clean(run: dict, expected: list) -> bool:
    outcomes = run["outcomes"]
    return (run["exit"] == 0 and run["retries"] == 0 and bool(expected)
            and all(outcomes.get(name) == "pass" for name in expected)
            and "fail" not in outcomes.values())
