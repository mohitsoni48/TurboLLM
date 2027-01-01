"""Judge of a paged media listing (MGEN-C-053, MGEN-C-054, MGEN-C-056, MGEN-C-108), used on the pages a flow reads.

Input: {"items": [{"id", "created_ms", "type", "origin", "chats"?: [referencing chats], "deleted"?: bool}],
        "filter": {"type"?, "origin"?, "chat"?}, "pages": [[ids]]}.
`type` and `origin` filter by equality; `chat` selects the items that any message of that chat references
(`chats`, from the reference index), whatever chat they were made in. A deleted item matches no listing.
Output: {"verdict": "pass" | "fail", "violations": sorted unique names}:
  order      a later item was created after an earlier one (newest first is required)
  duplicate  an item appears twice across pages
  missing    an item that matches the filter is absent
  foreign    an item that does not match the filter, is deleted, or does not exist, is present
Ties in created time may come in either ID order, as long as paging is stable.
"""


def evaluate(listing: dict) -> dict:
    items = {item["id"]: item for item in listing["items"]}
    wanted = {item_id for item_id, item in items.items() if matches(item, listing["filter"])}
    listed = [item_id for page in listing["pages"] for item_id in page]
    violations = set()
    if len(listed) != len(set(listed)):
        violations.add("duplicate")
    if wanted - set(listed):
        violations.add("missing")
    if set(listed) - wanted:
        violations.add("foreign")
    created = [items[item_id]["created_ms"] for item_id in listed if item_id in items]
    if any(later > earlier for earlier, later in zip(created, created[1:])):
        violations.add("order")
    return {"verdict": "fail" if violations else "pass", "violations": sorted(violations)}


def matches(item: dict, wanted: dict) -> bool:
    if item.get("deleted", False):
        return False
    return all(matches_field(item, field, value) for field, value in wanted.items())


def matches_field(item: dict, field: str, value: str) -> bool:
    if field == "chat":
        return value in item.get("chats", [])
    return item[field] == value
