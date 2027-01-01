"""How one client shows a media item or a job's preview frame (MGNB-C-103, MGNB-C-108, MGNB-C-003 to MGNB-C-007).

Input for a media item: {"surface": "item", "setting": bool, "verdict": "pending" | "safe" | "flagged" | "unchecked",
"media": "image" | "video", "item_revealed": bool, "job_revealed": bool}.
Input for a preview frame: {"surface": "preview", "setting": bool, "job_revealed": bool}.
Output for an item: {"blurred", "overlay": string key or null, "offers": control string keys, "plays": bool}, where
"plays" says whether a video offers its play control (always false for an image).
Output for a preview frame: {"blurred", "overlay": string key or null, "offers": control string keys while blurred}.

An item is blurred exactly when the setting is on, its verdict is not safe, and neither it nor its job is in the
client view session's reveal set. A preview frame is blurred exactly when the setting is on and its job is not in the
reveal set; preview frames are never judged.
"""
OVERLAY_BY_VERDICT = {
    "flagged": "mgnb.overlay.flagged",
    "unchecked": "mgnb.overlay.unchecked",
    "pending": "mgnb.overlay.pending",
}
REVEAL = "mgnb.action.reveal"
HIDE = "mgnb.action.hide"


def evaluate(shown: dict) -> dict:
    return preview_frame(shown) if shown["surface"] == "preview" else media_item(shown)


def media_item(shown: dict) -> dict:
    is_hideable = shown["setting"] and shown["verdict"] != "safe"
    is_revealed = shown["item_revealed"] or shown["job_revealed"]
    is_blurred = is_hideable and not is_revealed
    return {
        "blurred": is_blurred,
        "overlay": OVERLAY_BY_VERDICT[shown["verdict"]] if is_blurred else None,
        "offers": [REVEAL] if is_blurred else [HIDE] if is_hideable else [],
        "plays": shown["media"] == "video" and not is_blurred,
    }


def preview_frame(shown: dict) -> dict:
    is_blurred = shown["setting"] and not shown["job_revealed"]
    return {
        "blurred": is_blurred,
        "overlay": "mgnb.overlay.preview" if is_blurred else None,
        "offers": [REVEAL] if is_blurred else [],
    }
