"""The size a done image or video result is shown at in a reply (MGCH-C-093, MGCH-C-104).

The result keeps the media's own width to height ratio and is scaled down, never up, to fit the chat column's width
and `value:mgch.result.max_height_px`; its frame is the shown media's size, so no bars or fill appear around it.

Input: {"media": {"width", "height"} in pixels, "column_px": the chat column's content width in CSS pixels}.
Output: {"width", "height"} in CSS pixels, rounded to one decimal, the frame and the media alike.
"""
from mgch_spec_tables import chat_number


def evaluate(shown: dict) -> dict:
    width, height = shown["media"]["width"], shown["media"]["height"]
    scale = min(1.0, shown["column_px"] / width, chat_number("mgch.result.max_height_px") / height)
    return {"width": round(width * scale, 1), "height": round(height * scale, 1)}
