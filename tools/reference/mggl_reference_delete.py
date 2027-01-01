"""What an open gallery shows after a chat or one message is deleted (MGGL-C-005, MGGL-C-040, MGGL-C-052).

The gallery states the outcome of the parent's last-reference rule (MGEN-C-053) as it sees it: an item leaves the grid,
and the storage figure drops by its size, only when no message outside the deleted chat or message still references
it; an item shared by a fork and its source stays listed once with the figure unchanged.

Input: {"items": [{"id", "bytes", "references": [{"chat", "message"}]}],
        "delete": {"chat": chat ID} for a chat, or {"chat": chat ID, "message": message ID} for one message}.
Output: {"listed": IDs still listed, in input order, each once, "removed": IDs that left the grid,
         "storage_drop": bytes the storage figure falls by}.
"""


def evaluate(request: dict) -> dict:
    is_kept = {item["id"]: any(not is_deleted(reference, request["delete"]) for reference in item["references"])
               for item in request["items"]}
    removed = [item for item in request["items"] if not is_kept[item["id"]]]
    return {"listed": [item["id"] for item in request["items"] if is_kept[item["id"]]],
            "removed": [item["id"] for item in removed], "storage_drop": sum(item["bytes"] for item in removed)}


def is_deleted(reference: dict, deleted: dict) -> bool:
    if reference["chat"] != deleted["chat"]:
        return False
    return "message" not in deleted or reference["message"] == deleted["message"]
