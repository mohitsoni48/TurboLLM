"""An imported workflow's range, default and frame settings for one field (MGWF-C-046, MGWF-C-105).

Input: {"mode": mode, "field": width | height | length | seed | steps, "set": {"min", "max", "default"} as entered
        (any may be absent), "file_value": the literal at the field's first target, and for length "fps": the
        workflow's frames per second}
    or {"mode": video mode, "field": "frame_settings", "set": {"fps", "frame_rule": {"multiple", "offset"}} or {}}.
Output: {"range": [min, max], "default": n} or {"fps": n, "frame_rule": {...}}, or
        {"refused": "mgwf.range.error.wider", "params": {"field", "min", "max"}} naming the widest allowed bounds.
Length is in seconds; the file holds a frame count there, so an unset length default is that count over the frames
per second, clamped into the length range. Bounds: the parent's steps, seed and length ranges and the mode's side range.
"""
from fractions import Fraction

from mgwf_spec_tables import number, parent_bounds


def evaluate(case: dict) -> dict:
    if case["field"] == "frame_settings":
        return frame_settings(case["set"])
    low, high = parent_bounds(case["field"], case["mode"])
    entered = case["set"]
    if any(not low <= entered[key] <= high for key in ("min", "max", "default") if key in entered):
        return {"refused": "mgwf.range.error.wider", "params": {"field": case["field"], "min": low, "max": high}}
    field_range = [entered.get("min", low), entered.get("max", high)]
    default = entered["default"] if "default" in entered else file_default(case, field_range)
    return {"range": field_range, "default": default}


def file_default(case: dict, field_range: list[int]) -> int | float:
    if case["field"] != "length":
        return case["file_value"]
    seconds = min(max(Fraction(case["file_value"], case["fps"]), Fraction(field_range[0])), Fraction(field_range[1]))
    return int(seconds) if seconds.denominator == 1 else float(seconds)


def frame_settings(entered: dict) -> dict:
    return {"fps": entered.get("fps", number("mgwf.default.fps")),
            "frame_rule": entered.get("frame_rule", {"multiple": 1, "offset": 0})}
