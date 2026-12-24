"""The size presets a workflow offers and which is the default (MGWF-C-061, MGWF-C-066, MGWF-C-105).

Input: {"kind": "default" | "imported", "mode": mode, "width": [min, max], "height": [min, max], "multiple": n,
        "file_size": [width, height] the imported file holds at its first targets, or null,
        "native": [width, height] the model's native size a default states, or null for an imported workflow}.
Output: {"presets": [{"name", "size": [width, height]}, ...] in square, portrait, landscape order, "default": name}.

An image-mode default follows its model's native size: square is the native size and the default, portrait and
landscape keep the native side as the short side and 1.5 times it, rounded half up to the multiple, as the long side.
A video-mode default uses `value:mgwf.preset.video` with landscape as default. An imported workflow scales each
standard preset by one factor, the largest at most 1 that fits both sides inside their maxima, rounds each side half
up to the multiple and clamps a side that rounding took outside the range to the nearest multiple inside it; its
default is the preset equal to the file's size, else square.
"""
from fractions import Fraction

from mgwf_spec_tables import VIDEO_MODES, default_preset_name, standard_presets

LONG_SIDE_PER_SHORT_SIDE = Fraction(3, 2)


def evaluate(case: dict) -> dict:
    if case["kind"] == "default" and case["mode"] not in VIDEO_MODES:
        return {"presets": native_presets(case["native"], case), "default": "square"}
    standard = standard_presets(case["mode"])
    if case["kind"] == "default":
        return {"presets": standard, "default": default_preset_name(case["mode"])}
    fitted = [{"name": preset["name"], "size": fit(preset["size"], case)} for preset in standard]
    matching = [preset["name"] for preset in fitted if preset["size"] == case["file_size"]]
    return {"presets": fitted, "default": matching[0] if matching else "square"}


def native_presets(native: list[int] | None, case: dict) -> list[dict]:
    """The presets of an image-mode default whose model renders natively at the square size `native` (MGWF-C-066)."""
    if native is None:
        raise ValueError("an image-mode default states no native size (MGWF-C-066.1)")
    side, other = native
    if side != other:
        raise ValueError(f"native size {side} x {other} is not square; the spec names square native sizes only")
    long_side = round_half_up(side * LONG_SIDE_PER_SHORT_SIDE, case["multiple"])
    if not case["width"][0] <= long_side <= case["width"][1] or not case["height"][0] <= long_side <= case["height"][1]:
        raise ValueError(f"the long side {long_side} leaves the range; the spec does not say what then")
    return [{"name": "square", "size": [side, side]}, {"name": "portrait", "size": [side, long_side]},
            {"name": "landscape", "size": [long_side, side]}]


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
