"""Thumbnail size of MGGL-C-004 and MGGL-C-102: longest side at most `value:mggl.thumb.max_side`, aspect ratio
kept, never enlarged.

Input: {"width", "height"} of the stored image or video frame, in pixels.
Output: {"width", "height"} of the thumbnail; the shorter side is rounded to the nearest pixel, at least 1.
"""
from mggl_spec_tables import number


def evaluate(source: dict) -> dict:
    scale = min(1.0, number("mggl.thumb.max_side") / max(source["width"], source["height"]))
    return {"width": scaled(source["width"], scale), "height": scaled(source["height"], scale)}


def scaled(side: int, scale: float) -> int:
    return max(1, int(side * scale + 0.5))
