"""Values of media-generation/workflows and the parent bounds it cites, read from the specs so references never drift.

Workflow values come from specs/media-generation/workflows/common.md, the parent bounds (steps, seed, video length)
from specs/media-generation/common.md.
"""
import re
from fractions import Fraction

from spec_tables import SpecTables

WORKFLOWS = SpecTables("media-generation/workflows/common.md")
PARENT = SpecTables("media-generation/common.md")
PRESET = re.compile(r"(square|portrait|landscape)\s+(\d+)\s*×\s*(\d+)")
FIELDS = ("prompt", "negative_prompt", "input_image", "width", "height", "length", "seed", "steps")
IMAGE_MODES = ("image_to_image", "image_to_video")
VIDEO_MODES = ("text_to_video", "image_to_video")


def number(key: str) -> int:
    return WORKFLOWS.number(key)


def margin(key: str) -> Fraction:
    """A decimal factor such as `1.1`, exact, so a boundary byte count is not lost to float rounding."""
    return Fraction(WORKFLOWS.value_text(key))


def side_range(mode: str) -> tuple[int, int]:
    return WORKFLOWS.number_range("mgwf.video.side_range" if mode in VIDEO_MODES else "mgwf.image.side_range")


def standard_presets(mode: str) -> list[dict]:
    """The presets of `value:mgwf.preset.image` or `value:mgwf.preset.video` in their written order."""
    key = "mgwf.preset.video" if mode in VIDEO_MODES else "mgwf.preset.image"
    return [{"name": name, "size": [int(width), int(height)]}
            for name, width, height in PRESET.findall(WORKFLOWS.value_text(key))]


def default_preset_name(mode: str) -> str:
    return "landscape" if mode in VIDEO_MODES else "square"


def parent_bounds(field: str, mode: str) -> tuple[int, int]:
    """The widest range a workflow may set for a numeric field: the parent's bounds or the mode's side range."""
    if field in ("width", "height"):
        return side_range(mode)
    return PARENT.number_range({"steps": "mgen.steps.range", "seed": "mgen.seed.range",
                                "length": "mgen.video.length_s"}[field])
