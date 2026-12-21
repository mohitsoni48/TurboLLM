"""Whether a with-media export may start, and what its dialog says (MGGL-C-030, MGGL-C-036, MGGL-C-105).

The item set is fixed at start: every item a message of the shown-branch snapshot references, whatever its origin
message (so a fork counts the items it shares with its source), whose job is done and that is not deleted; items
referenced only by hidden-branch messages are not counted. The dialog's count and size come from the same set.
Before anything is sent, the archive's exact size and entry count (the chat file plus one entry per item) are
compared with the import limits `value:mggl.import.max_bytes` and `value:mggl.import.max_entries`, so every export
can be imported.

Input: {"items": [{"bytes", "job": "done" | "queued" | "running", "deleted": bool,
                   "shown_branch": whether a message of the shown branch references the item}],
        "archive_bytes": exact size of the archive the implementation would write (chat file, media and format
        overhead), or null for a chat with no item to include}.
Output: {"option": "available" | "no_media", "files", "bytes" (for `string:mggl.export.include_media_detail`),
         "entries", "decision": "allowed" | "too_large" | "not_applicable", "limits": {"bytes", "entries"} when too large}.
"""
from mggl_spec_tables import number


def evaluate(request: dict) -> dict:
    included = [item for item in request["items"] if is_included(item)]
    if not included:
        return {"option": "no_media", "files": 0, "bytes": 0, "entries": 0, "decision": "not_applicable"}
    plan = {"option": "available", "files": len(included), "bytes": sum(item["bytes"] for item in included),
            "entries": 1 + len(included)}
    return {**plan, **decision(request["archive_bytes"], plan["entries"])}


def is_included(item: dict) -> bool:
    return item["shown_branch"] and item["job"] == "done" and not item["deleted"]


def decision(archive_bytes: int, entries: int) -> dict:
    limits = {"bytes": number("mggl.import.max_bytes"), "entries": number("mggl.import.max_entries")}
    if archive_bytes > limits["bytes"] or entries > limits["entries"]:
        return {"decision": "too_large", "limits": limits}
    return {"decision": "allowed"}
