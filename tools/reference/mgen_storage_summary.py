"""The media storage summary of MGEN-C-058, MGEN-C-108 and MGEN-C-111: items the caller may read and not deleted,
counted in total and per media type.

Input: {"caller": {"kind": "owner" | "remote" | "link", "identity"},
        "items": [{"type": "image" | "video", "bytes": n, "identity": submitting identity, "deleted": bool}]}.
Output: {"total": {"count", "bytes"}, "image": {"count", "bytes"}, "video": {"count", "bytes"}}.
A Turbo Link token counts only items carrying its identity; other permitted callers count every item.
"""
MEDIA_TYPES = ("image", "video")


def evaluate(request: dict) -> dict:
    counted = [item for item in request["items"] if is_counted(item, request["caller"])]
    summary = {media_type: tally(item for item in counted if item["type"] == media_type) for media_type in MEDIA_TYPES}
    return {"total": tally(counted), **summary}


def is_counted(item: dict, caller: dict) -> bool:
    if item["deleted"]:
        return False
    return caller["kind"] != "link" or item["identity"] == caller["identity"]


def tally(items) -> dict:
    items = list(items)
    return {"count": len(items), "bytes": sum(item["bytes"] for item in items)}
