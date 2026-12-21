"""How edit and fork copy the parts of copied messages (MGCH-C-081, MGCH-C-082, MGCH-C-111).

Input: {"operation": "edit" | "fork", "parts": [{"type": "text", "text"} or {"type": "generation", "kind": "owning" |
"reference", "job_id", "media_ids", "origin" (owning) or "source_origin" (reference)}]}.
Output: {"parts": the copies, where every generation part is a media reference naming the same job and media items and
the source's origin, "media_store_calls": [] since no item is registered, copied or re-owned}.
"""


def evaluate(copy: dict) -> dict:
    return {"parts": [copied(part) for part in copy["parts"]], "media_store_calls": []}


def copied(part: dict) -> dict:
    if part["type"] != "generation":
        return dict(part)
    return {"type": "generation", "kind": "reference", "job_id": part["job_id"], "media_ids": list(part["media_ids"]),
            "source_origin": part.get("source_origin", part.get("origin"))}
