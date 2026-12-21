"""What a tile shows and announces (MGGL-C-001, MGGL-C-060, MGGL-C-109): a type mark, a duration for video only,
the origin label, and an accessible name from `string:mggl.tile.label`, whose `{type}` word is
`string:mggl.type.image` or `string:mggl.type.video` (MGGL-C-061).

Input: {"type": "image" | "video", "mode", "origin": "chat" | "api" | "forwarded", "device": linked device name or
        null, "duration_s": seconds or null, "prompt", "created"}.
Output: {"mark": type, "duration": `string:mggl.tile.duration` params or null, "origin_label": string key or null,
         "origin_params", "label": {"key", "type_key", "mode_key", "prompt", "date", "duration_key"}}.
"""
ORIGIN_LABEL = {"api": "mggl.origin.api", "forwarded": "mggl.origin.forwarded"}


def evaluate(item: dict) -> dict:
    duration = {"seconds": item["duration_s"]} if item["type"] == "video" else None
    return {"mark": item["type"], "duration": duration, "origin_label": ORIGIN_LABEL.get(item["origin"]),
            "origin_params": {"device": item["device"]} if item["origin"] == "forwarded" else {},
            "label": {"key": "mggl.tile.label", "type_key": f"mggl.type.{item['type']}",
                      "mode_key": f"mggl.mode.{item['mode']}", "prompt": item["prompt"], "date": item["created"],
                      "duration_key": "mggl.tile.duration" if duration else None}}
