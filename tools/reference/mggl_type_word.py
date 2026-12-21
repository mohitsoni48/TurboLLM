"""The `{type}` word of MGGL-C-061: the tile label, the one-item delete title and the not-included placeholder all
fill it from `string:mggl.type.image` or `string:mggl.type.video`, by the item's record type.

Input: {"surface": "tile_label" | "delete_title" | "not_included", "type": "image" | "video"}.
Output: {"key": the surface's string key, "type_key": the type word's key, "type_word": its English text}.
"""
from mggl_spec_tables import string_text

SURFACE_KEY = {"tile_label": "mggl.tile.label", "delete_title": "mggl.delete.title_one",
               "not_included": "mggl.import.not_included"}


def evaluate(request: dict) -> dict:
    type_key = f"mggl.type.{request['type']}"
    return {"key": SURFACE_KEY[request["surface"]], "type_key": type_key, "type_word": string_text(type_key)}
