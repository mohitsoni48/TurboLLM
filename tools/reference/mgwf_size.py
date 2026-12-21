"""The size a job resolves to against its workflow (MGWF-C-062, MGWF-C-106).

Input: {"mode": mode, "workflow": name, "width": [min, max], "height": [min, max], "multiple": n,
        "default_preset": [width, height], "request": {"width", "height"} (both or neither),
        "input_image": [width, height] or null}.
Output: {"size": [width, height]} or {"refused": [{"field", "rule", "min", "max", "workflow"}, ...]}.

A requested side outside the range is refused; one inside is rounded half up to the multiple. With no size, an image
mode takes the input image's size scaled down to fit the range with its aspect kept, then rounded; otherwise the
default preset.
"""
from fractions import Fraction

from mgwf_presets import round_half_up
from mgwf_spec_tables import IMAGE_MODES

RULE = "mgwf.rule.out_of_workflow_range"


def evaluate(case: dict) -> dict:
    request = case["request"]
    if "width" in request:
        return requested_size(case, request)
    if case["mode"] in IMAGE_MODES and case["input_image"]:
        return {"size": fitted_image_size(case)}
    return {"size": case["default_preset"]}


def requested_size(case: dict, request: dict) -> dict:
    refused = [{"field": side, "rule": RULE, "min": case[side][0], "max": case[side][1], "workflow": case["workflow"]}
               for side in ("width", "height") if not case[side][0] <= request[side] <= case[side][1]]
    if refused:
        return {"refused": refused}
    return {"size": [round_half_up(Fraction(request[side]), case["multiple"]) for side in ("width", "height")]}


def fitted_image_size(case: dict) -> list[int]:
    width, height = case["input_image"]
    factor = min(Fraction(1), Fraction(case["width"][1], width), Fraction(case["height"][1], height))
    return [round_half_up(width * factor, case["multiple"]), round_half_up(height * factor, case["multiple"])]
