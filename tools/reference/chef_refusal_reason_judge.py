"""Judge of the reason written on a job the image engine refused (CHEF-C-063, CHEF-C-106): it names the engine's
error type and every node ID the refusal names, and holds no value taken from the request.

Input: {"refusal": {"error_type": text, "node_ids": [text]}, "request_values": [text], "reason": the job's reason}.
Output: {"verdict": "pass" | "fail", "violations": sorted names}:
  no_error_type     the reason does not hold the error type
  missing_node      a node ID the refusal names is not in the reason
  request_value     the reason holds a value from the request (a prompt, a file name, a number set by the job)
"""
import re


def evaluate(case: dict) -> dict:
    refusal, reason = case["refusal"], case["reason"]
    violations = set()
    if refusal["error_type"] not in reason:
        violations.add("no_error_type")
    if any(not re.search(rf"(?<![\w-]){re.escape(node)}(?![\w-])", reason) for node in refusal["node_ids"]):
        violations.add("missing_node")
    if any(value and value in reason for value in case["request_values"]):
        violations.add("request_value")
    return {"verdict": "fail" if violations else "pass", "violations": sorted(violations)}
