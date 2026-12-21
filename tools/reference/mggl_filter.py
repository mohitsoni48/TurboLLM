"""The gallery listing of MGGL-C-001, MGGL-C-002 and MGGL-C-101: newest first by created time then media ID,
narrowed by type and chat, with the empty and no-match states.

A chat filter lists every item a message of that chat references, on any branch (MGGL-C-101), so an item shared
by a fork and its source is listed under each of them; the unfiltered list holds each item once.

Input: {"items": [{"id", "type": "image" | "video", "chats": IDs of the chats whose messages reference the item
        (empty for an API-made item), "created": ISO time}],
        "filter": {"type": "all" | "image" | "video", "chat": chat ID or null}}.
Output: {"ids": listed IDs in order, "count": number listed, "state": "listed" | "empty" | "no_match"}.
"empty" means the caller may see no media at all (`string:mggl.empty`); "no_match" means items exist but none
match the filters (`string:mggl.no_match` with `string:mggl.clear_filters`).
"""


def evaluate(request: dict) -> dict:
    listed = [item for item in newest_first(request["items"]) if matches(item, request["filter"])]
    return {"ids": [item["id"] for item in listed], "count": len(listed), "state": state(request["items"], listed)}


def newest_first(items: list) -> list:
    return sorted(items, key=lambda item: (item["created"], item["id"]), reverse=True)


def matches(item: dict, wanted: dict) -> bool:
    is_type_match = wanted["type"] == "all" or item["type"] == wanted["type"]
    is_chat_match = wanted["chat"] is None or wanted["chat"] in item["chats"]
    return is_type_match and is_chat_match


def state(items: list, listed: list) -> str:
    if not items:
        return "empty"
    return "listed" if listed else "no_match"
