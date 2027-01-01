"""The item's chat of MGGL-C-006, MGGL-C-007 and MGGL-C-101: which chat names an item in its tile and viewer, and
where open in chat goes.

The item's chat is the chat of its origin message while that message exists, otherwise the referencing chat with the
latest updated time (owner decision). Items made through the API, and forwarded items as seen on the media host,
have none: they show their origin label and offer no open in chat. Vectors never tie on updated time.

Input: {"origin": "chat" | "api" | "forwarded", "device": linked device name or null,
        "origin_message": {"chat", "title", "message", "branch"} while it exists, else null,
        "referencing": [{"chat", "title", "updated", "message", "branch"}] for every existing chat whose messages
        reference the item, the origin's chat included}.
Output: {"label": {"chat_title"} or {"origin_key", "origin_params"},
         "open_in_chat": {"chat", "message", "branch"} or null}.
"""
ORIGIN_LABEL = {"api": "mggl.origin.api", "forwarded": "mggl.origin.forwarded"}


def evaluate(item: dict) -> dict:
    if item["origin"] != "chat":
        params = {"device": item["device"]} if item["origin"] == "forwarded" else {}
        return {"label": {"origin_key": ORIGIN_LABEL[item["origin"]], "origin_params": params}, "open_in_chat": None}
    chat = item["origin_message"] or latest_updated(item["referencing"])
    return {"label": {"chat_title": chat["title"]},
            "open_in_chat": {"chat": chat["chat"], "message": chat["message"], "branch": chat["branch"]}}


def latest_updated(referencing: list) -> dict:
    return max(referencing, key=lambda chat: chat["updated"])
