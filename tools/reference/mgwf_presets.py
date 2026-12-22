"""The size presets a workflow offers and which is the default (MGWF-C-061, MGWF-C-105).

Input: {"kind": "default" | "imported", "mode": mode, "width": [min, max], "height": [min, max], "multiple": n,
        "file_size": [width, height] the imported file holds at its first targets, or null}.
Output: {"presets": [{"name", "size": [width, height]}, ...] in square, portrait, landscape order, "default": name}.

Defaults use the standard presets of their mode. An imported workflow scales each standard preset by one factor, the
largest at most 1 that fits both sides inside their maxima, rounds each side half up to the multiple and clamps a side
that rounding took outside the range to the nearest multiple inside it; its default is the preset equal to the file's
size, else square.
"""
from fractions import Fraction

from mgwf_spec_tables import default_preset_name, standard_presets


def evaluate(case: dict) -> dict:
    standard = standard_presets(case["mode"])
    if case["kind"] == "default":
        return {"presets": standard, "default": default_preset_name(case["mode"])}
    fitted = [{"name": preset["name"], "size": fit(preset["size"], case)} for preset in standard]
    matching = [preset["name"] for preset in fitted if preset["size"] == case["file_size"]]
    return {"presets": fitted, "default": matching[0] if matching else "square"}


def fit(size: list[int], case: dict) -> list[int]:
    width, height = size
    factor = min(Fraction(1), Fraction(case["width"][1], width), Fraction(case["height"][1], height))
    return [fit_side(width * factor, case["width"], case["multiple"]),
            fit_side(height * factor, case["height"], case["multiple"])]


def fit_side(side: Fraction, bounds: list[int], multiple: int) -> int:
    """Round half up to the multiple, then clamp into the range to the nearest multiple inside it (MGWF-C-106)."""
    lowest, highest = multiples_inside(bounds, multiple)
    return min(max(round_half_up(side, multiple), lowest), highest)


def multiples_inside(bounds: list[int], multiple: int) -> tuple[int, int]:
    low, high = bounds
    lowest = -(-low // multiple) * multiple
    highest = high // multiple * multiple
    if lowest > highest:
        raise ValueError(f"the range {low} to {high} holds no multiple of {multiple}; the spec does not say what then")
    return lowest, highest


def round_half_up(side: Fraction, multiple: int) -> int:
    return int(side / multiple + Fraction(1, 2)) * multiple
