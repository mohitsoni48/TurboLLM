"""Judges a measured tile or viewer against MGGL-C-065 and MGGL-C-067 (MGGL-C-111): the item is drawn whole (inside
its area), undistorted (its aspect ratio within 1 px), and, in the viewer, the media area hugs it, leaving no bar
wider than `value:mggl.viewer.max_bar_px` on any side.

Input: {"surface": "tile" | "viewer", "area": {"x", "y", "width", "height"} of the tile's picture area or the viewer's
        media area, "drawn": the same for the picture as drawn (found from the fixture's edge bands, see
        golden:mggl-contained-picture), "item": {"width", "height"} of the item}, in CSS pixels.
Output: {"whole", "undistorted", "largest_bar", "passes"}; "passes" needs whole and undistorted, and for the viewer
also largest_bar at most value:mggl.viewer.max_bar_px.
"""
from mggl_spec_tables import number

EDGE_TOLERANCE_PX = 0.5
ASPECT_TOLERANCE_PX = 1


def evaluate(measured: dict) -> dict:
    area, drawn, item = measured["area"], measured["drawn"], measured["item"]
    whole = all(gap >= -EDGE_TOLERANCE_PX for gap in bars(area, drawn))
    undistorted = abs(drawn["height"] - drawn["width"] * item["height"] / item["width"]) <= ASPECT_TOLERANCE_PX
    largest_bar = round(max(bars(area, drawn)), 2)
    passes = whole and undistorted
    if measured["surface"] == "viewer":
        passes = passes and largest_bar <= number("mggl.viewer.max_bar_px")
    return {"whole": whole, "undistorted": undistorted, "largest_bar": largest_bar, "passes": passes}


def bars(area: dict, drawn: dict) -> tuple:
    return (drawn["x"] - area["x"], drawn["y"] - area["y"],
            area["x"] + area["width"] - drawn["x"] - drawn["width"],
            area["y"] + area["height"] - drawn["y"] - drawn["height"])
