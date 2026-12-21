"""An open gallery applying the parent's `media.added` and `media.deleted` notices (MGGL-C-005, MGGL-C-101).

Input: {"filter": {"type": "all" | "image" | "video", "chat": chat ID or null},
        "tiles": [{"id", "type", "chat", "created"}] shown, newest first, the whole filtered list loaded,
        "viewer": media ID open in the viewer or null,
        "notices": [{"kind": "added", "record": {"id", "type", "chat", "created"}} | {"kind": "deleted", "id"}]}
        (an added notice's record is what the gallery reads through Media list or read on arrival).
Output: {"ids": tiles after the notices, newest first, "count": the result count shown,
         "viewer": "open" | "deleted" | "none", "summary_reads": storage summary reads for this burst (at most 1)}.
A repeated or out-of-order notice, or a delete of an item not shown, changes nothing twice.
"""
from mggl_filter import matches, newest_first


def evaluate(request: dict) -> dict:
    tiles = {tile["id"]: tile for tile in request["tiles"]}
    deleted = set()
    for notice in request["notices"]:
        apply_notice(notice, request["filter"], tiles, deleted)
    listed = newest_first(list(tiles.values()))
    return {"ids": [tile["id"] for tile in listed], "count": len(listed),
            "viewer": viewer_state(request["viewer"], deleted),
            "summary_reads": 1 if request["notices"] else 0}


def apply_notice(notice: dict, wanted: dict, tiles: dict, deleted: set) -> None:
    if notice["kind"] == "deleted":
        tiles.pop(notice["id"], None)
        deleted.add(notice["id"])
        return
    record = notice["record"]
    if record["id"] not in deleted and matches(record, wanted):
        tiles[record["id"]] = record


def viewer_state(viewer, deleted: set) -> str:
    if viewer is None:
        return "none"
    return "deleted" if viewer in deleted else "open"
