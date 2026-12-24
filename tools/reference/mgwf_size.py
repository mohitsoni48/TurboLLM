"""The size a job resolves to against its workflow (MGWF-C-062, MGWF-C-106).

Input: {"mode": mode, "workflow": name, "width": [min, max], "height": [min, max], "multiple": n,
        "default_preset": [width, height], "request": {} or {"width"}, {"height"} or both,
        "input_image": [width, height] or null}.
Output: {"size": [width, height]} or {"refused": [{"field", "rule", "min", "max", "workflow"}, ...]}.

A requested side outside the range is refused. The default size is the default preset, or in an image mode the input
image's size scaled by one factor: up when a side is below the minimum, else down when a side is above the maximum.
A missing size takes the default size; a single side takes the other from the default size's aspect ratio. Every
side is then rounded half up to the multiple and clamped to the nearest multiple inside the range, so a narrow input
image whose scaled longer side passes the maximum is clamped there and loses its aspect.
"""
from fractions import Fraction

from mgwf_presets import fit_side
from mgwf_spec_tables import INPUT_IMAGE_MODES

RULE = "mgwf.rule.out_of_workflow_range"
SIDES = ("width", "height")


def evaluate(case: dict) -> dict:
    request = case["request"]
    refused = [{"field": side, "rule": RULE, "min": case[side][0], "max": case[side][1], "workflow": case["workflow"]}
               for side in SIDES if side in request and not case[side][0] <= request[side] <= case[side][1]]
    if refused:
        return {"refused": refused}
    wanted = wanted_size(request, default_size(case))
    return {"size": [fit_side(wanted[index], case[side], case["multiple"]) for index, side in enumerate(SIDES)]}


def default_size(case: dict) -> list[Fraction]:
    if case["mode"] in INPUT_IMAGE_MODES and case["input_image"]:
        return scaled_into_range(case["input_image"], case)
    return [Fraction(side) for side in case["default_preset"]]


def scaled_into_range(size: list[int], case: dict) -> list[Fraction]:
    width, height = size
    up = max(Fraction(case["width"][0], width), Fraction(case["height"][0], height))
    down = min(Fraction(1), Fraction(case["width"][1], width), Fraction(case["height"][1], height))
    factor = up if up > 1 else down
    return [width * factor, height * factor]


def wanted_size(request: dict, default: list[Fraction]) -> list[Fraction]:
    default_width, default_height = default
    if "width" in request and "height" in request:
        return [Fraction(request["width"]), Fraction(request["height"])]
    if "width" in request:
        return [Fraction(request["width"]), request["width"] * default_height / default_width]
    if "height" in request:
        return [request["height"] * default_width / default_height, Fraction(request["height"])]
    return default
