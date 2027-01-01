"""Video listing and visibility of MGAP-C-043, MGAP-C-046, MGAP-C-105 and MGAP-C-108.

Input: {"records": [{"id", "created", "origin": "api" | "chat" | "forward", "creator", "deleted"}] and/or
"generate": {"count", "creator"} (API videos v001.. created at 1001.. by that creator),
"caller": {"kind": "loopback" | "ungranted_key" | "remote", "identity"}, "query": {"limit", "after", "order"}}.
Output: {"object": "list", "data": video IDs, "first_id", "last_id", "has_more"}.

Only undeleted API videos are listed; a remote-access credential sees only the videos it created. Order is newest
first by created time then ID, or the reverse for order asc; `after` continues behind that ID.
"""
from mgap_spec_tables import number


def evaluate(listing: dict) -> dict:
    query = listing.get("query", {})
    visible = [r for r in all_records(listing) if is_visible(r, listing["caller"])]
    ordered = sorted(visible, key=lambda r: (r["created"], r["id"]), reverse=query.get("order") != "asc")
    ids = [r["id"] for r in ordered]
    if query.get("after") is not None:
        ids = ids[ids.index(query["after"]) + 1:]
    page = ids[:page_size(query.get("limit"))]
    return {"object": "list", "data": page, "first_id": page[0] if page else None,
            "last_id": page[-1] if page else None, "has_more": len(ids) > len(page)}


def all_records(listing: dict) -> list[dict]:
    generated = listing.get("generate")
    made = [{"id": f"v{i:03d}", "created": 1000 + i, "origin": "api", "creator": generated["creator"], "deleted": False}
            for i in range(1, generated["count"] + 1)] if generated else []
    return listing.get("records", []) + made


def is_visible(record: dict, caller: dict) -> bool:
    if record["origin"] != "api" or record.get("deleted"):
        return False
    return caller["kind"] != "remote" or record["creator"] == caller["identity"]


def page_size(limit) -> int:
    if limit is None:
        return number("mgap.videos.list.default_limit")
    return min(limit, number("mgap.videos.list.max_limit"))
