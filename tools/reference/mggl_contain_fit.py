"""Where a tile draws its thumbnail (MGGL-C-065, MGGL-C-111): the picture area has one fixed shape for every tile, and
the thumbnail is scaled to fit inside it and centred, never cropped or stretched.

Input: {"area": {"width", "height"} of the tile's picture area, "item": {"width", "height"} of the item}.
Output: {"drawn": {"x", "y", "width", "height"} of the picture inside the area}, in CSS pixels rounded to 0.01.
"""


def evaluate(request: dict) -> dict:
    area, item = request["area"], request["item"]
    scale = min(area["width"] / item["width"], area["height"] / item["height"])
    width, height = item["width"] * scale, item["height"] * scale
    x, y = (area["width"] - width) / 2, (area["height"] - height) / 2
    return {"drawn": {"x": round(x, 2), "y": round(y, 2), "width": round(width, 2), "height": round(height, 2)}}
