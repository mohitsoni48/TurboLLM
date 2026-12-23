"""Which unexpected telemetry failures write a daemon log line (CHEF-C-041, CHEF-C-104): at most one per operation
every `value:chef.telemetry.log_interval_s` seconds, each operation counted on its own.

Input: {"failures": [{"operation": name, "at_s": seconds since start}]} in time order.
Output: {"logged": [indexes of the failures that write a line]}.
"""
from chef_spec_tables import number


def evaluate(case: dict) -> dict:
    interval = number("chef.telemetry.log_interval_s")
    last_line_at: dict[str, float] = {}
    logged = []
    for index, failure in enumerate(case["failures"]):
        previous = last_line_at.get(failure["operation"])
        if previous is None or failure["at_s"] - previous >= interval:
            last_line_at[failure["operation"]] = failure["at_s"]
            logged.append(index)
    return {"logged": logged}
