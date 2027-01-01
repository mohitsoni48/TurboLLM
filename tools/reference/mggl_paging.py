"""Cursor paging of MGGL-C-003 and MGGL-C-101: pages of `value:mggl.page_size` records, newest first, each page
starting after the last (created time, media ID) shown, so items added or deleted between pages never make a page
repeat or skip an item that existed throughout.

Input: {"count": items seeded before opening, named m0001 (oldest) upwards, created one second apart,
        "page_size": optional override of value:mggl.page_size,
        "changes": [{"after_page": n, "add": number of new items, "delete": [IDs]}]}.
Output: {"pages": pages fetched, "first_page": records in page 1, "repeated": IDs fetched twice,
         "skipped": IDs that existed from open to end but were never fetched,
         "fetched_after_delete": IDs fetched in a page requested after their delete}.
New items are newer than every cursor, so later pages never hold them; the live notice adds them (mggl_live_update).
"""
from mggl_spec_tables import number


def evaluate(request: dict) -> dict:
    page_size = request.get("page_size", number("mggl.page_size"))
    store = {seeded_id(n): n for n in range(1, request["count"] + 1)}
    survivors, deleted = set(store), set()
    changes = {change["after_page"]: change for change in request.get("changes", [])}
    fetched, fetched_after_delete, cursor, pages, first_page = [], set(), None, 0, 0
    while page := next_page(store, cursor, page_size):
        pages += 1
        first_page = first_page or len(page)
        fetched += page
        fetched_after_delete |= deleted & set(page)
        cursor = (store[page[-1]], page[-1])
        apply_change(store, changes.get(pages, {}), deleted)
    survivors -= deleted
    return {"pages": pages, "first_page": first_page,
            "repeated": sorted({media_id for media_id in fetched if fetched.count(media_id) > 1}),
            "skipped": sorted(survivors - set(fetched)), "fetched_after_delete": sorted(fetched_after_delete)}


def seeded_id(n: int) -> str:
    return f"m{n:04d}"


def next_page(store: dict, cursor, page_size: int) -> list:
    ordered = sorted(store, key=lambda media_id: (store[media_id], media_id), reverse=True)
    return [media_id for media_id in ordered if cursor is None or (store[media_id], media_id) < cursor][:page_size]


def apply_change(store: dict, change: dict, deleted: set) -> None:
    newest = max(store.values(), default=0)
    for offset in range(1, change.get("add", 0) + 1):
        store[f"new{offset:03d}"] = newest + offset
    for media_id in change.get("delete", []):
        store.pop(media_id, None)
        deleted.add(media_id)
