"""Which tiles may have their thumbnail requested (MGGL-C-003, MGGL-C-101): tiles that overlap the visible area
widened by `value:mggl.prefetch_screens` screen heights above and below.

Input: {"viewport": {"top", "height"} in pixels, "tiles": [{"id", "top", "height"}]}.
Output: {"fetch": IDs that may be requested, in input order}. A tile that only touches the window's edge is outside.
"""
from mggl_spec_tables import number


def evaluate(request: dict) -> dict:
    low, high = window(request["viewport"])
    return {"fetch": [tile["id"] for tile in request["tiles"] if tile["top"] < high and tile["top"] + tile["height"] > low]}


def window(viewport: dict) -> tuple[int, int]:
    margin = number("mggl.prefetch_screens") * viewport["height"]
    return viewport["top"] - margin, viewport["top"] + viewport["height"] + margin
