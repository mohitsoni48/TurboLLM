"""An imported workflow's range, default and frame settings for one field (MGWF-C-046, MGWF-C-105).

Input: {"mode": mode, "field": width | height | length | seed | steps, "set": {"min", "max", "default"} as entered
        (any may be absent), "file_value": the literal at the field's first target}
    or {"mode": video mode, "field": "frame_settings", "set": {"fps", "frame_rule": {"multiple", "offset"}} or {}}.
Output: {"range": [min, max], "default": n} or {"fps": n, "frame_rule": {...}}, or
        {"refused": "mgwf.range.error.wider", "params": {"field", "min", "max"}} naming the widest allowed bounds.
Length is in seconds. Bounds: the parent's steps, seed and length ranges and the mode's side range.
"""
from mgwf_spec_tables import number, parent_bounds


def evaluate(case: dict) -> dict:
    if case["field"] == "frame_settings":
        return frame_settings(case["set"])
    low, high = parent_bounds(case["field"], case["mode"])
    entered = case["set"]
    if any(not low <= entered[key] <= high for key in ("min", "max", "default") if key in entered):
        return {"refused": "mgwf.range.error.wider", "params": {"field": case["field"], "min": low, "max": high}}
    default = entered.get("default", case["file_value"])
    return {"range": [entered.get("min", low), entered.get("max", high)], "default": default}


def frame_settings(entered: dict) -> dict:
    return {"fps": entered.get("fps", number("mgwf.default.fps")),
            "frame_rule": entered.get("frame_rule", {"multiple": 1, "offset": 0})}
