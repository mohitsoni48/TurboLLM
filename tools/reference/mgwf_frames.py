"""A video job's length turned into the frame count written to the graph (MGWF-C-063, MGWF-C-106).

Input: {"workflow": name, "range_s": [min, max], "default_s": seconds, "fps": frames per second,
        "frame_rule": {"multiple": n, "offset": k} (allowed counts are k, k + n, k + 2n, ...), "request_s": seconds
        or null}.
Output: {"frames": count, "length_s": count / fps} or {"refused": [{"field": "length", "rule", "min", "max",
        "workflow"}]}. The count is the allowed count nearest to length times fps, the lower one on a tie.
"""
from fractions import Fraction

RULE = "mgwf.rule.out_of_workflow_range"


def evaluate(case: dict) -> dict:
    low, high = case["range_s"]
    seconds = case["default_s"] if case["request_s"] is None else case["request_s"]
    if not low <= seconds <= high:
        return {"refused": [{"field": "length", "rule": RULE, "min": low, "max": high, "workflow": case["workflow"]}]}
    frames = nearest_allowed(Fraction(seconds) * case["fps"], case["frame_rule"])
    return {"frames": frames, "length_s": float(Fraction(frames, case["fps"]))}


def nearest_allowed(wanted: Fraction, rule: dict) -> int:
    multiple, offset = rule["multiple"], rule["offset"]
    if wanted <= offset:
        return offset
    below = offset + int((wanted - offset) // multiple) * multiple
    above = below + multiple
    return below if wanted - below <= above - wanted else above
