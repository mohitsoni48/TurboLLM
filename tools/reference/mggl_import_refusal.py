"""What a forwarding device does when the media host cannot store an import's media (MGGL-C-053, MGGL-C-110): the
forwarding backend's category, found before the import starts or on a registration refused part way, selects the
dialog; anything the attempt created is removed first.

Input: {"category": "ready" | "forward_unreachable" | "forward_not_configured" | "forward_forbidden",
        "machine": media host name or null, "registered_so_far": IDs registered on the host by this attempt}.
Output: {"proceed": true} or {"proceed": false, "chat_created": false, "delete_on_host": IDs, "message": string key,
         "params", "settings_link": string key or null, "choices": [string keys]}.
"""
MESSAGE = {
    "forward_unreachable": "mggl.import.media_unreachable",
    "forward_not_configured": "mggl.import.media_not_linked",
    "forward_forbidden": "mggl.import.media_forbidden",
}
CHOICES = ["mggl.import.without_media", "mggl.import.retry", "mggl.import.cancel"]


def evaluate(attempt: dict) -> dict:
    category = attempt["category"]
    if category == "ready":
        return {"proceed": True}
    names_machine = category != "forward_not_configured"
    return {"proceed": False, "chat_created": False, "delete_on_host": attempt["registered_so_far"],
            "message": MESSAGE[category], "params": {"machine": attempt["machine"]} if names_machine else {},
            "settings_link": None if names_machine else "mgen.setup.open_link_settings", "choices": CHOICES}
