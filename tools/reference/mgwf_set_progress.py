"""The total progress a mode's row shows for its downloading model set (MGWF-C-023).

Input: {"totals": {file name: bytes}, "reports": [{"file", "received"}] in arrival order}.
Output: {"percents": the set's percent after each report}: received bytes over total bytes of the set, never lower
than the percent shown before, so a file restarting from zero (MGWF-C-025.3) holds the row's percent.
"""
from fractions import Fraction


def evaluate(case: dict) -> dict:
    received = {name: 0 for name in case["totals"]}
    total = sum(case["totals"].values())
    shown, percents = Fraction(0), []
    for report in case["reports"]:
        received[report["file"]] = report["received"]
        shown = max(shown, Fraction(100 * sum(received.values()), total))
        percents.append(float(shown))
    return {"percents": percents}
