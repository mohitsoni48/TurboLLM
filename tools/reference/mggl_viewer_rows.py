"""The viewer's labelled detail rows (MGGL-C-006, MGGL-C-066, MGGL-C-109): each row is a label from a `mggl.viewer.`
key and the item's value; a row with no value is left out; an item with no chat (made through the API, or forwarded
as seen on the media host) shows its origin label on the `string:mggl.viewer.origin` row in place of the chat row.
Size is width by height under `string:mggl.viewer.size`; length is shown for video only.

Input: {"type": "image" | "video", "mode", "prompt", "negative_prompt" or null, "width", "height" (null when the record
        has none), "duration_s" or null, "seed" or null, "steps" or null, "workflow": {"name", "version"} or null,
        "chat_title" or null, "origin": "chat" | "api" | "forwarded", "device" or null, "created", "bytes"}.
Output: {"rows": {label key: value}} with values as the record gives them (keys for words, numbers unformatted), so
the flows compare them after the locale's formatting.
"""
ORIGIN_KEY = {"api": "mggl.origin.api", "forwarded": "mggl.origin.forwarded"}


def evaluate(item: dict) -> dict:
    rows = {
        "mggl.viewer.type": f"mggl.type.{item['type']}",
        "mggl.viewer.mode": f"mggl.mode.{item['mode']}",
        "mggl.viewer.prompt": item["prompt"],
        "mggl.viewer.negative_prompt": item["negative_prompt"] or None,
        "mggl.viewer.size": size_of(item),
        "mggl.viewer.length": item["duration_s"] if item["type"] == "video" else None,
        "mggl.viewer.seed": item["seed"],
        "mggl.viewer.steps": item["steps"],
        "mggl.viewer.workflow": item["workflow"],
        **where_from(item),
        "mggl.viewer.created": item["created"],
        "mggl.viewer.file_size": item["bytes"],
    }
    return {"rows": {label: value for label, value in rows.items() if value is not None}}


def size_of(item: dict):
    if item["width"] is None or item["height"] is None:
        return None
    return {"width": item["width"], "height": item["height"]}


def where_from(item: dict) -> dict:
    if item["chat_title"] is not None:
        return {"mggl.viewer.chat": item["chat_title"]}
    origin = {"key": ORIGIN_KEY[item["origin"]]}
    if item["origin"] == "forwarded":
        origin["device"] = item["device"]
    return {"mggl.viewer.origin": origin}
