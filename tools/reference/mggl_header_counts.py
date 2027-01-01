"""Which counts the gallery header shows (MGGL-C-063, MGGL-C-111): the storage figure always carries the total item
count; the result count of MGGL-C-002 is shown only while a type or chat filter narrows the list; a selection shows
`string:mggl.selected_count`, never an item count. So unfiltered and unselected, the item count is on screen once.

Input: {"total": items in the parent storage summary, "filter": {"type": "all" | "image" | "video", "chat": chat or
        null}, "matching": items the filter lists, "selected": tiles selected}.
Output: {"storage": {"key", "count"}, "result_count": {"key", "count"} or null, "selected_count": {"key", "count"} or
         null, "item_count_shown": how many on-screen texts give an item count (the selection count is not one)}.
"""


def evaluate(header: dict) -> dict:
    result_count = ({"key": "mggl.result_count", "count": header["matching"]}
                    if is_narrowing(header["filter"]) else None)
    selected_count = ({"key": "mggl.selected_count", "count": header["selected"]}
                      if header["selected"] > 0 else None)
    return {"storage": {"key": "mggl.storage", "count": header["total"]}, "result_count": result_count,
            "selected_count": selected_count, "item_count_shown": 1 if result_count is None else 2}


def is_narrowing(gallery_filter: dict) -> bool:
    return gallery_filter["type"] != "all" or gallery_filter["chat"] is not None
